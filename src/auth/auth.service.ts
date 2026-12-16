import {
  Injectable,
  UnauthorizedException,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import {
  randomBytes,
  randomInt,
  createHash,
  createHmac,
  timingSafeEqual,
} from 'crypto';
import { authenticator } from 'otplib';
import { OAuth2Client } from 'google-auth-library';
import * as QRCode from 'qrcode';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { normalizePermissions } from '../common/config/permissions.config';
import { LoginDto } from './dto/login.dto';
import { VerifyTwoFactorDto } from './dto/verify-two-factor.dto';
import { JwtPayload } from './strategies/jwt.strategy';
import { LoginProtectionService } from './login-protection.service';
import {
  encryptSecret,
  decryptSecretIfNeeded,
} from '../common/utils/secret-crypto.util';

// Двуфакторна автентикация (TOTP): кодът е валиден ±1 стъпка (30 s) заради
// разминаване на часовника на телефона.
authenticator.options = { window: 1 };
const TWO_FACTOR_ISSUER = 'CortanaSoft';
const CHALLENGE_TTL_MS = 10 * 60 * 1000;
const CHALLENGE_MAX_ATTEMPTS = 5;
export const TRUSTED_DEVICE_DAYS = 30;

// Marks the short-lived token an unregistered Google user gets to finish signup.
// The JWT strategy rejects it as an access token because it has no `sub`.
export const GOOGLE_SIGNUP_PURPOSE = 'google-signup';

export const EMAIL_SIGNUP_PURPOSE = 'email-signup';
const EMAIL_SIGNUP_PENDING_PURPOSE = 'email-signup-pending';

/**
 * Who is registering: proven either by Google (googleSub) or by a code sent
 * to the address (passwordHash of the password they chose).
 */
export interface SignupIdentity {
  email: string;
  firstName: string;
  lastName: string;
  googleSub?: string;
  passwordHash?: string;
}

/** Незавършен вход: клиентът показва QR (при първо записване) и поле за код */
export interface TwoFactorChallengeResult {
  twoFactor: {
    challengeId: string;
    setup: boolean;
    /** data: URL с QR кода (само при setup) */
    qrDataUrl?: string;
    /** Ключът за ръчно въвеждане в приложението (само при setup) */
    manualKey?: string;
  };
}

/** A copy of the user row without the password hash, which never leaves this service. */
function withoutPassword<T extends { password: string }>(
  user: T,
): Omit<T, 'password'> {
  const copy: Partial<T> = { ...user };
  delete copy.password;
  return copy as Omit<T, 'password'>;
}

const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

// A valid bcrypt hash used to burn the same CPU time when an email doesn't
// exist, so login response timing can't reveal whether an account is registered.
const DUMMY_PASSWORD_HASH =
  '$2b$10$wnjbajAkLYLtcKjDOuWJleLXWjLEd/ukaJDOV8LK28SUVt11nJguO';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private configService: ConfigService,
    private mailService: MailService,
    private loginProtection: LoginProtectionService,
  ) {}

  async validateUser(email: string, password: string) {
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      include: {
        userCompanies: {
          include: {
            company: {
              include: {
                currency: true,
              },
            },
            role: true,
          },
          orderBy: {
            isDefault: 'desc',
          },
        },
      },
    });

    // Always run a bcrypt compare (against a dummy hash when the user is
    // missing) so response timing is the same whether or not the email exists.
    const isPasswordValid = await bcrypt.compare(
      password,
      user?.password ?? DUMMY_PASSWORD_HASH,
    );

    // Намираме компанията по подразбиране или първата активна
    const defaultUserCompany =
      user?.userCompanies.find((uc) => uc.isDefault && uc.company.isActive) ||
      user?.userCompanies.find((uc) => uc.company.isActive);

    // Single generic error for every failure mode (unknown email, wrong
    // password, inactive user, no/inactive company) to prevent account
    // enumeration — never reveal which of these conditions failed.
    if (
      !user ||
      !user.isActive ||
      !user.loginEnabled ||
      !isPasswordValid ||
      user.userCompanies.length === 0 ||
      !defaultUserCompany
    ) {
      throw new UnauthorizedException('Грешен имейл или парола.');
    }

    const { password: _, ...result } = user;
    return {
      ...result,
      defaultUserCompany,
    };
  }

  async login(loginDto: LoginDto, trustedDeviceToken?: string, ip?: string) {
    const user = await this.loginProtection.guard(
      loginDto.email,
      loginDto.captchaToken,
      ip,
      () => this.validateUser(loginDto.email, loginDto.password),
    );

    // Двуфакторна автентикация: без ключ → QR за записване; с ключ → код,
    // освен ако устройството е запомнено (валидно trusted_device cookie).
    if (user.twoFactorMode !== 'NOT_REQUIRED') {
      const trusted =
        user.twoFactorMode === 'REQUIRED' &&
        (await this.isTrustedDevice(user.id, trustedDeviceToken));
      if (!trusted) {
        return this.createTwoFactorChallenge(user, loginDto);
      }
    }

    return this.issueLogin(user, loginDto.rememberMe, loginDto.acceptTerms);
  }

  // ---- Sign in with Google -------------------------------------------------

  /** Public OAuth client id for the Google button; null when not configured. */
  getGoogleClientId(): string | null {
    return this.configService.get<string>('GOOGLE_CLIENT_ID') || null;
  }

  /**
   * Verifies a Google ID token (the "credential" the Google button returns).
   * - A user registered with this Google account is signed in (2FA still applies).
   * - An email that already has a password account is refused: Google sign-in
   *   must never be a way around an existing password.
   * - An unknown email gets a short-lived signup token to continue registration.
   */
  async googleSignIn(credential: string, trustedDeviceToken?: string) {
    const clientId = this.getGoogleClientId();
    if (!clientId) {
      throw new ServiceUnavailableException('Входът с Google не е настроен.');
    }

    let payload: import('google-auth-library').TokenPayload | undefined;
    try {
      const ticket = await new OAuth2Client(clientId).verifyIdToken({
        idToken: credential,
        audience: clientId,
      });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Невалиден вход с Google.');
    }
    if (!payload?.sub || !payload.email || !payload.email_verified) {
      throw new UnauthorizedException('Невалиден вход с Google.');
    }
    const email = payload.email.toLowerCase();

    const include = {
      userCompanies: {
        include: { company: { include: { currency: true } }, role: true },
        orderBy: { isDefault: 'desc' as const },
      },
    };
    let user = await this.prisma.user.findUnique({
      where: { googleSub: payload.sub },
      include,
    });

    // An account that already exists under this address: Google has verified
    // that the person owns it, which is what a password reset proves too. The
    // account's two-factor step below still applies.
    if (!user) {
      const existing = await this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true, googleSub: true },
      });
      if (existing) {
        if (existing.googleSub) {
          throw new ConflictException(
            'Този имейл е свързан с друг Google акаунт. Влезте с имейл и парола.',
          );
        }
        user = await this.prisma.user.update({
          where: { id: existing.id },
          data: { googleSub: payload.sub },
          include,
        });
      }
    }

    if (user) {
      const defaultUserCompany =
        user.userCompanies.find((uc) => uc.isDefault && uc.company.isActive) ||
        user.userCompanies.find((uc) => uc.company.isActive);
      if (!user.isActive || !user.loginEnabled || !defaultUserCompany) {
        throw new UnauthorizedException('Акаунтът не е активен.');
      }
      const loginUser = { ...withoutPassword(user), defaultUserCompany };

      if (loginUser.twoFactorMode !== 'NOT_REQUIRED') {
        const trusted =
          loginUser.twoFactorMode === 'REQUIRED' &&
          (await this.isTrustedDevice(loginUser.id, trustedDeviceToken));
        if (!trusted) {
          return this.createTwoFactorChallenge(loginUser, {
            rememberMe: true,
          });
        }
      }
      return this.issueLogin(loginUser, true);
    }

    const signupToken = this.jwtService.sign(
      {
        purpose: GOOGLE_SIGNUP_PURPOSE,
        googleSub: payload.sub,
        email,
        firstName: payload.given_name ?? '',
        lastName: payload.family_name ?? '',
      },
      { expiresIn: '30m' },
    );
    return {
      signup: {
        token: signupToken,
        email,
        firstName: payload.given_name ?? '',
        lastName: payload.family_name ?? '',
      },
    };
  }

  /**
   * Reads the token a not yet registered person got from googleSignIn() or
   * verifyEmailSignup().
   */
  verifySignupToken(token: string): SignupIdentity {
    const expired = 'Регистрацията е изтекла. Започнете отново.';
    let payload: Partial<SignupIdentity> & { purpose?: string };
    try {
      payload = this.jwtService.verify(token);
    } catch {
      throw new UnauthorizedException(expired);
    }
    const base = {
      email: payload.email ?? '',
      firstName: payload.firstName ?? '',
      lastName: payload.lastName ?? '',
    };
    if (!base.email) throw new UnauthorizedException(expired);
    if (payload.purpose === GOOGLE_SIGNUP_PURPOSE && payload.googleSub) {
      return { ...base, googleSub: payload.googleSub };
    }
    if (payload.purpose === EMAIL_SIGNUP_PURPOSE && payload.passwordHash) {
      return { ...base, passwordHash: payload.passwordHash };
    }
    throw new UnauthorizedException(expired);
  }

  // ---- Registration with email and password --------------------------------

  /** Keyed with the server secret, so the code cannot be guessed offline. */
  private signupCodeMac(email: string, code: string): string {
    const secret = this.configService.get<string>('JWT_SECRET') ?? '';
    return createHmac('sha256', secret)
      .update(`${email}:${code}`)
      .digest('hex');
  }

  /**
   * First step: a six-digit code goes to the address. Nothing is stored; the
   * returned token carries what the second step needs.
   */
  async startEmailSignup(input: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
  }) {
    const email = input.email.trim().toLowerCase();
    const existing = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Този имейл вече има акаунт. Влезте.');
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const token = this.jwtService.sign(
      {
        purpose: EMAIL_SIGNUP_PENDING_PURPOSE,
        email,
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        passwordHash: await bcrypt.hash(input.password, 10),
        codeMac: this.signupCodeMac(email, code),
      },
      { expiresIn: '15m' },
    );

    try {
      await this.mailService.send({
        to: email,
        subject: `${code} — код за регистрация в CortanaSoft`,
        html: `<!DOCTYPE html>
<html lang="bg">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:40px 20px;background-color:#f4f4f5;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table width="520" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border-radius:12px;overflow:hidden;">
      <tr><td style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:28px 40px;text-align:center;">
        <h1 style="margin:0;color:#ffffff;font-size:24px;font-weight:700;">CortanaSoft</h1>
      </td></tr>
      <tr><td style="padding:32px 40px;color:#18181b;font-size:16px;line-height:1.5;">
        <p style="margin:0 0 16px;">Въведете този код, за да продължите регистрацията:</p>
        <p style="margin:0 0 16px;font-size:34px;font-weight:700;letter-spacing:8px;text-align:center;">${code}</p>
        <p style="margin:0;color:#71717a;font-size:14px;">Кодът важи 15 минути. Ако не сте започвали регистрация, не правете нищо.</p>
      </td></tr>
    </table>
  </td></tr></table>
</body>
</html>`,
      });
    } catch (error) {
      this.logger.error(
        `Signup code email failed: ${(error as Error).message}`,
      );
      throw new ServiceUnavailableException(
        'Не успяхме да изпратим кода. Опитайте пак след малко.',
      );
    }
    return { token, email };
  }

  /** Second step: the code from the email turns into a signup token. */
  verifyEmailSignup(token: string, code: string) {
    const expired = 'Кодът е изтекъл. Поискайте нов.';
    let payload: {
      purpose?: string;
      email?: string;
      firstName?: string;
      lastName?: string;
      passwordHash?: string;
      codeMac?: string;
    };
    try {
      payload = this.jwtService.verify(token);
    } catch {
      throw new UnauthorizedException(expired);
    }
    if (
      payload.purpose !== EMAIL_SIGNUP_PENDING_PURPOSE ||
      !payload.email ||
      !payload.passwordHash ||
      !payload.codeMac
    ) {
      throw new UnauthorizedException(expired);
    }
    const expected = Buffer.from(payload.codeMac, 'hex');
    const given = Buffer.from(this.signupCodeMac(payload.email, code), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      throw new UnauthorizedException('Грешен код.');
    }

    const identity = {
      email: payload.email,
      firstName: payload.firstName ?? '',
      lastName: payload.lastName ?? '',
    };
    return {
      signup: {
        token: this.jwtService.sign(
          {
            purpose: EMAIL_SIGNUP_PURPOSE,
            ...identity,
            passwordHash: payload.passwordHash,
          },
          { expiresIn: '30m' },
        ),
        ...identity,
      },
    };
  }

  /**
   * Session for a user the caller has already authenticated by other means
   * (the end of the online registration). Never call with an id that comes
   * from a request.
   */
  async issueLoginForUser(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        userCompanies: {
          include: { company: { include: { currency: true } }, role: true },
          orderBy: { isDefault: 'desc' },
        },
      },
    });
    const defaultUserCompany =
      user?.userCompanies.find((uc) => uc.isDefault && uc.company.isActive) ||
      user?.userCompanies.find((uc) => uc.company.isActive);
    if (!user || !user.isActive || !user.loginEnabled || !defaultUserCompany) {
      throw new UnauthorizedException('Акаунтът не е активен.');
    }
    return this.issueLogin(
      { ...withoutPassword(user), defaultUserCompany },
      true,
    );
  }

  // ---- Двуфакторна автентикация -------------------------------------------

  private async isTrustedDevice(
    userId: string,
    token?: string,
  ): Promise<boolean> {
    if (!token) return false;
    const device = await this.prisma.trustedDevice.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!device || device.userId !== userId || device.expiresAt < new Date()) {
      return false;
    }
    await this.prisma.trustedDevice.update({
      where: { id: device.id },
      data: { lastUsedAt: new Date() },
    });
    return true;
  }

  private async createTwoFactorChallenge(
    user: { id: string; email: string; twoFactorMode: string },
    loginDto: Pick<LoginDto, 'rememberMe' | 'acceptTerms'>,
  ): Promise<TwoFactorChallengeResult> {
    const setup = user.twoFactorMode === 'NOT_SETUP';
    const secret = setup ? authenticator.generateSecret() : null;

    // Стари незавършени входове на същия потребител се чистят
    await this.prisma.twoFactorChallenge.deleteMany({
      where: { userId: user.id, expiresAt: { lt: new Date() } },
    });
    const challenge = await this.prisma.twoFactorChallenge.create({
      data: {
        userId: user.id,
        purpose: setup ? 'SETUP' : 'LOGIN',
        pendingSecret: secret ? encryptSecret(secret) : null,
        rememberMe: !!loginDto.rememberMe,
        acceptTerms: !!loginDto.acceptTerms,
        expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
      },
    });

    if (!setup || !secret) {
      return { twoFactor: { challengeId: challenge.id, setup: false } };
    }
    const otpauth = authenticator.keyuri(user.email, TWO_FACTOR_ISSUER, secret);
    const qrDataUrl = await QRCode.toDataURL(otpauth, {
      margin: 1,
      width: 220,
    });
    return {
      twoFactor: {
        challengeId: challenge.id,
        setup: true,
        qrDataUrl,
        manualKey: secret,
      },
    };
  }

  /**
   * Втора стъпка на входа: проверява кода от приложението. При SETUP
   * записва ключа на потребителя (режим REQUIRED). Връща същия резултат
   * като login() плюс токен за запомняне на устройството (30 дни).
   */
  async verifyTwoFactor(dto: VerifyTwoFactorDto, userAgent?: string) {
    const challenge = await this.prisma.twoFactorChallenge.findUnique({
      where: { id: dto.challengeId },
    });
    if (
      !challenge ||
      challenge.expiresAt < new Date() ||
      challenge.attempts >= CHALLENGE_MAX_ATTEMPTS
    ) {
      throw new UnauthorizedException('Грешен или изтекъл код.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: challenge.userId },
      include: {
        userCompanies: {
          include: { company: { include: { currency: true } }, role: true },
          orderBy: { isDefault: 'desc' },
        },
      },
    });
    const defaultUserCompany =
      user?.userCompanies.find((uc) => uc.isDefault && uc.company.isActive) ||
      user?.userCompanies.find((uc) => uc.company.isActive);
    if (!user || !user.isActive || !user.loginEnabled || !defaultUserCompany) {
      throw new UnauthorizedException('Грешен имейл или парола.');
    }

    const encrypted =
      challenge.purpose === 'SETUP'
        ? challenge.pendingSecret
        : user.twoFactorSecret;
    const secret = encrypted ? decryptSecretIfNeeded(encrypted) : null;
    await this.loginProtection.guardCode(user.id, async () => {
      if (secret && authenticator.check(dto.code, secret)) return;
      await this.prisma.twoFactorChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      throw new UnauthorizedException('Грешен или изтекъл код.');
    });

    // Първо записване: ключът става ключ на потребителя
    if (challenge.purpose === 'SETUP') {
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          twoFactorSecret: encrypted,
          twoFactorMode: 'REQUIRED',
          twoFactorEnabledAt: new Date(),
        },
      });
    }
    await this.prisma.twoFactorChallenge.delete({
      where: { id: challenge.id },
    });

    // Запомняне на устройството
    const trustedDeviceToken = randomBytes(32).toString('hex');
    await this.prisma.trustedDevice.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(trustedDeviceToken),
        userAgent: userAgent?.slice(0, 255) || null,
        expiresAt: new Date(
          Date.now() + TRUSTED_DEVICE_DAYS * 24 * 60 * 60 * 1000,
        ),
      },
    });
    await this.prisma.trustedDevice.deleteMany({
      where: { userId: user.id, expiresAt: { lt: new Date() } },
    });

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { password: _password, ...safeUser } = user;
    const result = await this.issueLogin(
      { ...safeUser, defaultUserCompany },
      challenge.rememberMe,
      challenge.acceptTerms,
    );
    return { ...result, trustedDeviceToken };
  }

  /** Cookie за запомненото устройство — както access_token, но винаги 30 дни */
  getTrustedDeviceCookieOptions() {
    return {
      ...this.getCookieOptions(true),
      maxAge: TRUSTED_DEVICE_DAYS * 24 * 60 * 60 * 1000,
    };
  }

  /** Издава JWT и форматира потребителя за frontend (общо за login и 2FA) */
  private async issueLogin(
    user: Awaited<ReturnType<AuthService['validateUser']>>,
    rememberMe?: boolean,
    acceptTerms?: boolean,
  ) {
    // Record terms acceptance if user accepted terms during login
    if (acceptTerms && !user.termsAcceptedAt) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { termsAcceptedAt: new Date() },
      });
      user.termsAcceptedAt = new Date();
    }

    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      companyId: user.defaultUserCompany.companyId,
      roleId: user.defaultUserCompany.roleId,
    };

    // Set token expiration based on rememberMe (30 days vs 1 day)
    const expiresIn = rememberMe ? '30d' : '1d';
    const accessToken = this.jwtService.sign(payload, { expiresIn });

    // Форматираме потребителя за frontend
    const currentCompany = user.defaultUserCompany.company;
    const currentRole = {
      ...user.defaultUserCompany.role,
      permissions: normalizePermissions(
        user.defaultUserCompany.role.permissions as any,
      ),
    };

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        middleName: user.middleName,
        phone: user.phone,
        isActive: user.isActive,
        isSuperAdmin: currentCompany.role === 'OWNER',
        termsAcceptedAt: user.termsAcceptedAt,
        currentCompany,
        currentRole,
        partnerCustomerId: user.defaultUserCompany.partnerCustomerId ?? null,
        companies: user.userCompanies.map((uc) => ({
          id: uc.company.id,
          name: uc.company.name,
          eik: uc.company.eik,
          // For the company switcher and the switch transition
          logoUrl: uc.company.logoUrl ?? null,
          // The platform's own company: shown with the product logo when it has none
          isOwner: uc.company.role === 'OWNER',
          role: uc.role,
          isDefault: uc.isDefault,
        })),
      },
      accessToken,
      rememberMe: rememberMe || false,
    };
  }

  async switchCompany(userId: string, companyId: string) {
    const userCompany = await this.prisma.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId,
          companyId,
        },
      },
      include: {
        company: {
          include: {
            currency: true,
          },
        },
        user: true,
        role: true,
      },
    });

    if (!userCompany) {
      throw new UnauthorizedException('Нямате достъп до тази фирма.');
    }

    if (!userCompany.company.isActive) {
      throw new UnauthorizedException('Фирмата не е активна.');
    }

    const payload: JwtPayload = {
      sub: userCompany.user.id,
      email: userCompany.user.email,
      companyId: userCompany.companyId,
      roleId: userCompany.roleId,
    };

    const accessToken = this.jwtService.sign(payload);

    return {
      accessToken,
      currentCompany: userCompany.company,
      currentRole: {
        ...userCompany.role,
        permissions: normalizePermissions(userCompany.role.permissions as any),
      },
      isSuperAdmin: userCompany.company.role === 'OWNER',
      partnerCustomerId: userCompany.partnerCustomerId ?? null,
    };
  }

  getCookieOptions(rememberMe: boolean = false) {
    const isProduction = this.configService.get('NODE_ENV') === 'production';
    // 30 days if rememberMe, otherwise 1 day
    const maxAge = rememberMe ? 30 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;

    if (isProduction) {
      // 'lax': бисквитката не тръгва с POST/PUT/DELETE от чужд сайт (CSRF), но
      // тръгва при отваряне на линк отвън — нужно е за линковете в имейлите
      // и за връщане от външна услуга; 'strict' би ги пратил на екрана за вход.
      // Сайтът, API-то и чатът са под cortanasoft.com, т.е. един и същ site.
      return {
        httpOnly: true,
        secure: true,
        sameSite: 'lax' as const,
        maxAge,
        path: '/',
        domain: '.cortanasoft.com',
      };
    }

    // Development: allow cross-origin cookies for local network testing
    // sameSite: 'none' requires secure: true, but we're on HTTP
    // The issue is that ports make origins different (3000 vs 3001)
    // Setting domain explicitly helps with same-host different-port scenarios
    return {
      httpOnly: true,
      secure: false,
      sameSite: 'lax' as const,
      maxAge,
      path: '/',
    };
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('Потребителят не е намерен.');
    }

    const isValid = await bcrypt.compare(currentPassword, user.password);
    if (!isValid) {
      throw new BadRequestException('Текущата парола е грешна.');
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    return { success: true };
  }

  async forgotPassword(email: string) {
    // Case-insensitive, за да съвпада с поведението при логин (а имейлът вече е
    // трим-нат + lowercase от DTO-то).
    const user = await this.prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
    });

    // Always return success to prevent email enumeration. Служител без
    // достъп (loginEnabled=false) също не получава линк.
    if (!user || !user.isActive || !user.loginEnabled) {
      return { success: true };
    }

    // Invalidate any existing unused tokens for this user
    await this.prisma.passwordReset.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    // Generate secure random token
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await this.prisma.passwordReset.create({
      data: {
        token,
        expiresAt,
        userId: user.id,
      },
    });

    // Send email
    const frontendUrl =
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:3000';
    const resetUrl = `${frontendUrl}/reset-password?token=${token}`;

    try {
      await this.mailService.send({
        to: user.email,
        subject: 'Възстановяване на парола — CortanaSoft',
        html: `<!DOCTYPE html>
<html lang="bg">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background-color:#f4f4f5;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f5;padding:40px 20px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,0.08);">

          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg,#4f46e5,#7c3aed);padding:36px 40px;text-align:center;">
              <h1 style="margin:0;color:#ffffff;font-size:26px;font-weight:700;letter-spacing:-0.5px;">CortanaSoft</h1>
              <p style="margin:8px 0 0;color:rgba(255,255,255,0.85);font-size:14px;">Възстановяване на парола</p>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:40px;">
              <h2 style="margin:0 0 20px;color:#18181b;font-size:22px;font-weight:600;">Здравейте, ${user.firstName}!</h2>

              <p style="margin:0 0 24px;color:#3f3f46;font-size:15px;line-height:1.7;">
                Получихме заявка за промяна на паролата Ви. Натиснете бутона по-долу, за да зададете нова парола.
              </p>

              <!-- CTA Button -->
              <table cellpadding="0" cellspacing="0" style="margin:0 auto 28px;">
                <tr>
                  <td style="background:linear-gradient(135deg,#4f46e5,#7c3aed);border-radius:10px;">
                    <a href="${resetUrl}" target="_blank" style="display:inline-block;padding:14px 40px;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">
                      Задай нова парола &rarr;
                    </a>
                  </td>
                </tr>
              </table>

              <!-- Security Note -->
              <table width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;background-color:#fef9c3;border:1px solid #fde68a;border-radius:8px;">
                <tr>
                  <td style="padding:14px 20px;">
                    <p style="margin:0;color:#92400e;font-size:13px;line-height:1.6;">
                      &#128274; <strong>Линкът е валиден 1 час.</strong> Ако не сте заявили промяна на паролата, игнорирайте този имейл — паролата Ви няма да бъде променена.
                    </p>
                  </td>
                </tr>
              </table>

              <p style="margin:0;color:#a1a1aa;font-size:12px;line-height:1.6;text-align:center;">
                Ако бутонът не работи, копирайте този линк в браузъра:<br>
                <a href="${resetUrl}" style="color:#4f46e5;text-decoration:none;word-break:break-all;font-size:11px;">${resetUrl}</a>
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background-color:#fafafa;padding:24px 40px;border-top:1px solid #e4e4e7;">
              <p style="margin:0 0 4px;color:#71717a;font-size:13px;text-align:center;">
                CortanaSoft &mdash; Вашият бизнес, една платформа.
              </p>
              <p style="margin:0;color:#a1a1aa;font-size:12px;text-align:center;">
                &copy; ${new Date().getFullYear()} CortanaSoft. Всички права запазени.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`,
      });
    } catch (error) {
      this.logger.error(
        `Failed to send password reset email to ${email}`,
        error,
      );
    }

    return { success: true };
  }

  async resetPassword(token: string, newPassword: string) {
    const resetRecord = await this.prisma.passwordReset.findUnique({
      where: { token },
      include: { user: true },
    });

    if (!resetRecord) {
      throw new BadRequestException(
        'Невалиден или изтекъл линк за промяна на парола',
      );
    }

    if (resetRecord.usedAt) {
      throw new BadRequestException('Този линк вече е бил използван');
    }

    if (resetRecord.expiresAt < new Date()) {
      throw new BadRequestException('Линкът е изтекъл. Моля, заявете нов.');
    }

    if (!resetRecord.user.loginEnabled) {
      throw new BadRequestException(
        'Невалиден или изтекъл линк за промяна на парола',
      );
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: resetRecord.userId },
        data: { password: hashedPassword },
      }),
      this.prisma.passwordReset.update({
        where: { id: resetRecord.id },
        data: { usedAt: new Date() },
      }),
    ]);
    this.loginProtection.clear(resetRecord.user.email);

    return { success: true };
  }
}

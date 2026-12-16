import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Verification codes one address may ask for in an hour. */
const CODES_PER_EMAIL_PER_HOUR = 3;
/** Verification codes sent to all addresses together in an hour. */
const CODES_PER_HOUR = 60;
/** Companies one network address may register in a day. */
const REGISTRATIONS_PER_IP_PER_DAY = 3;
/** Companies registered by everyone in a day, unless SIGNUP_DAILY_LIMIT says otherwise. */
const DEFAULT_REGISTRATIONS_PER_DAY = 40;

const TOO_MANY =
  'Твърде много опити. Опитайте по-късно или ни се обадете на 0876 649 967.';

/**
 * What keeps scripts out of the online registration, on top of the per-IP
 * request limits of the endpoints (the login uses the first one too):
 *  - a "not a robot" check (Cloudflare Turnstile), when its keys are set;
 *  - a hidden field no person fills in;
 *  - caps on verification emails, so the form cannot be used to flood
 *    someone's inbox;
 *  - caps on registered companies per network address and per day.
 */
@Injectable()
export class BotProtectionService {
  private readonly logger = new Logger(BotProtectionService.name);
  private readonly turnstileSecret: string;
  private readonly turnstileSiteKey: string;
  private readonly dailyLimit: number;
  // Times of the codes sent in the last hour; kept in memory, so a restart
  // starts the hour again
  private readonly codesByEmail = new Map<string, number[]>();
  private codesAll: number[] = [];

  constructor(
    config: ConfigService,
    private prisma: PrismaService,
  ) {
    this.turnstileSecret = config.get<string>('TURNSTILE_SECRET_KEY') || '';
    this.turnstileSiteKey = config.get<string>('TURNSTILE_SITE_KEY') || '';
    const limit = Number(config.get<string>('SIGNUP_DAILY_LIMIT'));
    this.dailyLimit =
      Number.isInteger(limit) && limit > 0
        ? limit
        : DEFAULT_REGISTRATIONS_PER_DAY;
  }

  /** Public key of the "not a robot" widget; null when the check is off. */
  getSiteKey(): string | null {
    return this.turnstileSecret && this.turnstileSiteKey
      ? this.turnstileSiteKey
      : null;
  }

  private tooMany(): never {
    throw new HttpException(TOO_MANY, HttpStatus.TOO_MANY_REQUESTS);
  }

  /**
   * The hidden field. A script that fills every input gives itself away; the
   * answer does not say why it was refused.
   */
  assertHuman(honeypot?: string) {
    if (honeypot && honeypot.trim() !== '') {
      throw new BadRequestException('Регистрацията не мина. Опитайте пак.');
    }
  }

  /**
   * Checks the "not a robot" token with Cloudflare. Off (always passes) until
   * both keys are configured. If Cloudflare cannot be reached the request is
   * refused: letting everyone through then would switch the protection off
   * exactly when it is being attacked.
   */
  async assertCaptcha(token: string | undefined, ip?: string) {
    if (!this.getSiteKey()) return;
    if (!token) {
      throw new BadRequestException('Потвърдете, че не сте робот.');
    }
    let success = false;
    try {
      const response = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            secret: this.turnstileSecret,
            response: token,
            ...(ip ? { remoteip: ip } : {}),
          }),
          signal: AbortSignal.timeout(8000),
        },
      );
      const result = (await response.json()) as { success?: boolean };
      success = result.success === true;
    } catch (error) {
      this.logger.warn(
        `Turnstile check failed to run: ${(error as Error).message}`,
      );
      throw new HttpException(
        'Проверката не мина. Опитайте пак след малко.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    if (!success) {
      throw new BadRequestException(
        'Проверката „не съм робот“ не мина. Опитайте пак.',
      );
    }
  }

  /** Counts a verification email about to be sent; refuses past the caps. */
  countVerificationEmail(email: string) {
    const now = Date.now();
    const recent = (times: number[]) =>
      times.filter((time) => now - time < HOUR_MS);

    this.codesAll = recent(this.codesAll);
    // Addresses nobody asked about for an hour are dropped here, so the map
    // does not grow without end
    for (const [key, times] of this.codesByEmail) {
      const kept = recent(times);
      if (kept.length === 0) this.codesByEmail.delete(key);
      else this.codesByEmail.set(key, kept);
    }

    const key = email.toLowerCase();
    const mine = this.codesByEmail.get(key) ?? [];
    if (
      mine.length >= CODES_PER_EMAIL_PER_HOUR ||
      this.codesAll.length >= CODES_PER_HOUR
    ) {
      this.tooMany();
    }
    this.codesByEmail.set(key, [...mine, now]);
    this.codesAll.push(now);
  }

  /** Refuses a registration past the caps per network address and per day. */
  async assertRegistrationAllowed(ip?: string) {
    const since = new Date(Date.now() - DAY_MS);
    const [fromIp, total] = await Promise.all([
      ip
        ? this.prisma.termsAcceptance.count({
            where: {
              ipAddress: ip,
              acceptedAt: { gte: since },
              company: { signupIndustry: { not: null } },
            },
          })
        : 0,
      this.prisma.company.count({
        where: { signupIndustry: { not: null }, createdAt: { gte: since } },
      }),
    ]);
    if (fromIp >= REGISTRATIONS_PER_IP_PER_DAY) this.tooMany();
    if (total >= this.dailyLimit) {
      this.logger.warn(
        `Daily registration limit reached (${total}/${this.dailyLimit})`,
      );
      this.tooMany();
    }
  }
}

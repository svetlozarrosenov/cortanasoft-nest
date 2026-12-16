import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  PERMISSIONS_CONFIG,
  RolePermissions,
  createEmptyPermissions,
  createFullPermissions,
  normalizePermissions,
} from '../common/config/permissions.config';
import { AuthService, SignupIdentity } from '../auth/auth.service';
import { CompanyLookupService } from '../company-lookup/company-lookup.service';
import { CortanaPlansService } from '../cortana-plans/cortana-plans.service';
import { CortanaPlansStripeService } from '../cortana-plans/cortana-plans-stripe.service';
import { SignupNoticeService } from './signup-notice.service';
import { ChoosePlanDto } from '../cortana-plans/cortana-plans.dto';
import {
  OWNER_ROLE_NAME,
  SIGNUP_INDUSTRIES,
  TERMS_DOCUMENTS,
  TERMS_VERSION,
  TRIAL_DAYS,
  buildOwnerPermissions,
  findSignupIndustry,
  modulesForIndustry,
  selfServiceModuleKeys,
} from './signup.config';

export interface CreateTrialCompanyInput {
  identity: SignupIdentity;
  eik: string;
  companyName: string;
  phone: string;
  industry: string;
  address?: string;
  city?: string;
  postalCode?: string;
  molName?: string;
  ipAddress?: string;
  userAgent?: string;
}

const EIK_TAKEN =
  'Фирма с този ЕИК вече е регистрирана. Ако е вашата, пишете ни на info@cortanasoft.com.';

@Injectable()
export class SignupService {
  private readonly logger = new Logger(SignupService.name);

  constructor(
    private prisma: PrismaService,
    private authService: AuthService,
    private companyLookup: CompanyLookupService,
    private cortanaPlans: CortanaPlansService,
    private cortanaStripe: CortanaPlansStripeService,
    private notice: SignupNoticeService,
  ) {}

  /** Industries with the modules each one starts with (for the form). */
  listIndustries() {
    return SIGNUP_INDUSTRIES.map((industry) => ({
      key: industry.key,
      label: industry.label,
      modules: modulesForIndustry(industry),
    }));
  }

  /**
   * Company details by EIK for the registration form. Only for someone who
   * already proved an account or an address (the signup token), so the public
   * registry is not open to anonymous callers through us.
   */
  async lookupCompany(token: string, eik: string) {
    this.authService.verifySignupToken(token);

    const taken = await this.prisma.company.findUnique({
      where: { eik },
      select: { id: true },
    });
    if (taken) return { eik, taken: true, found: false as const };

    try {
      const result = await this.companyLookup.lookup(eik);
      return {
        eik,
        taken: false,
        found: result.found,
        name: result.fullName ?? result.name,
        address: result.address,
        city: result.city,
        postalCode: result.postalCode,
        molName: result.manager,
        status: result.status,
      };
    } catch (error) {
      // The registry being busy or down must not stop a registration: the
      // person types the name by hand.
      this.logger.warn(
        `EIK lookup failed during signup: ${(error as Error).message}`,
      );
      return { eik, taken: false, found: false as const, unavailable: true };
    }
  }

  async completeSignup(
    token: string,
    input: Omit<CreateTrialCompanyInput, 'identity'>,
  ) {
    const identity = this.authService.verifySignupToken(token);
    const { userId, companyId } = await this.createTrialCompany({
      ...input,
      identity,
    });
    // The new company goes into the main tenant's CRM as a lead, with its
    // plan. A failure here must not undo the registration: the plan is also
    // created the first time the client opens "Избери план".
    let planId: string | null = null;
    try {
      const plan = await this.cortanaPlans.ensureForCompany(companyId, {
        userId,
        contact: {
          firstName: identity.firstName,
          lastName: identity.lastName,
          email: identity.email.toLowerCase(),
          phone: input.phone,
        },
      });
      planId = plan?.id ?? null;
    } catch (error) {
      this.logger.error(
        `Plan for new company ${companyId} was not created: ${(error as Error).message}`,
      );
    }
    // Not awaited: the client does not wait for our email to go out
    void this.notice.companyRegistered({
      companyName: input.companyName.trim(),
      eik: input.eik,
      industry: findSignupIndustry(input.industry)?.label ?? input.industry,
      personName: `${identity.firstName} ${identity.lastName}`.trim(),
      email: identity.email.toLowerCase(),
      phone: input.phone,
      planId,
    });
    return this.authService.issueLoginForUser(userId);
  }

  /**
   * The one place a self-registered company comes into being: the company
   * (marked as trial), the owner role with the industry's modules, the owner
   * user and the record of the accepted terms, all or nothing.
   */
  async createTrialCompany(input: CreateTrialCompanyInput) {
    const industry = findSignupIndustry(input.industry);
    if (!industry) throw new BadRequestException('Изберете бранш');

    const eik = input.eik.replace(/\D/g, '');
    if (!/^\d{9}$|^\d{13}$/.test(eik)) {
      throw new BadRequestException('ЕИК трябва да е 9 или 13 цифри');
    }
    const companyName = input.companyName.trim();
    if (companyName.length < 2) {
      throw new BadRequestException('Въведете име на фирмата');
    }

    const email = input.identity.email.toLowerCase();
    const moduleKeys = modulesForIndustry(industry);
    const permissions = buildOwnerPermissions(moduleKeys);
    // A Google registration gets a password nobody knows: that account signs
    // in with Google (or sets a password through "forgotten password").
    const password =
      input.identity.passwordHash ??
      (await bcrypt.hash(randomBytes(32).toString('hex'), 10));
    const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (
          await tx.company.findUnique({ where: { eik }, select: { id: true } })
        ) {
          throw new ConflictException(EIK_TAKEN);
        }
        const existingUser = await tx.user.findFirst({
          where: {
            OR: [
              ...(input.identity.googleSub
                ? [{ googleSub: input.identity.googleSub }]
                : []),
              { email: { equals: email, mode: 'insensitive' as const } },
            ],
          },
          select: { id: true },
        });
        if (existingUser) {
          throw new ConflictException('Този имейл вече има акаунт. Влезте.');
        }

        const [country, currency] = await Promise.all([
          tx.country.findUnique({
            where: { code: 'BG' },
            select: { id: true },
          }),
          tx.currency.findFirst({
            where: { code: 'EUR' },
            select: { id: true },
          }),
        ]);

        const company = await tx.company.create({
          data: {
            name: companyName,
            eik,
            address: input.address?.trim() || null,
            city: input.city?.trim() || null,
            postalCode: input.postalCode?.trim() || null,
            molName: input.molName?.trim() || null,
            phone: input.phone,
            email,
            countryId: country?.id ?? null,
            currencyId: currency?.id ?? null,
            isTrial: true,
            trialEndsAt,
            signupIndustry: industry.key,
            // The service pages are also gated by this per-company switch
            serviceModuleEnabled: moduleKeys.includes('service'),
          },
        });

        const role = await tx.role.create({
          data: {
            name: OWNER_ROLE_NAME,
            description: 'Пълен достъп до включените модули',
            permissions: permissions as unknown as Prisma.InputJsonValue,
            isDefault: true,
            companyId: company.id,
          },
        });

        const now = new Date();
        const user = await tx.user.create({
          data: {
            email,
            password,
            firstName: input.identity.firstName || email.split('@')[0],
            lastName: input.identity.lastName || '',
            phone: input.phone,
            googleSub: input.identity.googleSub ?? null,
            termsAcceptedAt: now,
          },
        });

        await tx.userCompany.create({
          data: {
            userId: user.id,
            companyId: company.id,
            roleId: role.id,
            isDefault: true,
          },
        });

        await tx.termsAcceptance.create({
          data: {
            userId: user.id,
            companyId: company.id,
            version: TERMS_VERSION,
            documents: TERMS_DOCUMENTS,
            ipAddress: input.ipAddress?.slice(0, 100) ?? null,
            userAgent: input.userAgent?.slice(0, 500) ?? null,
            acceptedAt: now,
          },
        });

        return { companyId: company.id, userId: user.id, roleId: role.id };
      });
    } catch (error) {
      // Two registrations racing for the same EIK or email
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(EIK_TAKEN);
      }
      throw error;
    }
  }

  // ---- Modules of a self-registered company ---------------------------------

  /**
   * The role of the person who registered the company, if the company is
   * self-registered. Only that person manages the modules; every other
   * company's access is set from Администрация.
   */
  private async findRegistrantRole(companyId: string, userId: string) {
    const [company, acceptance, membership] = await Promise.all([
      this.prisma.company.findUnique({
        where: { id: companyId },
        select: { signupIndustry: true },
      }),
      this.prisma.termsAcceptance.findFirst({
        where: { companyId, userId },
        select: { id: true },
      }),
      this.prisma.userCompany.findUnique({
        where: { userId_companyId: { userId, companyId } },
        include: { role: true },
      }),
    ]);
    if (!company?.signupIndustry || !acceptance || !membership) {
      throw new ForbiddenException(
        'Модулите на тази фирма се управляват от CortanaSoft.',
      );
    }
    return membership.role;
  }

  async listModules(companyId: string, userId: string) {
    const role = await this.findRegistrantRole(companyId, userId);
    const permissions = normalizePermissions(
      role.permissions as unknown as RolePermissions,
    );
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
      select: { signupIndustry: true },
    });
    const industry =
      findSignupIndustry(company?.signupIndustry ?? '') ??
      findSignupIndustry('other');
    const packageModules = new Set(
      industry ? modulesForIndustry(industry) : [],
    );
    const pricing = await this.cortanaPlans.getPricing();
    return {
      // Monthly price of a module outside the package
      modulePrice: pricing.modulePrice,
      modules: selfServiceModuleKeys().map((key) => ({
        key,
        // Part of the package the company started with at registration;
        // anything else is an add-on
        included: packageModules.has(key),
        // Translation key of the module's name, the same one the menu uses
        labelKey:
          PERMISSIONS_CONFIG.find((module) => module.key === key)?.labelKey ??
          key,
        enabled: !!permissions.modules[key]?.enabled,
      })),
    };
  }

  /**
   * Switches one module on (every page, action and column) or off in the
   * registrant's role. The change applies from the next request.
   */
  async setModule(
    companyId: string,
    userId: string,
    moduleKey: string,
    enabled: boolean,
  ) {
    if (!selfServiceModuleKeys().includes(moduleKey)) {
      throw new BadRequestException('Непознат модул');
    }
    const role = await this.findRegistrantRole(companyId, userId);
    const permissions = normalizePermissions(
      role.permissions as unknown as RolePermissions,
    );
    const source = enabled ? createFullPermissions() : createEmptyPermissions();
    permissions.modules[moduleKey] = source.modules[moduleKey];

    await this.prisma.role.update({
      where: { id: role.id },
      data: { permissions: permissions as unknown as Prisma.InputJsonValue },
    });
    if (moduleKey === 'service') {
      await this.prisma.company.update({
        where: { id: companyId },
        data: { serviceModuleEnabled: enabled },
      });
    }
    // The plan follows: a module outside the package is a priced line
    await this.cortanaPlans.syncModules(companyId, userId);
    await this.cortanaStripe.syncSubscription(companyId);
    return this.listModules(companyId, userId);
  }

  // ---- Plan of a self-registered company ------------------------------------

  /** Prices and the company's own plan, for the person who registered it. */
  async getPlan(companyId: string, userId: string) {
    await this.findRegistrantRole(companyId, userId);
    const plan = await this.cortanaPlans.getForTenant(companyId);
    // cardPayments: whether "pay by card" can be offered at all
    return { ...plan, cardPayments: this.cortanaStripe.enabled };
  }

  async choosePlan(companyId: string, userId: string, dto: ChoosePlanDto) {
    await this.findRegistrantRole(companyId, userId);
    const plan = await this.cortanaPlans.chooseForTenant(
      companyId,
      userId,
      dto,
    );
    await this.cortanaStripe.syncSubscription(companyId);
    return { ...plan, cardPayments: this.cortanaStripe.enabled };
  }

  /** The Stripe page where the registrant pays the chosen plan by card. */
  async startCardPayment(companyId: string, userId: string) {
    await this.findRegistrantRole(companyId, userId);
    return this.cortanaStripe.createCheckout(companyId);
  }

  /** Stripe's page for the card, past payments and cancelling. */
  async openBillingPortal(companyId: string, userId: string) {
    await this.findRegistrantRole(companyId, userId);
    return this.cortanaStripe.createPortal(companyId);
  }
}

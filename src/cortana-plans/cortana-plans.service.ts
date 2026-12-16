import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { PaymentsService } from '../payments/payments.service';
import {
  RolePermissions,
  normalizePermissions,
} from '../common/config/permissions.config';
import {
  findSignupIndustry,
  modulesForIndustry,
  selfServiceModuleKeys,
} from '../signup/signup.config';
import {
  AddonValues,
  PlanLineDraft,
  PricingValues,
  addMonths,
  buildPlanLines,
  moduleName,
  monthlyTotalOf,
  periodAmounts,
  round2,
} from './cortana-plans.pricing';
import {
  ChoosePlanDto,
  MarkPaidDto,
  QueryPlansDto,
  SaveAddonDto,
  UpdatePlanDto,
  UpdatePricingDto,
} from './cortana-plans.dto';

const PRICING_ID = 'default';

/** SKU of the service product a plan line is sold as in the main tenant. */
function skuForLine(line: { kind: string; key: string | null }): string {
  switch (line.kind) {
    case 'BASE':
      return 'CORTANA-PLAN';
    case 'USER':
      return 'CORTANA-USER';
    case 'MODULE':
      return 'CORTANA-MODULE';
    case 'AI':
      return 'CORTANA-AI';
    case 'ADDON':
      return `CORTANA-ADDON-${(line.key ?? '').toUpperCase()}`;
    default:
      return 'CORTANA-SERVICE';
  }
}

const PRODUCT_NAMES: Record<string, string> = {
  'CORTANA-PLAN': 'CortanaSoft, основен план',
  'CORTANA-USER': 'CortanaSoft, допълнителен потребител',
  'CORTANA-MODULE': 'CortanaSoft, допълнителен модул',
  'CORTANA-AI': 'Кортана AI',
  'CORTANA-SERVICE': 'CortanaSoft, услуга по план',
};

function formatDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}.${month}.${date.getFullYear()}`;
}

const BILLING_NAMES = { MONTHLY: 'месечно', YEARLY: 'годишно' };

@Injectable()
export class CortanaPlansService {
  private readonly logger = new Logger(CortanaPlansService.name);

  constructor(
    private prisma: PrismaService,
    private ordersService: OrdersService,
    private paymentsService: PaymentsService,
  ) {}

  // ---- Price list -----------------------------------------------------------

  async getPricing(): Promise<PricingValues> {
    const row = await this.prisma.cortanaPlanPricing.upsert({
      where: { id: PRICING_ID },
      update: {},
      create: { id: PRICING_ID },
    });
    return {
      basePrice: Number(row.basePrice),
      includedUsers: row.includedUsers,
      extraUserPrice: Number(row.extraUserPrice),
      modulePrice: Number(row.modulePrice),
      aiPrice: Number(row.aiPrice),
      yearlyDiscountPercent: Number(row.yearlyDiscountPercent),
    };
  }

  /**
   * New prices apply to plans from their next change on; a plan keeps the
   * prices it was chosen at until then.
   */
  async updatePricing(dto: UpdatePricingDto) {
    await this.prisma.cortanaPlanPricing.upsert({
      where: { id: PRICING_ID },
      update: { ...dto },
      create: { id: PRICING_ID, ...dto },
    });
    return this.getPricing();
  }

  async listAddons(onlyActive = false) {
    const rows = await this.prisma.cortanaPlanAddon.findMany({
      where: onlyActive ? { isActive: true } : undefined,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      key: row.key,
      name: row.name,
      description: row.description,
      monthlyPrice: Number(row.monthlyPrice),
      isActive: row.isActive,
    }));
  }

  async createAddon(dto: SaveAddonDto) {
    const taken = await this.prisma.cortanaPlanAddon.findUnique({
      where: { key: dto.key },
      select: { id: true },
    });
    if (taken) throw new ConflictException('Вече има добавка с този ключ');
    const count = await this.prisma.cortanaPlanAddon.count();
    await this.prisma.cortanaPlanAddon.create({
      data: {
        key: dto.key,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        monthlyPrice: dto.monthlyPrice,
        isActive: dto.isActive ?? true,
        sortOrder: count,
      },
    });
    return this.listAddons();
  }

  /** The key stays as it is: plans refer to the add-on by it. */
  async updateAddon(id: string, dto: SaveAddonDto) {
    const addon = await this.prisma.cortanaPlanAddon.findUnique({
      where: { id },
    });
    if (!addon) throw new NotFoundException('Добавката не е намерена');
    await this.prisma.cortanaPlanAddon.update({
      where: { id },
      data: {
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        monthlyPrice: dto.monthlyPrice,
        isActive: dto.isActive ?? addon.isActive,
      },
    });
    return this.listAddons();
  }

  async removeAddon(id: string) {
    const addon = await this.prisma.cortanaPlanAddon.findUnique({
      where: { id },
    });
    if (!addon) throw new NotFoundException('Добавката не е намерена');
    const used = await this.prisma.cortanaPlan.count({
      where: { addonKeys: { has: addon.key } },
    });
    if (used > 0) {
      throw new BadRequestException(
        'Добавката е избрана в план. Изключете я, вместо да я триете.',
      );
    }
    await this.prisma.cortanaPlanAddon.delete({ where: { id } });
    return this.listAddons();
  }

  // ---- Shared ---------------------------------------------------------------

  private mainTenant() {
    return this.prisma.company.findFirst({ where: { role: 'OWNER' } });
  }

  /**
   * Modules a self-registered company has switched on outside the package it
   * started with. Read from the role of the person who registered it.
   */
  private async extraModuleKeys(company: {
    id: string;
    signupIndustry: string | null;
  }): Promise<string[]> {
    if (!company.signupIndustry) return [];
    const acceptance = await this.prisma.termsAcceptance.findFirst({
      where: { companyId: company.id },
      orderBy: { acceptedAt: 'asc' },
      select: { userId: true },
    });
    if (!acceptance) return [];
    const membership = await this.prisma.userCompany.findUnique({
      where: {
        userId_companyId: { userId: acceptance.userId, companyId: company.id },
      },
      include: { role: true },
    });
    if (!membership?.role) return [];
    const permissions = normalizePermissions(
      membership.role.permissions as unknown as RolePermissions,
    );
    const industry =
      findSignupIndustry(company.signupIndustry) ?? findSignupIndustry('other');
    const packageModules = new Set(
      industry ? modulesForIndustry(industry) : [],
    );
    return selfServiceModuleKeys().filter(
      (key) => !packageModules.has(key) && !!permissions.modules[key]?.enabled,
    );
  }

  private async activeAddons(): Promise<AddonValues[]> {
    return (await this.listAddons(true)).map((addon) => ({
      key: addon.key,
      name: addon.name,
      monthlyPrice: addon.monthlyPrice,
    }));
  }

  /** Replaces the lines of a plan and stores the new monthly total. */
  private async writeLines(
    tx: Prisma.TransactionClient,
    planId: string,
    lines: PlanLineDraft[],
  ) {
    await tx.cortanaPlanLine.deleteMany({ where: { planId } });
    if (lines.length > 0) {
      await tx.cortanaPlanLine.createMany({
        data: lines.map((line) => ({ planId, ...line })),
      });
    }
    await tx.cortanaPlan.update({
      where: { id: planId },
      data: { monthlyTotal: monthlyTotalOf(lines) },
    });
  }

  private event(
    tx: Prisma.TransactionClient,
    planId: string,
    type: string,
    message: string,
    userId?: string | null,
  ) {
    return tx.cortanaPlanEvent.create({
      data: { planId, type, message, userId: userId ?? null },
    });
  }

  // ---- A plan comes into being ----------------------------------------------

  /**
   * The record of a client company in the main tenant's CRM: the one with the
   * same EIK if it is already there, otherwise a new lead.
   */
  private async findOrCreateCustomer(
    mainTenantId: string,
    company: {
      name: string;
      eik: string | null;
      vatNumber: string | null;
      molName: string | null;
      email: string | null;
      phone: string | null;
      address: string | null;
      city: string | null;
      postalCode: string | null;
      countryId: string | null;
      signupIndustry: string | null;
    },
    contact?: {
      firstName: string;
      lastName: string;
      email: string;
      phone?: string;
    },
  ) {
    if (company.eik) {
      const existing = await this.prisma.customer.findUnique({
        where: { companyId_eik: { companyId: mainTenantId, eik: company.eik } },
        select: { id: true },
      });
      if (existing) return existing.id;
    }

    const industry = findSignupIndustry(company.signupIndustry ?? '');
    const contactName = contact
      ? `${contact.firstName} ${contact.lastName}`.trim()
      : '';
    const customer = await this.prisma.customer.create({
      data: {
        type: 'COMPANY',
        stage: 'LEAD',
        source: company.signupIndustry ? 'WEBSITE' : null,
        companyName: company.name,
        eik: company.eik,
        vatNumber: company.vatNumber,
        molName: company.molName,
        email: contact?.email ?? company.email,
        phone: company.phone,
        address: company.address,
        city: company.city,
        postalCode: company.postalCode,
        countryId: company.countryId,
        notes: company.signupIndustry
          ? `Саморегистрация в CortanaSoft.${industry ? ` Бранш: ${industry.label}.` : ''}`
          : null,
        tags: company.signupIndustry ? ['саморегистрация'] : [],
        companyId: mainTenantId,
        ...(contact && contactName
          ? {
              contacts: {
                create: {
                  name: contactName,
                  email: contact.email,
                  phone: contact.phone ?? null,
                  isPrimary: true,
                  companyId: mainTenantId,
                },
              },
            }
          : {}),
      },
      select: { id: true },
    });
    return customer.id;
  }

  /**
   * Makes sure a client company has its plan and its CRM record in the main
   * tenant. Safe to call again: an existing plan is returned untouched.
   * Returns null for the main tenant itself or when there is no main tenant.
   */
  async ensureForCompany(
    tenantCompanyId: string,
    options: {
      contact?: {
        firstName: string;
        lastName: string;
        email: string;
        phone?: string;
      };
      userId?: string | null;
      custom?: boolean;
    } = {},
  ) {
    const existing = await this.prisma.cortanaPlan.findUnique({
      where: { tenantCompanyId },
    });
    if (existing) return existing;

    const [company, mainTenant] = await Promise.all([
      this.prisma.company.findUnique({ where: { id: tenantCompanyId } }),
      this.mainTenant(),
    ]);
    if (!company || !mainTenant || company.id === mainTenant.id) return null;

    const customerId = await this.findOrCreateCustomer(
      mainTenant.id,
      company,
      options.contact,
    );
    const pricing = await this.getPricing();
    const extraModules = await this.extraModuleKeys(company);
    const lines = options.custom
      ? []
      : buildPlanLines(
          pricing,
          {
            users: pricing.includedUsers,
            aiEnabled: false,
            addonKeys: [],
            extraModuleKeys: extraModules,
          },
          [],
        );

    try {
      return await this.prisma.$transaction(async (tx) => {
        const plan = await tx.cortanaPlan.create({
          data: {
            tenantCompanyId,
            customerId,
            status: company.isTrial ? 'TRIAL' : 'PENDING',
            channel: options.custom ? 'BANK' : 'CARD',
            custom: !!options.custom,
            users: pricing.includedUsers,
            yearlyDiscountPercent: pricing.yearlyDiscountPercent,
          },
        });
        await this.writeLines(tx, plan.id, lines);
        await this.event(
          tx,
          plan.id,
          'CREATED',
          company.isTrial && company.trialEndsAt
            ? `Регистрация. Пробен период до ${formatDate(company.trialEndsAt)}.`
            : 'Планът е създаден.',
          options.userId,
        );
        return tx.cortanaPlan.findUniqueOrThrow({ where: { id: plan.id } });
      });
    } catch (error) {
      // Two requests creating the same plan at once: the other one won
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return this.prisma.cortanaPlan.findUnique({
          where: { tenantCompanyId },
        });
      }
      throw error;
    }
  }

  // ---- The client's own view (called through SignupService) -----------------

  /** Prices, extras on offer and the company's own plan, for "Избери план". */
  async getForTenant(tenantCompanyId: string) {
    const [plan, pricing, addons] = await Promise.all([
      this.ensureForCompany(tenantCompanyId),
      this.getPricing(),
      this.listAddons(true),
    ]);
    if (!plan) return { pricing, addons, plan: null };

    const lines = await this.prisma.cortanaPlanLine.findMany({
      where: { planId: plan.id },
      orderBy: { sortOrder: 'asc' },
    });
    return {
      pricing,
      addons: addons.map(({ key, name, description, monthlyPrice }) => ({
        key,
        name,
        description,
        monthlyPrice,
      })),
      plan: {
        status: plan.status,
        billing: plan.billing,
        users: plan.users,
        aiEnabled: plan.aiEnabled,
        addonKeys: plan.addonKeys,
        custom: plan.custom,
        monthlyTotal: Number(plan.monthlyTotal),
        yearlyDiscountPercent: Number(plan.yearlyDiscountPercent),
        currentPeriodEnd: plan.currentPeriodEnd,
        hasSubscription: !!plan.stripeSubscriptionId,
        lines: lines.map((line) => ({
          kind: line.kind,
          key: line.key,
          name: line.name,
          quantity: Number(line.quantity),
          unitPrice: Number(line.unitPrice),
        })),
      },
    };
  }

  /** The client chooses users, billing and extras. */
  async chooseForTenant(
    tenantCompanyId: string,
    userId: string,
    dto: ChoosePlanDto,
  ) {
    const plan = await this.ensureForCompany(tenantCompanyId);
    if (!plan) throw new NotFoundException('Планът не е намерен');
    if (plan.custom) {
      throw new ForbiddenException(
        'Планът ви е по договор. Обадете ни се, за да го променим.',
      );
    }
    if (plan.status === 'CANCELLED') {
      throw new ForbiddenException(
        'Планът е спрян. Обадете ни се, за да го пуснем отново.',
      );
    }
    await this.applyChoice(plan.id, userId, dto, true);
    return this.getForTenant(tenantCompanyId);
  }

  /**
   * Called after the client switches a module on or off: the plan follows.
   * A hand-written plan is left alone.
   */
  async syncModules(tenantCompanyId: string, userId: string) {
    const plan = await this.prisma.cortanaPlan.findUnique({
      where: { tenantCompanyId },
    });
    if (!plan || plan.custom) return;
    await this.applyChoice(plan.id, userId, {}, false);
  }

  /**
   * Recalculates a price-list plan from a (partial) choice and writes what
   * changed to its history. byClient moves a trial plan to "chosen".
   */
  private async applyChoice(
    planId: string,
    userId: string | null,
    change: Partial<ChoosePlanDto>,
    byClient: boolean,
  ) {
    const plan = await this.prisma.cortanaPlan.findUniqueOrThrow({
      where: { id: planId },
      include: { tenantCompany: true, lines: true },
    });
    const [pricing, addons] = await Promise.all([
      this.getPricing(),
      this.activeAddons(),
    ]);

    const users = change.users ?? plan.users;
    if (users < pricing.includedUsers) {
      throw new BadRequestException(
        `Планът включва ${pricing.includedUsers} потребители`,
      );
    }
    const billing = change.billing ?? plan.billing;
    const aiEnabled = change.aiEnabled ?? plan.aiEnabled;
    const offered = new Set(addons.map((addon) => addon.key));
    const addonKeys = [...new Set(change.addonKeys ?? plan.addonKeys)].filter(
      (key) => offered.has(key),
    );
    const extraModules = await this.extraModuleKeys(plan.tenantCompany);

    const lines = buildPlanLines(
      pricing,
      { users, aiEnabled, addonKeys, extraModuleKeys: extraModules },
      addons,
    );

    // What changed, in words, for the history
    const notes: { type: string; message: string }[] = [];
    if (users !== plan.users) {
      notes.push({
        type: 'USERS',
        message: `Потребители: ${plan.users} → ${users}.`,
      });
    }
    if (billing !== plan.billing) {
      notes.push({
        type: 'BILLING',
        message: `Плащане: ${BILLING_NAMES[plan.billing]} → ${BILLING_NAMES[billing]}.`,
      });
    }
    if (aiEnabled !== plan.aiEnabled) {
      notes.push({
        type: aiEnabled ? 'ADDED' : 'REMOVED',
        message: aiEnabled ? 'Добавено: Кортана AI.' : 'Махнато: Кортана AI.',
      });
    }
    const addonName = (key: string) =>
      addons.find((addon) => addon.key === key)?.name ?? key;
    for (const key of addonKeys) {
      if (!plan.addonKeys.includes(key)) {
        notes.push({ type: 'ADDED', message: `Добавено: ${addonName(key)}.` });
      }
    }
    for (const key of plan.addonKeys) {
      if (!addonKeys.includes(key)) {
        notes.push({ type: 'REMOVED', message: `Махнато: ${addonName(key)}.` });
      }
    }
    const oldModules = plan.lines
      .filter((line) => line.kind === 'MODULE' && line.key)
      .map((line) => line.key as string);
    for (const key of extraModules) {
      if (!oldModules.includes(key)) {
        notes.push({
          type: 'ADDED',
          message: `Добавен модул: ${moduleName(key)}.`,
        });
      }
    }
    for (const key of oldModules) {
      if (!extraModules.includes(key)) {
        notes.push({
          type: 'REMOVED',
          message: `Махнат модул: ${moduleName(key)}.`,
        });
      }
    }

    const chosenNow = byClient && plan.status === 'TRIAL';
    await this.prisma.$transaction(async (tx) => {
      await tx.cortanaPlan.update({
        where: { id: plan.id },
        data: {
          users,
          billing,
          aiEnabled,
          addonKeys,
          yearlyDiscountPercent: pricing.yearlyDiscountPercent,
          ...(chosenNow ? { status: 'PENDING' } : {}),
        },
      });
      await this.writeLines(tx, plan.id, lines);
      if (chosenNow) {
        const amounts = periodAmounts(
          monthlyTotalOf(lines),
          billing,
          pricing.yearlyDiscountPercent,
        );
        await this.event(
          tx,
          plan.id,
          'CHOSEN',
          `Клиентът избра план: ${BILLING_NAMES[billing]}, ${users} потребители, ${amounts.net.toFixed(2)} € за периода без ДДС.`,
          userId,
        );
      }
      for (const note of notes) {
        await this.event(tx, plan.id, note.type, note.message, userId);
      }
    });
  }

  // ---- The main tenant's screens --------------------------------------------

  async list(query: QueryPlansDto) {
    const search = query.search?.trim();
    const plans = await this.prisma.cortanaPlan.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(search
          ? {
              tenantCompany: {
                OR: [
                  { name: { contains: search, mode: 'insensitive' } },
                  { eik: { contains: search } },
                ],
              },
            }
          : {}),
      },
      include: {
        tenantCompany: {
          select: {
            id: true,
            name: true,
            eik: true,
            isTrial: true,
            trialEndsAt: true,
          },
        },
        customer: { select: { id: true, companyName: true, stage: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return {
      plans: plans.map((plan) => ({
        id: plan.id,
        status: plan.status,
        billing: plan.billing,
        channel: plan.channel,
        users: plan.users,
        custom: plan.custom,
        monthlyTotal: Number(plan.monthlyTotal),
        currentPeriodEnd: plan.currentPeriodEnd,
        createdAt: plan.createdAt,
        tenantCompany: plan.tenantCompany,
        customer: plan.customer,
      })),
    };
  }

  async findOne(id: string) {
    const plan = await this.prisma.cortanaPlan.findUnique({
      where: { id },
      include: {
        tenantCompany: {
          select: {
            id: true,
            name: true,
            eik: true,
            email: true,
            phone: true,
            isTrial: true,
            trialEndsAt: true,
            signupIndustry: true,
            createdAt: true,
          },
        },
        customer: {
          select: {
            id: true,
            companyName: true,
            stage: true,
            email: true,
            phone: true,
          },
        },
        lines: { orderBy: { sortOrder: 'asc' } },
        events: { orderBy: { createdAt: 'desc' }, take: 200 },
        sales: {
          orderBy: { periodStart: 'desc' },
          include: {
            order: {
              select: {
                id: true,
                orderNumber: true,
                orderDate: true,
                total: true,
                paymentStatus: true,
                currency: { select: { code: true } },
              },
            },
          },
        },
      },
    });
    if (!plan) throw new NotFoundException('Планът не е намерен');

    const userIds = [
      ...new Set(plan.events.map((event) => event.userId).filter(Boolean)),
    ] as string[];
    const [people, activeUsers] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, firstName: true, lastName: true },
      }),
      this.prisma.userCompany.count({
        where: {
          companyId: plan.tenantCompanyId,
          user: { isActive: true },
        },
      }),
    ]);
    const names = new Map<string, string>();
    for (const person of people) {
      names.set(person.id, `${person.firstName} ${person.lastName}`.trim());
    }
    const industry = findSignupIndustry(
      plan.tenantCompany.signupIndustry ?? '',
    );
    const amounts = periodAmounts(
      Number(plan.monthlyTotal),
      plan.billing,
      Number(plan.yearlyDiscountPercent),
    );

    return {
      id: plan.id,
      status: plan.status,
      billing: plan.billing,
      channel: plan.channel,
      users: plan.users,
      activeUsers,
      aiEnabled: plan.aiEnabled,
      addonKeys: plan.addonKeys,
      custom: plan.custom,
      monthlyTotal: Number(plan.monthlyTotal),
      yearlyDiscountPercent: Number(plan.yearlyDiscountPercent),
      periodAmount: amounts.net,
      currentPeriodStart: plan.currentPeriodStart,
      currentPeriodEnd: plan.currentPeriodEnd,
      firstPaidAt: plan.firstPaidAt,
      cancelledAt: plan.cancelledAt,
      notes: plan.notes,
      createdAt: plan.createdAt,
      tenantCompany: {
        ...plan.tenantCompany,
        industryLabel: industry?.label ?? null,
      },
      customer: plan.customer,
      lines: plan.lines.map((line) => ({
        id: line.id,
        kind: line.kind,
        key: line.key,
        name: line.name,
        quantity: Number(line.quantity),
        unitPrice: Number(line.unitPrice),
      })),
      events: plan.events.map((event) => ({
        id: event.id,
        type: event.type,
        message: event.message,
        userName: event.userId ? (names.get(event.userId) ?? null) : null,
        createdAt: event.createdAt,
      })),
      sales: plan.sales.map((sale) => ({
        id: sale.id,
        periodStart: sale.periodStart,
        periodEnd: sale.periodEnd,
        order: {
          id: sale.order.id,
          orderNumber: sale.order.orderNumber,
          orderDate: sale.order.orderDate,
          total: Number(sale.order.total),
          paymentStatus: sale.order.paymentStatus,
          currencyCode: sale.order.currency?.code ?? null,
        },
      })),
    };
  }

  /** Client companies that have no plan yet (to write one by hand). */
  async companiesWithoutPlan() {
    const companies = await this.prisma.company.findMany({
      where: { role: 'CLIENT', cortanaPlan: null },
      select: { id: true, name: true, eik: true },
      orderBy: { name: 'asc' },
    });
    return { companies };
  }

  /** A hand-written plan for a company that did not register by itself. */
  async createForCompany(tenantCompanyId: string, userId: string) {
    const company = await this.prisma.company.findUnique({
      where: { id: tenantCompanyId },
      select: { role: true, cortanaPlan: { select: { id: true } } },
    });
    if (!company || company.role !== 'CLIENT') {
      throw new NotFoundException('Фирмата не е намерена');
    }
    if (company.cortanaPlan) {
      throw new ConflictException('Тази фирма вече има план');
    }
    const plan = await this.ensureForCompany(tenantCompanyId, {
      userId,
      custom: true,
    });
    if (!plan) throw new BadRequestException('Планът не може да бъде създаден');
    return this.findOne(plan.id);
  }

  async update(id: string, userId: string, dto: UpdatePlanDto) {
    const plan = await this.prisma.cortanaPlan.findUnique({ where: { id } });
    if (!plan) throw new NotFoundException('Планът не е намерен');

    const custom = dto.custom ?? plan.custom;
    const notes: { type: string; message: string }[] = [];

    await this.prisma.$transaction(async (tx) => {
      const data: Prisma.CortanaPlanUpdateInput = {};
      if (dto.channel && dto.channel !== plan.channel) {
        data.channel = dto.channel;
        notes.push({
          type: 'EDITED',
          message:
            dto.channel === 'BANK'
              ? 'Начин на плащане: по банка.'
              : 'Начин на плащане: с карта.',
        });
      }
      if (dto.notes !== undefined) data.notes = dto.notes.trim() || null;
      if (dto.custom !== undefined && dto.custom !== plan.custom) {
        data.custom = dto.custom;
        notes.push({
          type: 'EDITED',
          message: dto.custom
            ? 'Планът е с ръчно зададени редове.'
            : 'Планът се смята по ценоразписа.',
        });
      }
      if (dto.status && dto.status !== plan.status) {
        data.status = dto.status;
        data.cancelledAt = dto.status === 'CANCELLED' ? new Date() : null;
        notes.push({
          type: 'STATUS',
          message:
            dto.status === 'CANCELLED'
              ? 'Планът е спрян.'
              : dto.status === 'PAST_DUE'
                ? 'Плащането е просрочено.'
                : 'Планът чака плащане.',
        });
      }
      if (custom) {
        // Hand-written plan: billing, discount and lines come as typed
        if (dto.billing && dto.billing !== plan.billing) {
          data.billing = dto.billing;
          notes.push({
            type: 'BILLING',
            message: `Плащане: ${BILLING_NAMES[plan.billing]} → ${BILLING_NAMES[dto.billing]}.`,
          });
        }
        if (dto.users !== undefined) data.users = dto.users;
        if (dto.yearlyDiscountPercent !== undefined) {
          data.yearlyDiscountPercent = dto.yearlyDiscountPercent;
        }
      }
      if (Object.keys(data).length > 0) {
        await tx.cortanaPlan.update({ where: { id }, data });
      }
      if (custom && dto.lines) {
        const lines: PlanLineDraft[] = dto.lines.map((line, index) => ({
          kind: 'CUSTOM',
          key: null,
          name: line.name.trim(),
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          sortOrder: index,
        }));
        await this.writeLines(tx, id, lines);
        notes.push({
          type: 'EDITED',
          message: `Редовете са променени: ${monthlyTotalOf(lines).toFixed(2)} € на месец без ДДС.`,
        });
      }
      for (const note of notes) {
        await this.event(tx, id, note.type, note.message, userId);
      }
    });

    if (!custom) {
      // Price-list plan: the choice is recalculated the same way as for the
      // client, so both paths give the same lines
      await this.applyChoice(
        id,
        userId,
        {
          users: dto.users,
          billing: dto.billing,
          aiEnabled: dto.aiEnabled,
          addonKeys: dto.addonKeys,
        },
        false,
      );
    }
    return this.findOne(id);
  }

  /** The service product of the main tenant a plan line is sold as. */
  private async productForLine(
    mainTenantId: string,
    line: { kind: string; key: string | null; name: string; unitPrice: number },
    vatRate: number,
  ): Promise<string> {
    const sku = skuForLine(line);
    const existing = await this.prisma.product.findUnique({
      where: { companyId_sku: { companyId: mainTenantId, sku } },
      select: { id: true },
    });
    if (existing) return existing.id;
    const product = await this.prisma.product.create({
      data: {
        sku,
        name: PRODUCT_NAMES[sku] ?? line.name,
        type: 'SERVICE',
        salePrice: line.unitPrice,
        vatRate,
        trackInventory: false,
        companyId: mainTenantId,
      },
      select: { id: true },
    });
    return product.id;
  }

  /**
   * A payment for the next period arrived: an ordinary sale is created in the
   * main tenant for the plan's customer and marked paid, the lead becomes a
   * client, the trial ends and the plan moves one period ahead. The invoice
   * is issued from the sale like any other.
   */
  async markPaid(
    mainTenantId: string,
    id: string,
    userId: string,
    dto: MarkPaidDto,
  ) {
    await this.recordPayment(mainTenantId, id, {
      userId,
      paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date(),
      method: dto.method,
      reference: dto.reference?.trim() || undefined,
    });
    return this.findOne(id);
  }

  /** The main tenant, for payments that arrive without a signed-in person. */
  async mainTenantId(): Promise<string | null> {
    return (await this.mainTenant())?.id ?? null;
  }

  /** Has a sale already been made for this Stripe invoice? */
  async hasStripeInvoice(stripeInvoiceId: string): Promise<boolean> {
    const sale = await this.prisma.cortanaPlanSale.findUnique({
      where: { stripeInvoiceId },
      select: { id: true },
    });
    return !!sale;
  }

  private async planForPayment(mainTenantId: string, id: string) {
    const plan = await this.prisma.cortanaPlan.findUnique({
      where: { id },
      include: {
        lines: { orderBy: { sortOrder: 'asc' } },
        customer: true,
        tenantCompany: { select: { id: true, name: true } },
      },
    });
    if (!plan) throw new NotFoundException('Планът не е намерен');
    if (!plan.customer || plan.customer.companyId !== mainTenantId) {
      throw new BadRequestException(
        'Планът няма клиент в CRM. Свържете го с клиент и опитайте пак.',
      );
    }
    // Same rule as an ordinary sale: VAT only when the seller is registered
    const mainTenant = await this.prisma.company.findUnique({
      where: { id: mainTenantId },
      select: { vatNumber: true },
    });
    const customerName =
      plan.customer.companyName ||
      `${plan.customer.firstName ?? ''} ${plan.customer.lastName ?? ''}`.trim() ||
      plan.tenantCompany.name;
    return {
      plan,
      customer: plan.customer,
      customerName,
      vatRate: mainTenant?.vatNumber ? 20 : 0,
    };
  }

  /** Records the payment on the sale; a failure leaves the sale as it is. */
  private async payOrder(
    mainTenantId: string,
    planId: string,
    order: { id: string; total: Prisma.Decimal | number },
    options: {
      userId: string | null;
      paidAt: Date;
      method: 'BANK_TRANSFER' | 'CARD';
      reference?: string;
    },
  ) {
    try {
      await this.paymentsService.create(mainTenantId, options.userId, {
        orderId: order.id,
        amount: Number(order.total),
        paidAt: options.paidAt.toISOString(),
        method: options.method,
        reference: options.reference,
      } as Parameters<PaymentsService['create']>[2]);
    } catch (error) {
      // The sale and the plan are already right; the payment can be added
      // on the sale by hand
      this.logger.error(
        `Plan ${planId}: payment for order ${order.id} was not recorded: ${(error as Error).message}`,
      );
    }
  }

  /**
   * One paid period of a plan, whoever reports it: a person in the main
   * tenant ("Отбележи като платено") or Stripe (userId null, with the Stripe
   * invoice and the period Stripe charged for). With netPrices the yearly
   * discount is already inside each price, the way Stripe charges it.
   */
  async recordPayment(
    mainTenantId: string,
    id: string,
    options: {
      userId: string | null;
      paidAt: Date;
      method: 'BANK_TRANSFER' | 'CARD';
      reference?: string;
      stripeInvoiceId?: string;
      period?: { start: Date; end: Date };
      netPrices?: boolean;
    },
  ) {
    const { plan, customer, customerName, vatRate } = await this.planForPayment(
      mainTenantId,
      id,
    );
    if (plan.status === 'CANCELLED') {
      throw new BadRequestException('Планът е спрян');
    }
    if (plan.lines.length === 0 || Number(plan.monthlyTotal) <= 0) {
      throw new BadRequestException('Планът няма редове с цена');
    }

    const { paidAt } = options;
    const amounts = periodAmounts(
      Number(plan.monthlyTotal),
      plan.billing,
      Number(plan.yearlyDiscountPercent),
    );
    // The next period starts where the paid one ends; the first one (or one
    // after a gap) starts on the day of the payment
    const periodStart =
      options.period?.start ??
      (plan.currentPeriodEnd && plan.currentPeriodEnd > paidAt
        ? plan.currentPeriodEnd
        : paidAt);
    const periodEnd =
      options.period?.end ?? addMonths(periodStart, amounts.months);
    const lastDay = new Date(periodEnd);
    lastDay.setDate(lastDay.getDate() - 1);
    const periodText = `${formatDate(periodStart)}–${formatDate(lastDay)}`;
    const priceFactor = options.netPrices
      ? amounts.months * (1 - amounts.discountPercent / 100)
      : amounts.months;

    const items: {
      productId: string;
      description: string;
      quantity: number;
      unitPrice: number;
      vatRate: number;
    }[] = [];
    for (const line of plan.lines) {
      const unitPrice = Number(line.unitPrice);
      items.push({
        productId: await this.productForLine(
          mainTenantId,
          {
            kind: line.kind,
            key: line.key,
            name: line.name,
            unitPrice,
          },
          vatRate,
        ),
        description: `${line.name}, ${periodText}`.slice(0, 500),
        quantity: Number(line.quantity),
        unitPrice: round2(unitPrice * priceFactor),
        vatRate,
      });
    }

    const order = await this.ordersService.create(
      mainTenantId,
      options.userId,
      {
        customerId: customer.id,
        customerName,
        customerEmail: customer.email ?? undefined,
        customerPhone: customer.phone ?? undefined,
        orderDate: paidAt.toISOString(),
        paymentMethod: options.method,
        discountPercent:
          !options.netPrices && amounts.discountPercent > 0
            ? amounts.discountPercent
            : undefined,
        notes: `Абонамент за CortanaSoft, ${periodText}`,
        items,
        // A subscription has nothing to pick or ship: the sale is final at once
        autoConfirm: true,
      },
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.cortanaPlanSale.create({
        data: {
          planId: plan.id,
          orderId: order.id,
          periodStart,
          periodEnd,
          stripeInvoiceId: options.stripeInvoiceId ?? null,
        },
      });
      await tx.cortanaPlan.update({
        where: { id: plan.id },
        data: {
          status: 'ACTIVE',
          currentPeriodStart: periodStart,
          currentPeriodEnd: periodEnd,
          firstPaidAt: plan.firstPaidAt ?? paidAt,
          cancelledAt: null,
          ...(options.method === 'CARD' && options.stripeInvoiceId
            ? { channel: 'CARD' as const }
            : {}),
        },
      });
      if (customer.stage !== 'CLIENT') {
        await tx.customer.update({
          where: { id: customer.id },
          data: { stage: 'CLIENT' },
        });
      }
      await tx.company.update({
        where: { id: plan.tenantCompanyId },
        data: { isTrial: false },
      });
      await this.event(
        tx,
        plan.id,
        'PAID',
        `Платено${options.stripeInvoiceId ? ' с карта' : ''}. Продажба № ${order.orderNumber}, период ${periodText}.`,
        options.userId,
      );
    });

    await this.payOrder(mainTenantId, plan.id, order, options);
    return { orderId: order.id };
  }

  /**
   * A payment outside the regular period: Stripe charged the client for
   * something added in the middle of a paid period. One sale with one line
   * for the amount; the period of the plan does not move.
   */
  async recordAdjustment(
    mainTenantId: string,
    id: string,
    options: { amount: number; paidAt: Date; stripeInvoiceId: string },
  ) {
    const { plan, customer, customerName, vatRate } = await this.planForPayment(
      mainTenantId,
      id,
    );
    const description = `Доплащане за промяна на плана, ${formatDate(options.paidAt)}`;
    const order = await this.ordersService.create(mainTenantId, null, {
      customerId: customer.id,
      customerName,
      customerEmail: customer.email ?? undefined,
      customerPhone: customer.phone ?? undefined,
      orderDate: options.paidAt.toISOString(),
      paymentMethod: 'CARD',
      notes: 'Абонамент за CortanaSoft, доплащане',
      items: [
        {
          productId: await this.productForLine(
            mainTenantId,
            {
              kind: 'CUSTOM',
              key: null,
              name: description,
              unitPrice: options.amount,
            },
            vatRate,
          ),
          description,
          quantity: 1,
          unitPrice: options.amount,
          vatRate,
        },
      ],
      autoConfirm: true,
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.cortanaPlanSale.create({
        data: {
          planId: plan.id,
          orderId: order.id,
          periodStart: options.paidAt,
          periodEnd: plan.currentPeriodEnd ?? options.paidAt,
          stripeInvoiceId: options.stripeInvoiceId,
        },
      });
      await this.event(
        tx,
        plan.id,
        'PAID',
        `Доплащане с карта: ${options.amount.toFixed(2)} €. Продажба № ${order.orderNumber}.`,
        null,
      );
    });

    await this.payOrder(mainTenantId, plan.id, order, {
      userId: null,
      paidAt: options.paidAt,
      method: 'CARD',
      reference: options.stripeInvoiceId,
    });
    return { orderId: order.id };
  }

  // ---- Stripe ---------------------------------------------------------------

  /** The plan with what Stripe needs to bill it. */
  async forBilling(where: { id: string } | { tenantCompanyId: string }) {
    return this.prisma.cortanaPlan.findUnique({
      where,
      include: {
        lines: { orderBy: { sortOrder: 'asc' } },
        tenantCompany: {
          select: { id: true, name: true, eik: true, email: true },
        },
        customer: { select: { id: true, email: true } },
      },
    });
  }

  findByStripe(ids: {
    subscriptionId?: string | null;
    customerId?: string | null;
  }) {
    const or = [
      ...(ids.subscriptionId
        ? [{ stripeSubscriptionId: ids.subscriptionId }]
        : []),
      ...(ids.customerId ? [{ stripeCustomerId: ids.customerId }] : []),
    ];
    if (or.length === 0) return Promise.resolve(null);
    return this.prisma.cortanaPlan.findFirst({ where: { OR: or } });
  }

  /** A stopped plan that is paid again goes back to waiting for payment. */
  async reactivate(id: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.cortanaPlan.update({
        where: { id },
        data: { status: 'PENDING', cancelledAt: null },
      });
      await this.event(tx, id, 'STATUS', 'Планът е пуснат отново.', null);
    });
  }

  /** Stores Stripe ids on the plan and, with a message, a line of history. */
  async setStripeState(
    id: string,
    data: {
      stripeCustomerId?: string | null;
      stripeSubscriptionId?: string | null;
      status?: 'PAST_DUE' | 'CANCELLED';
      channel?: 'CARD';
    },
    message?: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.cortanaPlan.update({
        where: { id },
        data: {
          ...data,
          ...(data.status === 'CANCELLED' ? { cancelledAt: new Date() } : {}),
        },
      });
      if (message) await this.event(tx, id, 'STATUS', message, null);
    });
  }
}

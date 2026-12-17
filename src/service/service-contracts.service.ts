import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ErrorMessages } from '../common/constants/error-messages';
import { OrdersService } from '../orders/orders.service';
import { ServiceNumberingService } from './service-numbering.service';
import { ServiceAssetsService } from './service-assets.service';
import { ServiceOrdersService } from './service-orders.service';
import {
  ContractAssetDto,
  CreateServiceContractDto,
  OpenVisitDto,
  QueryServiceContractsDto,
  QueryVisitsDto,
  TerminateServiceContractDto,
  UpdateServiceContractDto,
  UpdateVisitDto,
} from './dto';
import {
  ContractCharge,
  EXPIRING_DAYS,
  addDays,
  addMonths,
  contractCharges,
  contractState,
  dayKey,
  fromDayKey,
  monthStart,
  today,
  visitMonths,
  visitState,
} from './service-contracts.schedule';

const CUSTOMER_SELECT = {
  id: true,
  type: true,
  companyName: true,
  firstName: true,
  lastName: true,
  phone: true,
  email: true,
} as const;

const REQUEST_SELECT = {
  id: true,
  orderNumber: true,
  status: true,
  promisedAt: true,
  completedAt: true,
  deliveredAt: true,
  technician: { select: { id: true, firstName: true, lastName: true } },
} as const;

const CONTRACT_INCLUDE = {
  customer: { select: CUSTOMER_SELECT },
  product: { select: { id: true, name: true } },
  createdBy: { select: { id: true, firstName: true, lastName: true } },
  renewedFrom: { select: { id: true, contractNumber: true } },
  renewal: { select: { id: true, contractNumber: true, status: true } },
  assets: {
    include: {
      asset: {
        select: {
          id: true,
          name: true,
          assetNumber: true,
          serialNumber: true,
          brand: true,
          model: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  },
  visits: {
    include: { serviceOrder: { select: REQUEST_SELECT } },
    orderBy: { dueMonth: 'asc' },
  },
  sales: {
    include: {
      order: {
        select: {
          id: true,
          orderNumber: true,
          orderDate: true,
          status: true,
          paymentStatus: true,
          total: true,
        },
      },
    },
    orderBy: { createdAt: 'asc' },
  },
} as const satisfies Prisma.ServiceContractInclude;

type ContractRow = Prisma.ServiceContractGetPayload<{
  include: typeof CONTRACT_INCLUDE;
}>;

/** A visit nobody has finished or skipped yet. */
const OPEN_VISIT: Prisma.ServiceContractVisitWhereInput = {
  status: 'PLANNED',
  OR: [
    { serviceOrderId: null },
    { serviceOrder: { status: { notIn: ['READY', 'DELIVERED'] } } },
  ],
};

const isLiveSale = (order: { status: string }) =>
  order.status !== 'CANCELLED' && order.status !== 'RETURNED';

const customerName = (c: {
  companyName: string | null;
  firstName: string | null;
  lastName: string | null;
}) => c.companyName || `${c.firstName || ''} ${c.lastName || ''}`.trim() || '—';

@Injectable()
export class ServiceContractsService {
  constructor(
    private prisma: PrismaService,
    private numbering: ServiceNumberingService,
    private assets: ServiceAssetsService,
    private requests: ServiceOrdersService,
    private orders: OrdersService,
  ) {}

  // ==================== Reading ====================

  private async load(companyId: string, id: string): Promise<ContractRow> {
    const contract = await this.prisma.serviceContract.findFirst({
      where: { id, companyId },
      include: CONTRACT_INCLUDE,
    });
    if (!contract) throw new NotFoundException('Договорът не е намерен');
    return contract;
  }

  /** The contract as the page shows it: states and payments worked out. */
  private present(contract: ContractRow) {
    const on = today();
    const { sales, ...rest } = contract;
    const visits = contract.visits.map((visit) => ({
      ...visit,
      state: visitState(visit),
      doneOn: this.visitDoneOn(visit),
      overdue:
        contract.status === 'ACTIVE' &&
        ['PLANNED', 'OPENED'].includes(visitState(visit)) &&
        visit.dueMonth < monthStart(on),
    }));
    return {
      ...rest,
      price: Number(contract.price),
      state: contractState(contract, on),
      visits,
      charges:
        contract.status === 'DRAFT'
          ? []
          : this.charges(contract).map((charge) => ({
              ...charge,
              due: charge.dueDate <= on,
              sales: sales
                .filter((sale) => sale.chargeKey === charge.key)
                .map((sale) => ({
                  ...sale.order,
                  total: Number(sale.order.total),
                })),
            })),
    };
  }

  private visitDoneOn(visit: ContractRow['visits'][number]): Date | null {
    if (visitState(visit) !== 'DONE') return null;
    const request = visit.serviceOrder;
    return visit.doneAt ?? request?.completedAt ?? request?.deliveredAt ?? null;
  }

  private charges(contract: ContractRow): ContractCharge[] {
    return contractCharges({
      billing: contract.billing,
      price: Number(contract.price),
      startDate: contract.startDate,
      endDate: contract.endDate,
      terminatedAt: contract.terminatedAt,
      visits: contract.visits.map((visit) => ({
        id: visit.id,
        state: visitState(visit),
        doneOn: this.visitDoneOn(visit),
      })),
    });
  }

  async findOne(companyId: string, id: string) {
    return this.present(await this.load(companyId, id));
  }

  async findAll(companyId: string, query: QueryServiceContractsDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const on = today();
    const soon = addDays(on, EXPIRING_DAYS);
    const renewed = { renewal: { status: { not: 'DRAFT' as const } } };

    const where: Prisma.ServiceContractWhereInput = { companyId };
    if (query.customerId) where.customerId = query.customerId;
    const and: Prisma.ServiceContractWhereInput[] = [];
    switch (query.state) {
      case 'DRAFT':
      case 'TERMINATED':
        and.push({ status: query.state });
        break;
      case 'ACTIVE': // the expiring ones are active too
        and.push({ status: 'ACTIVE', endDate: { gte: on } });
        break;
      case 'EXPIRING':
        and.push({
          status: 'ACTIVE',
          endDate: { gte: on, lte: soon },
          NOT: renewed,
        });
        break;
      case 'EXPIRED':
        and.push({ status: 'ACTIVE', endDate: { lt: on } });
        break;
    }
    const search = query.search?.trim();
    if (search) {
      const has = { contains: search, mode: 'insensitive' as const };
      and.push({
        OR: [
          { contractNumber: has },
          { customer: { companyName: has } },
          { customer: { firstName: has } },
          { customer: { lastName: has } },
          { assets: { some: { asset: { serialNumber: has } } } },
          { assets: { some: { asset: { name: has } } } },
        ],
      });
    }
    where.AND = and;

    const [rows, total] = await Promise.all([
      this.prisma.serviceContract.findMany({
        where,
        include: {
          customer: { select: CUSTOMER_SELECT },
          renewal: { select: { id: true, status: true } },
          visits: {
            where: OPEN_VISIT,
            orderBy: { dueMonth: 'asc' },
            take: 1,
            select: { dueMonth: true },
          },
          _count: { select: { assets: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.serviceContract.count({ where }),
    ]);

    return {
      data: rows.map(({ visits, _count, ...row }) => ({
        ...row,
        price: Number(row.price),
        state: contractState(row, on),
        assetsCount: _count.assets,
        nextVisit:
          row.status === 'ACTIVE' ? (visits[0]?.dueMonth ?? null) : null,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /** How many things wait for somebody: the numbers on the tabs. */
  async summary(companyId: string) {
    const on = today();
    const month = monthStart(on);
    const active = { companyId, status: 'ACTIVE' as const };
    const [overdue, thisMonth, expiring, due] = await Promise.all([
      this.prisma.serviceContractVisit.count({
        where: { ...OPEN_VISIT, contract: active, dueMonth: { lt: month } },
      }),
      this.prisma.serviceContractVisit.count({
        where: { ...OPEN_VISIT, contract: active, dueMonth: month },
      }),
      this.prisma.serviceContract.count({
        where: {
          ...active,
          endDate: { gte: on, lte: addDays(on, EXPIRING_DAYS) },
          NOT: { renewal: { status: { not: 'DRAFT' } } },
        },
      }),
      this.dueCharges(companyId),
    ]);
    return { overdue, thisMonth, expiring, toInvoice: due.length };
  }

  async findVisits(companyId: string, query: QueryVisitsDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const month = monthStart(today());
    const search = query.search?.trim();
    const has = { contains: search, mode: 'insensitive' as const };

    const where: Prisma.ServiceContractVisitWhereInput = {
      ...OPEN_VISIT,
      contract: {
        companyId,
        status: 'ACTIVE',
        ...(search
          ? {
              OR: [
                { contractNumber: has },
                { customer: { companyName: has } },
                { customer: { firstName: has } },
                { customer: { lastName: has } },
              ],
            }
          : {}),
      },
      dueMonth:
        query.scope === 'overdue'
          ? { lt: month }
          : query.scope === 'upcoming'
            ? { gt: month }
            : query.scope === 'month'
              ? month
              : undefined,
    };
    const [rows, total] = await Promise.all([
      this.prisma.serviceContractVisit.findMany({
        where,
        include: {
          serviceOrder: { select: REQUEST_SELECT },
          contract: {
            select: {
              id: true,
              contractNumber: true,
              customer: { select: CUSTOMER_SELECT },
              _count: { select: { assets: true } },
            },
          },
        },
        orderBy: [{ dueMonth: 'asc' }, { createdAt: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.serviceContractVisit.count({ where }),
    ]);
    return {
      data: rows.map((visit) => ({
        ...visit,
        state: visitState(visit),
        overdue: visit.dueMonth < month,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /** Payments whose day has come and that no live sale covers. */
  async dueCharges(companyId: string) {
    const on = today();
    const contracts = await this.prisma.serviceContract.findMany({
      where: {
        companyId,
        status: { not: 'DRAFT' },
        startDate: { lte: on },
        price: { gt: 0 },
      },
      include: CONTRACT_INCLUDE,
    });
    return contracts
      .flatMap((contract) => {
        const covered = new Set(
          contract.sales
            .filter((sale) => isLiveSale(sale.order))
            .map((sale) => sale.chargeKey),
        );
        return this.charges(contract)
          .filter((charge) => charge.dueDate <= on && !covered.has(charge.key))
          .map((charge) => ({
            ...charge,
            contract: {
              id: contract.id,
              contractNumber: contract.contractNumber,
              billing: contract.billing,
              productId: contract.productId,
              customer: contract.customer,
            },
          }));
      })
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
  }

  // ==================== Writing ====================

  private assertTerm(term: {
    startDate: Date;
    endDate: Date;
    firstVisitMonth: Date;
    visitEveryMonths: number;
  }) {
    if (term.endDate <= term.startDate) {
      throw new BadRequestException('Краят трябва да е след началото');
    }
    if (
      term.firstVisitMonth < monthStart(term.startDate) ||
      visitMonths(
        term.startDate,
        term.firstVisitMonth,
        term.endDate,
        term.visitEveryMonths,
      ).length === 0
    ) {
      throw new BadRequestException(
        'Първото посещение трябва да е в срока на договора',
      );
    }
  }

  private async assertProduct(companyId: string, productId?: string | null) {
    if (!productId) return;
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
      select: { type: true },
    });
    if (!product) throw new NotFoundException(ErrorMessages.products.notFound);
    if (product.type !== 'SERVICE') {
      throw new BadRequestException('Изберете услуга, не стока');
    }
  }

  /** Registered items of this customer; sold serial numbers get registered. */
  private async resolveAssets(
    tx: Prisma.TransactionClient,
    companyId: string,
    customerId: string,
    list: ContractAssetDto[],
  ): Promise<string[]> {
    const ids = new Set<string>();
    for (const entry of list) {
      if (entry.assetId) {
        const asset = await tx.serviceAsset.findFirst({
          where: { id: entry.assetId, companyId },
          select: { id: true, customerId: true, name: true },
        });
        if (!asset) throw new NotFoundException('Артикулът не е намерен');
        if (asset.customerId !== customerId) {
          throw new BadRequestException(
            `„${asset.name}“ е на друг клиент. Договорът е с един клиент.`,
          );
        }
        ids.add(asset.id);
      } else if (entry.inventorySerialId) {
        const asset = await this.assets.createFromSale(tx, companyId, {
          inventorySerialId: entry.inventorySerialId,
          customerId,
        });
        // An item already registered may meanwhile be another customer's
        if (asset && asset.customerId !== customerId) {
          throw new BadRequestException(
            `„${asset.name}“ е на друг клиент. Договорът е с един клиент.`,
          );
        }
        if (asset) ids.add(asset.id);
      }
    }
    return [...ids];
  }

  private cleanTasks = (tasks?: string[]) =>
    tasks?.map((task) => task.trim()).filter(Boolean);

  async create(
    companyId: string,
    userId: string,
    dto: CreateServiceContractDto,
  ) {
    const term = {
      startDate: fromDayKey(dto.startDate),
      endDate: fromDayKey(dto.endDate),
      firstVisitMonth: fromDayKey(`${dto.firstVisitMonth}-01`),
    };
    this.assertTerm({ ...term, visitEveryMonths: dto.visitEveryMonths });
    await this.assertProduct(companyId, dto.productId);

    const id = await this.prisma.$transaction(async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { id: dto.customerId, companyId },
        select: { id: true },
      });
      if (!customer) {
        throw new NotFoundException(ErrorMessages.customers.notFound);
      }
      const assetIds = await this.resolveAssets(
        tx,
        companyId,
        customer.id,
        dto.assets ?? [],
      );
      const contract = await tx.serviceContract.create({
        data: {
          companyId,
          contractNumber: await this.numbering.next('contract', companyId, tx),
          customerId: customer.id,
          ...term,
          visitEveryMonths: dto.visitEveryMonths,
          billing: dto.billing,
          price: dto.price,
          productId: dto.productId || null,
          tasks: this.cleanTasks(dto.tasks) ?? [],
          excluded: dto.excluded?.trim() || null,
          notes: dto.notes?.trim() || null,
          createdById: userId,
          assets: { create: assetIds.map((assetId) => ({ assetId })) },
        },
        select: { id: true },
      });
      return contract.id;
    });
    return this.findOne(companyId, id);
  }

  async update(companyId: string, id: string, dto: UpdateServiceContractDto) {
    const contract = await this.load(companyId, id);
    if (contract.status === 'TERMINATED') {
      throw new BadRequestException('Договорът е прекратен');
    }
    const draft = contract.status === 'DRAFT';
    // The visits and payments are already laid out on these
    const term = {
      startDate: dto.startDate ? fromDayKey(dto.startDate) : contract.startDate,
      endDate: dto.endDate ? fromDayKey(dto.endDate) : contract.endDate,
      firstVisitMonth: dto.firstVisitMonth
        ? fromDayKey(`${dto.firstVisitMonth}-01`)
        : contract.firstVisitMonth,
    };
    const visitEveryMonths = dto.visitEveryMonths ?? contract.visitEveryMonths;
    const customerId = dto.customerId ?? contract.customerId;
    const billing = dto.billing ?? contract.billing;
    const locked =
      dayKey(term.startDate) !== dayKey(contract.startDate) ||
      dayKey(term.endDate) !== dayKey(contract.endDate) ||
      dayKey(term.firstVisitMonth) !== dayKey(contract.firstVisitMonth) ||
      visitEveryMonths !== contract.visitEveryMonths ||
      customerId !== contract.customerId ||
      billing !== contract.billing;
    if (!draft && locked) {
      throw new BadRequestException(
        'Клиентът, срокът, честотата и начинът на плащане не се сменят след активиране.',
      );
    }
    if (draft) this.assertTerm({ ...term, visitEveryMonths });
    await this.assertProduct(companyId, dto.productId);

    await this.prisma.$transaction(async (tx) => {
      if (customerId !== contract.customerId) {
        const customer = await tx.customer.findFirst({
          where: { id: customerId, companyId },
          select: { id: true },
        });
        if (!customer) {
          throw new NotFoundException(ErrorMessages.customers.notFound);
        }
        if (!dto.assets) {
          throw new BadRequestException('Изберете артикулите на новия клиент');
        }
      }
      if (dto.assets) {
        const assetIds = await this.resolveAssets(
          tx,
          companyId,
          customerId,
          dto.assets,
        );
        if (!draft && assetIds.length === 0) {
          throw new BadRequestException('Договорът трябва да има артикул');
        }
        await tx.serviceContractAsset.deleteMany({
          where: { contractId: id, assetId: { notIn: assetIds } },
        });
        await tx.serviceContractAsset.createMany({
          data: assetIds.map((assetId) => ({ contractId: id, assetId })),
          skipDuplicates: true,
        });
      }
      await tx.serviceContract.update({
        where: { id },
        data: {
          ...(draft ? { ...term, visitEveryMonths, customerId, billing } : {}),
          price: dto.price,
          productId:
            dto.productId === undefined ? undefined : dto.productId || null,
          tasks: this.cleanTasks(dto.tasks),
          excluded:
            dto.excluded === undefined
              ? undefined
              : dto.excluded?.trim() || null,
          notes:
            dto.notes === undefined ? undefined : dto.notes?.trim() || null,
        },
      });
    });
    return this.findOne(companyId, id);
  }

  /** From here on the visits exist and the payments are counted. */
  async activate(companyId: string, id: string) {
    const contract = await this.load(companyId, id);
    if (contract.status !== 'DRAFT') {
      throw new BadRequestException('Договорът вече е активиран');
    }
    if (contract.assets.length === 0) {
      throw new BadRequestException('Добавете поне един артикул');
    }
    const months = visitMonths(
      contract.startDate,
      contract.firstVisitMonth,
      contract.endDate,
      contract.visitEveryMonths,
    );
    await this.prisma.$transaction(async (tx) => {
      // Only one of two simultaneous clicks gets past this line
      const { count } = await tx.serviceContract.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'ACTIVE', activatedAt: new Date() },
      });
      if (count === 0) {
        throw new BadRequestException('Договорът вече е активиран');
      }
      await tx.serviceContractVisit.createMany({
        data: months.map((dueMonth) => ({ contractId: id, dueMonth })),
      });
    });
    return this.findOne(companyId, id);
  }

  async terminate(
    companyId: string,
    id: string,
    dto: TerminateServiceContractDto,
  ) {
    const contract = await this.load(companyId, id);
    if (contract.status !== 'ACTIVE') {
      throw new BadRequestException('Само активен договор може да се прекрати');
    }
    await this.prisma.serviceContract.update({
      where: { id },
      data: {
        status: 'TERMINATED',
        terminatedAt: fromDayKey(dto.date),
        terminationReason: dto.reason?.trim() || null,
      },
    });
    return this.findOne(companyId, id);
  }

  /**
   * A draft for the next term, right after this one and just as long, with
   * the same items and terms. The price is reviewed before activating it.
   */
  async renew(companyId: string, id: string, userId: string) {
    const contract = await this.load(companyId, id);
    if (contract.status === 'DRAFT') {
      throw new BadRequestException('Договорът още не е активиран');
    }
    if (contract.renewal) {
      throw new BadRequestException(
        `Договорът вече е подновен с ${contract.renewal.contractNumber}`,
      );
    }
    const startDate = addDays(contract.endDate, 1);
    const endDate = this.sameLength(contract.startDate, contract.endDate);
    // The visits keep their rhythm across the two terms
    let firstVisitMonth = contract.firstVisitMonth;
    while (firstVisitMonth < monthStart(startDate)) {
      firstVisitMonth = addMonths(firstVisitMonth, contract.visitEveryMonths);
    }
    const { visitEveryMonths } = contract;
    if (
      !visitMonths(startDate, firstVisitMonth, endDate, visitEveryMonths).length
    ) {
      firstVisitMonth = monthStart(startDate);
    }

    const renewal = await this.prisma.$transaction(async (tx) =>
      tx.serviceContract.create({
        data: {
          companyId,
          contractNumber: await this.numbering.next('contract', companyId, tx),
          customerId: contract.customerId,
          startDate,
          endDate,
          firstVisitMonth,
          visitEveryMonths: contract.visitEveryMonths,
          billing: contract.billing,
          price: contract.price,
          productId: contract.productId,
          tasks: contract.tasks,
          excluded: contract.excluded,
          notes: contract.notes,
          createdById: userId,
          renewedFromId: contract.id,
          assets: {
            create: contract.assets.map(({ assetId }) => ({ assetId })),
          },
        },
        select: { id: true },
      }),
    );
    return this.findOne(companyId, renewal.id);
  }

  /** End of a term that starts after `end` and is as long as start–end. */
  private sameLength(start: Date, end: Date): Date {
    const next = addDays(end, 1);
    const months =
      (next.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      next.getUTCMonth() -
      start.getUTCMonth();
    if (months > 0 && dayKey(addMonths(start, months)) === dayKey(next)) {
      return addDays(addMonths(next, months), -1);
    }
    const days = (next.getTime() - start.getTime()) / 86_400_000;
    return addDays(end, days);
  }

  async remove(companyId: string, id: string) {
    const contract = await this.load(companyId, id);
    if (contract.status !== 'DRAFT') {
      throw new BadRequestException(
        'Само чернова може да се изтрие. Активният договор се прекратява.',
      );
    }
    await this.prisma.serviceContract.delete({ where: { id } });
    return { success: true };
  }

  // ==================== Visits ====================

  private async loadVisit(companyId: string, visitId: string) {
    const visit = await this.prisma.serviceContractVisit.findFirst({
      where: { id: visitId, contract: { companyId } },
      include: {
        serviceOrder: { select: { id: true, status: true, orderNumber: true } },
        contract: { include: { assets: true } },
      },
    });
    if (!visit) throw new NotFoundException('Посещението не е намерено');
    if (visit.contract.status !== 'ACTIVE') {
      throw new BadRequestException('Договорът не е активен');
    }
    return visit;
  }

  async addVisit(companyId: string, id: string, month: string) {
    const contract = await this.load(companyId, id);
    if (contract.status !== 'ACTIVE') {
      throw new BadRequestException('Договорът не е активен');
    }
    await this.prisma.serviceContractVisit.create({
      data: { contractId: id, dueMonth: fromDayKey(`${month}-01`) },
    });
    return this.findOne(companyId, id);
  }

  /** Moves one visit, skips it or marks it done by hand; the rest stay put. */
  async updateVisit(companyId: string, visitId: string, dto: UpdateVisitDto) {
    const visit = await this.loadVisit(companyId, visitId);
    if (
      visit.serviceOrder &&
      visit.serviceOrder.status !== 'CANCELED' &&
      dto.status &&
      dto.status !== 'PLANNED'
    ) {
      throw new BadRequestException(
        `Посещението има заявка ${visit.serviceOrder.orderNumber}. Приключете или откажете нея.`,
      );
    }
    await this.prisma.serviceContractVisit.update({
      where: { id: visitId },
      data: {
        dueMonth: dto.month ? fromDayKey(`${dto.month}-01`) : undefined,
        ...(dto.status
          ? {
              status: dto.status,
              doneAt:
                dto.status === 'DONE'
                  ? dto.doneAt
                    ? fromDayKey(dto.doneAt)
                    : today()
                  : null,
              skipReason:
                dto.status === 'SKIPPED'
                  ? dto.skipReason?.trim() || null
                  : null,
            }
          : {}),
      },
    });
    return this.findOne(companyId, visit.contractId);
  }

  /** Opens the ordinary service request the visit is carried out with. */
  async openVisit(
    companyId: string,
    visitId: string,
    userId: string,
    dto: OpenVisitDto,
  ) {
    const { contract } = await this.loadVisit(companyId, visitId);
    const { assets } = contract;
    if (assets.length === 0) {
      throw new BadRequestException('Договорът няма артикули');
    }

    const requestId = await this.prisma.$transaction(async (tx) => {
      // Holds the visit, so a double click cannot open two requests
      await tx.$queryRaw`SELECT id FROM service_contract_visits WHERE id = ${visitId} FOR UPDATE`;
      const visit = await tx.serviceContractVisit.findUniqueOrThrow({
        where: { id: visitId },
        include: { serviceOrder: true },
      });
      const state = visitState(visit);
      if (state !== 'PLANNED') {
        throw new BadRequestException(
          state === 'OPENED'
            ? `Посещението вече има заявка ${visit.serviceOrder?.orderNumber}`
            : 'Посещението вече е приключено',
        );
      }
      const month = visit.dueMonth.toLocaleDateString('bg-BG', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
      });
      const request = await this.requests.createInTx(tx, companyId, userId, {
        customerId: contract.customerId,
        // The request points at the item when there is only one
        assetId: assets.length === 1 ? assets[0].assetId : undefined,
        technicianId: dto.technicianId || undefined,
        promisedAt: dto.date,
        customerComplaint: `Профилактика по договор ${contract.contractNumber}, ${month}`,
        internalNotes: dto.notes?.trim() || undefined,
      });
      await tx.serviceContractVisitAsset.deleteMany({ where: { visitId } });
      await tx.serviceContractVisit.update({
        where: { id: visitId },
        data: {
          serviceOrderId: request.id,
          assets: { create: assets.map(({ assetId }) => ({ assetId })) },
        },
      });
      return request.id;
    });
    return { serviceOrderId: requestId };
  }

  // ==================== Payments ====================

  /** An ordinary draft sale for one payment of the contract. */
  async createSale(
    companyId: string,
    id: string,
    userId: string,
    chargeKey: string,
  ) {
    const contract = await this.load(companyId, id);
    const charge = this.charges(contract).find((c) => c.key === chargeKey);
    if (contract.status === 'DRAFT' || !charge) {
      throw new BadRequestException('Няма такова плащане по договора');
    }
    const live = contract.sales.find(
      (sale) => sale.chargeKey === chargeKey && isLiveSale(sale.order),
    );
    if (live) {
      throw new BadRequestException(
        `За това плащане вече има продажба ${live.order.orderNumber}`,
      );
    }
    if (!contract.productId) {
      throw new BadRequestException(
        'Изберете в договора услугата, с която се фактурира.',
      );
    }

    const { customer } = contract;
    const bg = (date: Date) =>
      date.toLocaleDateString('bg-BG', { timeZone: 'UTC' });
    const period =
      charge.periodStart && charge.periodEnd
        ? `, период ${bg(charge.periodStart)} – ${bg(charge.periodEnd)}`
        : `, посещение от ${bg(charge.dueDate)}`;
    const sale = await this.orders.create(companyId, userId, {
      customerId: customer.id,
      customerName: customerName(customer),
      customerEmail: customer.email || undefined,
      customerPhone: customer.phone || undefined,
      notes: `Договор за поддръжка ${contract.contractNumber}${period}`,
      items: [
        {
          productId: contract.productId,
          quantity: 1,
          unitPrice: charge.amount,
        },
      ],
    });
    await this.prisma.serviceContractSale.create({
      data: { contractId: id, chargeKey, orderId: sale.id },
    });
    return this.findOne(companyId, id);
  }
}

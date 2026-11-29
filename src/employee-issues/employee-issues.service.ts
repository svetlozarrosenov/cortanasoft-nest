import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AcceptanceProtocolsService } from '../acceptance-protocols/acceptance-protocols.service';
import { CreateAcceptanceProtocolDto } from '../acceptance-protocols/dto';
import { ErrorMessages } from '../common/constants/error-messages';
import { assertCompanyMember, assertOwned } from '../common/utils/assert-owned';
import {
  HrScope,
  assertInScope,
  inScope,
  scopeWhere,
} from '../common/hr-scope/hr-scope.service';
import {
  CreateEmployeeIssueDto,
  EmployeeIssueItemDto,
  QueryEmployeeIssueItemsDto,
  ReturnEmployeeIssueDto,
} from './dto';

const USER_SELECT = { id: true, firstName: true, lastName: true } as const;

// The live hand-over protocol of a document, if one has been issued
const PROTOCOL_SELECT = {
  where: { status: { not: 'CANCELLED' } },
  orderBy: { createdAt: 'desc' },
  take: 1,
  select: { id: true, documentNumber: true, documentDate: true },
} satisfies Prisma.EmployeeIssue$acceptanceProtocolsArgs;

const ITEM_INCLUDE = {
  product: {
    select: { id: true, name: true, sku: true, type: true, unit: true },
  },
  inventorySerial: { select: { id: true, serialNumber: true } },
  returns: {
    orderBy: { returnedAt: 'asc' },
    select: {
      id: true,
      quantity: true,
      returnedAt: true,
      outcome: true,
      condition: true,
      createdAt: true,
      receivedBy: { select: USER_SELECT },
      createdBy: { select: USER_SELECT },
    },
  },
} satisfies Prisma.EmployeeIssueItemInclude;

const ISSUE_INCLUDE = {
  user: { select: USER_SELECT },
  location: { select: { id: true, name: true } },
  createdBy: { select: USER_SELECT },
  issuedBy: { select: USER_SELECT },
  acceptanceProtocols: PROTOCOL_SELECT,
  items: { orderBy: { id: 'asc' }, include: ITEM_INCLUDE },
} satisfies Prisma.EmployeeIssueInclude;

// A line with the document it belongs to — one row of the register
const ROW_INCLUDE = {
  ...ITEM_INCLUDE,
  employeeIssue: {
    select: {
      id: true,
      issueNumber: true,
      issueDate: true,
      status: true,
      user: { select: USER_SELECT },
      issuedBy: { select: USER_SELECT },
      location: { select: { id: true, name: true } },
      acceptanceProtocols: PROTOCOL_SELECT,
    },
  },
} satisfies Prisma.EmployeeIssueItemInclude;

type IssueWithItems = Prisma.EmployeeIssueGetPayload<{
  include: typeof ISSUE_INCLUDE;
}>;

const round3 = (n: number) => Math.round(n * 1000) / 1000;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Calendar day (YYYY-MM-DD) → the instant it starts in UTC; today when empty. */
const day = (value?: string) =>
  value ? new Date(value.slice(0, 10) + 'T00:00:00.000Z') : new Date();

/** How much of a line the employee still holds. */
export const heldQty = (item: { quantity: unknown; returnedQty: unknown }) =>
  round3(Number(item.quantity) - Number(item.returnedQty));

/**
 * Stock assigned to employees (tools, laptops…). Handing over takes it out of
 * the warehouse (chosen batch or FEFO/FIFO; a serial number becomes ASSIGNED).
 * Every return is its own record — who took it back, when, and whether it
 * went back on the shelf, was scrapped or is lost.
 */
@Injectable()
export class EmployeeIssuesService {
  constructor(
    private prisma: PrismaService,
    private protocols: AcceptanceProtocolsService,
  ) {}

  private async generateNumber(
    tx: Prisma.TransactionClient,
    companyId: string,
  ): Promise<string> {
    const prefix = `EI-${new Date().getFullYear()}-`;
    const last = await tx.employeeIssue.findFirst({
      where: { companyId, issueNumber: { startsWith: prefix } },
      orderBy: { issueNumber: 'desc' },
      select: { issueNumber: true },
    });
    const next = last
      ? parseInt(last.issueNumber.split('-').pop() || '0', 10) + 1
      : 1;
    return `${prefix}${String(next).padStart(5, '0')}`;
  }

  // Lines must be real stock products of this company
  private async validateItems(companyId: string, items: EmployeeIssueItemDto[]) {
    const productIds = [...new Set(items.map((i) => i.productId))];
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds }, companyId },
      select: { id: true, name: true, type: true },
    });
    if (products.length !== productIds.length) {
      throw new NotFoundException(ErrorMessages.inventory.productNotFound);
    }
    const byId = new Map(products.map((p) => [p.id, p]));
    const seenSerials = new Set<string>();
    for (const item of items) {
      const product = byId.get(item.productId)!;
      if (product.type === 'SERVICE') {
        throw new BadRequestException(
          `„${product.name}" е услуга и не се зачислява`,
        );
      }
      if (product.type === 'SERIAL') {
        if (item.quantity !== 1 || !item.inventorySerialId) {
          throw new BadRequestException(
            `Сериен продукт „${product.name}" се зачислява по един номер на ред`,
          );
        }
        if (seenSerials.has(item.inventorySerialId)) {
          throw new BadRequestException(
            'Един и същ сериен номер е добавен два пъти',
          );
        }
        seenSerials.add(item.inventorySerialId);
      } else if (item.inventorySerialId) {
        throw new BadRequestException(`„${product.name}" не е сериен продукт`);
      }
      await assertOwned(
        this.prisma,
        'inventoryBatch',
        item.inventoryBatchId,
        companyId,
        { productId: item.productId },
      );
    }
  }

  async create(
    companyId: string,
    actorId: string,
    dto: CreateEmployeeIssueDto,
    scope: HrScope,
  ) {
    // The recipient: a current member of the company the caller may manage
    assertInScope(scope, dto.userId, 'Employee');
    await assertCompanyMember(this.prisma, dto.userId, companyId);
    await assertCompanyMember(this.prisma, dto.issuedById, companyId);
    await assertOwned(this.prisma, 'location', dto.locationId, companyId);
    await this.validateItems(companyId, dto.items);

    const issueDate = day(dto.issueDate);
    if (issueDate.getTime() > Date.now()) {
      throw new BadRequestException('Датата на предаване не може да е в бъдещето');
    }

    return this.prisma.$transaction(
      async (tx) => {
        const created = await tx.employeeIssue.create({
          data: {
            issueNumber: await this.generateNumber(tx, companyId),
            issueDate,
            notes: dto.notes?.trim() || null,
            companyId,
            userId: dto.userId,
            locationId: dto.locationId,
            createdById: actorId,
            issuedById: dto.issuedById || actorId,
            items: {
              create: dto.items.map((item) => ({
                productId: item.productId,
                quantity: item.quantity,
                inventoryBatchId: item.inventoryBatchId || null,
                inventorySerialId: item.inventorySerialId || null,
                condition: item.condition?.trim() || null,
              })),
            },
          },
          include: ISSUE_INCLUDE,
        });
        await this.takeFromStock(tx, companyId, created);
        return tx.employeeIssue.findUniqueOrThrow({
          where: { id: created.id },
          include: ISSUE_INCLUDE,
        });
      },
      { timeout: 20000 },
    );
  }

  // Takes every line out of the warehouse and snapshots its cost
  private async takeFromStock(
    tx: Prisma.TransactionClient,
    companyId: string,
    issue: IssueWithItems,
  ) {
    for (const item of issue.items) {
      const name = item.product.name;
      const quantity = Number(item.quantity);

      if (item.product.type === 'SERIAL') {
        const serial = await tx.inventorySerial.findFirst({
          where: {
            id: item.inventorySerialId!,
            companyId,
            productId: item.productId,
          },
        });
        if (!serial) {
          throw new BadRequestException(ErrorMessages.inventory.serialNotFound);
        }
        const notInStock = `${ErrorMessages.inventory.serialNotInStock}: „${name}" - SN: ${serial.serialNumber}`;
        if (
          serial.status !== 'IN_STOCK' ||
          serial.locationId !== issue.locationId
        ) {
          throw new BadRequestException(notInStock);
        }
        // The status condition guards against two requests taking the same unit
        const moved = await tx.inventorySerial.updateMany({
          where: { id: serial.id, status: 'IN_STOCK' },
          // From now on it is company equipment: never offered for sale again
          data: { status: 'ASSIGNED', internalUse: true },
        });
        if (moved.count !== 1) throw new BadRequestException(notInStock);
        await tx.employeeIssueItem.update({
          where: { id: item.id },
          data: { unitCost: serial.unitCost },
        });
        continue;
      }

      // The stock rows to take from: the chosen batch or FEFO/FIFO
      const batches = await tx.inventoryBatch.findMany({
        where: {
          companyId,
          productId: item.productId,
          locationId: issue.locationId,
          quantity: { gt: 0 },
          ...(item.inventoryBatchId && { id: item.inventoryBatchId }),
        },
        orderBy: [
          { expiryDate: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
      });
      const available = round3(
        batches.reduce((sum, b) => sum + Number(b.quantity), 0),
      );
      if (available < quantity) {
        throw new BadRequestException(
          `${ErrorMessages.inventory.insufficientStock}: „${name}" - ` +
            `налични: ${available}, заявени: ${quantity}`,
        );
      }

      let remaining = quantity;
      let costSum = 0;
      for (const batch of batches) {
        if (remaining <= 0) break;
        const take = round3(Math.min(Number(batch.quantity), remaining));
        // gte in the condition: never below zero if another request got there first
        const res = await tx.inventoryBatch.updateMany({
          where: { id: batch.id, quantity: { gte: take } },
          data: { quantity: { decrement: take } },
        });
        if (res.count !== 1) {
          throw new BadRequestException(
            `${ErrorMessages.inventory.insufficientStock}: „${name}"`,
          );
        }
        await tx.employeeIssueAllocation.create({
          data: {
            employeeIssueItemId: item.id,
            inventoryBatchId: batch.id,
            batchNumber: batch.batchNumber,
            quantity: take,
            unitCost: batch.unitCost,
          },
        });
        costSum += take * Number(batch.unitCost);
        remaining = round3(remaining - take);
      }
      await tx.employeeIssueItem.update({
        where: { id: item.id },
        data: { unitCost: round4(costSum / quantity) },
      });
    }
  }

  /**
   * Puts a quantity of a line back on the shelf.
   *
   * `undo` (a cancelled document): everything goes back exactly where it came
   * from, as if it had never been assigned.
   * Otherwise (a real return): the item has been in use, so it comes back as
   * company equipment — it can be assigned again but is not for sale.
   */
  private async backToStock(
    tx: Prisma.TransactionClient,
    companyId: string,
    issue: { id: string; issueNumber: string; locationId: string },
    item: IssueWithItems['items'][number],
    qty: number,
    undo: boolean,
  ) {
    if (item.product.type === 'SERIAL') {
      if (!item.inventorySerialId) return;
      // Undo clears the mark only if no other document ever assigned this unit
      const assignedBefore = undo
        ? await tx.employeeIssueItem.count({
            where: {
              inventorySerialId: item.inventorySerialId,
              employeeIssueId: { not: issue.id },
              employeeIssue: { status: 'ISSUED' },
            },
          })
        : 1;
      await tx.inventorySerial.updateMany({
        where: { id: item.inventorySerialId, companyId, status: 'ASSIGNED' },
        data: { status: 'IN_STOCK', internalUse: assignedBefore > 0 },
      });
      return;
    }

    // Along the allocations, last taken first
    const allocations = await tx.employeeIssueAllocation.findMany({
      where: { employeeIssueItemId: item.id },
      orderBy: { id: 'desc' },
      include: { inventoryBatch: { select: { id: true, internalUse: true } } },
    });
    let remaining = qty;
    for (const alloc of allocations) {
      if (remaining <= 0) break;
      const left = round3(Number(alloc.quantity) - Number(alloc.returnedQty));
      if (left <= 0) continue;
      const back = round3(Math.min(left, remaining));

      // The original stock row takes it back on undo, or when that row is
      // already company equipment; a used item never rejoins sellable stock
      const toOriginal =
        !!alloc.inventoryBatch && (undo || alloc.inventoryBatch.internalUse);
      if (toOriginal) {
        await tx.inventoryBatch.update({
          where: { id: alloc.inventoryBatch!.id },
          data: { quantity: { increment: back } },
        });
      } else {
        // One "equipment" stock row per product and warehouse
        const batchNumber = `EQUIP-${issue.locationId.slice(-6)}`;
        const existing = await tx.inventoryBatch.findFirst({
          where: { companyId, productId: item.productId, batchNumber },
          select: { id: true },
        });
        if (existing) {
          await tx.inventoryBatch.update({
            where: { id: existing.id },
            data: { quantity: { increment: back } },
          });
        } else {
          await tx.inventoryBatch.create({
            data: {
              batchNumber,
              quantity: back,
              initialQty: back,
              unitCost: alloc.unitCost,
              internalUse: !undo,
              companyId,
              productId: item.productId,
              locationId: issue.locationId,
            },
          });
        }
      }
      await tx.employeeIssueAllocation.update({
        where: { id: alloc.id },
        data: { returnedQty: { increment: back } },
      });
      remaining = round3(remaining - back);
    }
  }

  private async findOneRaw(companyId: string, id: string): Promise<IssueWithItems> {
    const issue = await this.prisma.employeeIssue.findFirst({
      where: { id, companyId },
      include: ISSUE_INCLUDE,
    });
    if (!issue) throw new NotFoundException('Зачисляването не е намерено');
    return issue;
  }

  async findOne(companyId: string, id: string, scope: HrScope) {
    const issue = await this.findOneRaw(companyId, id);
    // Someone else's document is reported as missing
    if (!inScope(scope, issue.userId)) {
      throw new NotFoundException('Зачисляването не е намерено');
    }
    return issue;
  }

  /** The register: one row per assigned item. */
  async findItems(
    companyId: string,
    query: QueryEmployeeIssueItemsDto,
    scope: HrScope,
  ) {
    const { search, state = 'all', userId, page = 1, limit = 20 } = query;
    const fields = this.prisma.employeeIssueItem.fields;

    // One status per item. An ended item is "lost" if any of it was lost,
    // else "scrapped" if any was scrapped, else "returned".
    const ended = { returnedQty: { gte: fields.quantity } };
    const byState: Record<string, Prisma.EmployeeIssueItemWhereInput> = {
      all: {},
      held: {
        employeeIssue: { status: 'ISSUED' },
        returnedQty: { lt: fields.quantity },
      },
      returned: {
        employeeIssue: { status: 'ISSUED' },
        ...ended,
        returns: { none: { outcome: { in: ['LOST', 'SCRAPPED'] } } },
      },
      scrapped: {
        employeeIssue: { status: 'ISSUED' },
        ...ended,
        AND: [
          { returns: { some: { outcome: 'SCRAPPED' } } },
          { returns: { none: { outcome: 'LOST' } } },
        ],
      },
      lost: {
        employeeIssue: { status: 'ISSUED' },
        ...ended,
        returns: { some: { outcome: 'LOST' } },
      },
      cancelled: { employeeIssue: { status: 'CANCELLED' } },
    };

    const where: Prisma.EmployeeIssueItemWhereInput = {
      AND: [
        {
          employeeIssue: {
            companyId,
            ...scopeWhere(scope),
            ...(userId && { AND: [{ userId }] }),
          },
        },
        byState[state],
      ],
      ...(search && {
        OR: [
          { product: { name: { contains: search, mode: 'insensitive' } } },
          { product: { sku: { contains: search, mode: 'insensitive' } } },
          {
            inventorySerial: {
              serialNumber: { contains: search, mode: 'insensitive' },
            },
          },
          {
            employeeIssue: {
              OR: [
                // The number people know is the protocol's, not our internal one
                {
                  acceptanceProtocols: {
                    some: {
                      documentNumber: { contains: search, mode: 'insensitive' },
                    },
                  },
                },
                { user: { firstName: { contains: search, mode: 'insensitive' } } },
                { user: { lastName: { contains: search, mode: 'insensitive' } } },
              ],
            },
          },
        ],
      }),
    };

    const [rows, total] = await Promise.all([
      this.prisma.employeeIssueItem.findMany({
        where,
        include: ROW_INCLUDE,
        orderBy: [{ employeeIssue: { issueDate: 'desc' } }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.employeeIssueItem.count({ where }),
    ]);

    return {
      data: rows.map((row) => ({ ...row, held: heldQty(row) })),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** Everything a person holds right now (employee card, check before leaving). */
  async heldBy(companyId: string, userId: string) {
    const fields = this.prisma.employeeIssueItem.fields;
    const rows = await this.prisma.employeeIssueItem.findMany({
      where: {
        employeeIssue: { companyId, userId, status: 'ISSUED' },
        returnedQty: { lt: fields.quantity },
      },
      include: ROW_INCLUDE,
      orderBy: [{ employeeIssue: { issueDate: 'asc' } }, { id: 'asc' }],
    });
    return rows.map((row) => ({ ...row, held: heldQty(row) }));
  }

  /** Records that the employee gave items back, and what became of them. */
  async returnItems(
    companyId: string,
    id: string,
    actorId: string,
    dto: ReturnEmployeeIssueDto,
    scope: HrScope,
  ) {
    const issue = await this.findOne(companyId, id, scope);
    if (issue.status !== 'ISSUED') {
      throw new BadRequestException('Зачисляването е анулирано');
    }
    await assertCompanyMember(this.prisma, dto.receivedById, companyId);

    const returnedAt = day(dto.returnedAt);
    if (returnedAt.getTime() > Date.now()) {
      throw new BadRequestException('Датата на връщане не може да е в бъдещето');
    }
    // Compared by calendar day: the hand-over may carry a time of day
    if (returnedAt.toISOString().slice(0, 10) < issue.issueDate.toISOString().slice(0, 10)) {
      throw new BadRequestException(
        'Датата на връщане не може да е преди датата на предаване',
      );
    }

    return this.prisma.$transaction(
      async (tx) => {
        // Running totals per line: the same line may appear twice in a request
        const taken = new Map<string, number>();
        for (const row of dto.items) {
          const item = issue.items.find((i) => i.id === row.itemId);
          if (!item) {
            throw new BadRequestException('Редът не е от това зачисляване');
          }
          const already = taken.get(item.id) || 0;
          const left = round3(heldQty(item) - already);
          if (row.quantity > left) {
            throw new BadRequestException(
              `„${item.product.name}": може да се върне най-много ${left}`,
            );
          }
          taken.set(item.id, round3(already + row.quantity));

          const outcome = row.outcome || 'TO_STOCK';
          if (outcome === 'TO_STOCK') {
            await this.backToStock(tx, companyId, issue, item, row.quantity, false);
          } else if (item.inventorySerialId) {
            // Scrapped and lost units both leave the stock for good
            await tx.inventorySerial.updateMany({
              where: { id: item.inventorySerialId, companyId, status: 'ASSIGNED' },
              data: { status: 'SCRAPPED' },
            });
          }
          await tx.employeeIssueReturn.create({
            data: {
              employeeIssueItemId: item.id,
              quantity: row.quantity,
              returnedAt,
              outcome,
              condition: row.condition?.trim() || null,
              receivedById: dto.receivedById || actorId,
              createdById: actorId,
            },
          });
          await tx.employeeIssueItem.update({
            where: { id: item.id },
            data: { returnedQty: { increment: row.quantity } },
          });
        }
        return tx.employeeIssue.findUniqueOrThrow({
          where: { id },
          include: ISSUE_INCLUDE,
        });
      },
      { timeout: 20000 },
    );
  }

  /**
   * Undoes a document entered by mistake: whatever is still with the employee
   * goes back on the shelf. Not possible once something has been returned —
   * that history must stay.
   */
  async cancel(companyId: string, id: string, scope: HrScope) {
    const issue = await this.findOne(companyId, id, scope);
    if (issue.status === 'CANCELLED') {
      throw new BadRequestException('Зачисляването вече е анулирано');
    }
    if (issue.items.some((item) => Number(item.returnedQty) > 0)) {
      throw new BadRequestException(
        'По това зачисляване вече има върнати вещи и не може да се анулира. Върнете останалите.',
      );
    }
    return this.prisma.$transaction(
      async (tx) => {
        for (const item of issue.items) {
          await this.backToStock(
            tx,
            companyId,
            issue,
            item,
            Number(item.quantity),
            true,
          );
        }
        // Its protocol no longer describes anything
        await tx.acceptanceProtocol.updateMany({
          where: { employeeIssueId: id, companyId, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED' },
        });
        return tx.employeeIssue.update({
          where: { id },
          data: { status: 'CANCELLED' },
          include: ISSUE_INCLUDE,
        });
      },
      { timeout: 20000 },
    );
  }

  /**
   * Issues the hand-over protocol for a document — the same protocol as in
   * sales and service (shared numbering, list, form and template), linked to
   * the assignment. One live protocol per document.
   */
  async issueProtocol(
    companyId: string,
    id: string,
    actorId: string,
    dto: CreateAcceptanceProtocolDto,
    scope: HrScope,
  ) {
    const issue = await this.findOne(companyId, id, scope);
    if (issue.status !== 'ISSUED') {
      throw new BadRequestException('Зачисляването е анулирано');
    }
    if (issue.acceptanceProtocols[0]) {
      throw new BadRequestException(
        `За това зачисляване вече има протокол ${issue.acceptanceProtocols[0].documentNumber}`,
      );
    }
    // The form's own contents; links to other documents are not taken from it
    const protocol = await this.protocols.create(
      companyId,
      actorId,
      {
        ...dto,
        customerId: undefined,
        orderId: undefined,
        invoiceId: undefined,
        serviceOrderId: undefined,
        serviceKind: undefined,
      },
      { employeeIssueId: issue.id },
    );
    return {
      id: protocol.id,
      documentNumber: protocol.documentNumber,
      documentDate: protocol.documentDate,
    };
  }

  // People of the company for the form: recipients (within the caller's
  // scope, including employees without sign-in) and who hands over / accepts
  async userOptions(companyId: string, scope: HrScope) {
    const members = await this.prisma.userCompany.findMany({
      where: { companyId, leftAt: null, user: { isActive: true } },
      select: { user: { select: USER_SELECT } },
    });
    const everyone = members
      .map((m) => m.user)
      .sort((a, b) =>
        `${a.firstName} ${a.lastName}`.localeCompare(
          `${b.firstName} ${b.lastName}`,
          'bg',
        ),
      );
    return {
      recipients: everyone.filter((u) => inScope(scope, u.id)),
      staff: everyone,
    };
  }
}

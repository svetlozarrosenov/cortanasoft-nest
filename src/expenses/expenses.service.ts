import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateExpenseDto,
  UpdateExpenseDto,
  QueryExpensesDto,
  ExpenseListView,
  MarkExpensePaidDto,
  ExpenseItemDto,
  DuplicatesQueryDto,
} from './dto';
import { Prisma, ExpenseCategory } from '@prisma/client';
import { ErrorMessages } from '../common/constants/error-messages';
import { alignLineVat } from '../common/utils/vat-rounding';
import { isExpenseEditLocked, withEditLock } from './expense-edit-lock';
import {
  ExpensePaidDateError,
  resolveExpensePaidAt,
} from './expense-paid-date';

@Injectable()
export class ExpensesService {
  constructor(private prisma: PrismaService) {}

  // Обектът (siteId) трябва да е на същата компания
  private async assertSiteInCompany(companyId: string, siteId: string) {
    const site = await this.prisma.site.findFirst({
      where: { id: siteId, companyId },
      select: { id: true },
    });
    if (!site) {
      throw new NotFoundException('Обектът не е намерен');
    }
  }

  /**
   * Редовете на разхода от DTO-то: `items` или (стари клиенти) един ред от
   * category/amount/vatAmount. Връща и сборовете за хедъра във валутата на
   * компанията (amount × курс на реда).
   */
  static linesFromDto(dto: {
    items?: ExpenseItemDto[];
    description?: string;
    category?: ExpenseCategory;
    amount?: number;
    vatAmount?: number;
  }) {
    const rows: ExpenseItemDto[] =
      dto.items && dto.items.length > 0
        ? dto.items
        : [
            {
              description: dto.description || '',
              category: dto.category || 'OTHER',
              amount: dto.amount || 0,
              vatAmount: dto.vatAmount || 0,
              vatRate:
                dto.amount && dto.amount > 0
                  ? Math.round(((dto.vatAmount || 0) / dto.amount) * 10000) /
                    100
                  : 0,
            },
          ];
    const round2 = (n: number) => Math.round(n * 100) / 100;
    // Ед. цената пази 4 знака (доставчици с цени 48.6140); сумите са на стотинка
    const round4 = (n: number) => Math.round(n * 10000) / 10000;
    // ДДС по ставка се изравнява към общата основа (стотинките от
    // закръглянето по редове отиват върху най-големия ред, както на
    // фактурата на доставчика); ръчно коригиран ред се пази.
    const items = alignLineVat(
      rows.map((r, i) => {
        const vatRate = r.vatRate ?? 0;
        const quantity = r.quantity ?? 1;
        const unitPrice = r.unitPrice ?? r.amount;
        // Сумата на реда е количество × ед. цена; amount от клиента е резерва
        const amount = round2(
          r.unitPrice != null ? quantity * r.unitPrice : r.amount,
        );
        const vatAmount = r.vatAmount ?? round2((amount * vatRate) / 100);
        return {
          description: r.description,
          category: r.category,
          quantity,
          unitPrice: round4(unitPrice),
          amount,
          vatRate,
          vatAmount: round2(vatAmount),
          currencyId: r.currencyId ?? null,
          exchangeRate: r.exchangeRate ?? 1,
          includeInStockCost: !!r.includeInStockCost,
          stockCostAllocation: r.stockCostAllocation ?? 'VALUE',
          sortOrder: i,
        };
      }),
    );
    const amount = round2(
      items.reduce((s, it) => s + it.amount * it.exchangeRate, 0),
    );
    const vatAmount = round2(
      items.reduce((s, it) => s + it.vatAmount * it.exchangeRate, 0),
    );
    return {
      items,
      amount,
      vatAmount,
      totalAmount: round2(amount + vatAmount),
      category: items[0]?.category ?? 'OTHER',
    };
  }

  // Служителят (advanceUserId) трябва да е в компанията
  private async assertEmployeeInCompany(companyId: string, userId: string) {
    const member = await this.prisma.userCompany.findFirst({
      where: { companyId, userId },
      select: { id: true },
    });
    if (!member) {
      throw new NotFoundException(
        ErrorMessages.employeeAdvances.employeeNotInCompany,
      );
    }
  }

  async create(companyId: string, userId: string, dto: CreateExpenseDto) {
    const lines = ExpensesService.linesFromDto(dto);
    if (
      lines.items.length === 0 ||
      lines.items.some((it) => !it.description.trim())
    ) {
      throw new BadRequestException(
        'Разходът трябва да има поне един ред с описание',
      );
    }

    if (dto.siteId) {
      await this.assertSiteInCompany(companyId, dto.siteId);
    }
    if (dto.advanceUserId) {
      await this.assertEmployeeInCompany(companyId, dto.advanceUserId);
    }
    // Платен от служебен аванс = парите вече са излезли от фирмата → платен
    const fromAdvance = !!dto.advanceUserId;
    const status = dto.status || (fromAdvance ? 'PAID' : 'PENDING');
    const expenseDate = dto.expenseDate
      ? new Date(dto.expenseDate)
      : new Date();

    return this.prisma.expense.create({
      data: {
        description: dto.description?.trim() || lines.items[0].description,
        category: lines.category,
        amount: lines.amount,
        vatAmount: lines.vatAmount,
        totalAmount: lines.totalAmount,
        items: { create: lines.items },
        expenseDate,
        dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
        invoiceNumber: dto.invoiceNumber,
        receiptNumber: dto.receiptNumber,
        attachmentUrl: dto.attachmentUrl,
        status,
        paidAt: status === 'PAID' ? expenseDate : null,
        paymentMethod: dto.paymentMethod ?? (fromAdvance ? 'CASH' : undefined),
        advanceUserId: dto.advanceUserId || undefined,
        notes: dto.notes,
        isRecurring: dto.isRecurring || false,
        recurringInterval: dto.recurringInterval,
        companyId,
        supplierId: dto.supplierId,
        siteId: dto.siteId || undefined,
        createdById: userId,
      },
      include: {
        items: { orderBy: { sortOrder: 'asc' as const } },
        supplier: true,
        site: { select: { id: true, name: true } },
        advanceUser: { select: { id: true, firstName: true, lastName: true } },
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  /**
   * Дублиран разход (Odoo „Duplicated vendor reference"): същият номер на
   * фактура при същия доставчик (или без доставчик), а без номер — същият
   * доставчик + сума + дата. Само предупреждение — записът не се спира.
   */
  async findDuplicates(companyId: string, query: DuplicatesQueryDto) {
    const invoiceNumber = query.invoiceNumber?.trim();
    const where: Prisma.ExpenseWhereInput = {
      companyId,
      status: { not: 'CANCELLED' },
      ...(query.excludeId && { id: { not: query.excludeId } }),
    };
    if (invoiceNumber) {
      where.invoiceNumber = { equals: invoiceNumber, mode: 'insensitive' };
      if (query.supplierId) {
        where.OR = [{ supplierId: query.supplierId }, { supplierId: null }];
      }
    } else if (
      query.supplierId &&
      query.totalAmount != null &&
      query.expenseDate
    ) {
      where.supplierId = query.supplierId;
      where.totalAmount = query.totalAmount;
      where.expenseDate = {
        gte: new Date(`${query.expenseDate}T00:00:00.000Z`),
        lt: new Date(`${query.expenseDate}T23:59:59.999Z`),
      };
    } else {
      return [];
    }
    const rows = await this.prisma.expense.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 5,
      select: {
        id: true,
        description: true,
        invoiceNumber: true,
        totalAmount: true,
        expenseDate: true,
        status: true,
        createdAt: true,
        supplier: { select: { id: true, name: true } },
        createdBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    return rows.map((r) => ({ ...r, totalAmount: Number(r.totalAmount) }));
  }

  /**
   * Табовете над списъка:
   *  active    — всичко без анулираните (работният изглед)
   *  cancelled — само анулираните
   *  all / без view — всичко (старото поведение на API-то)
   */
  private viewWhere(view?: ExpenseListView): Prisma.ExpenseWhereInput | null {
    switch (view) {
      case 'active':
        return { status: { not: 'CANCELLED' } };
      case 'cancelled':
        return { status: 'CANCELLED' };
      default:
        return null;
    }
  }

  private buildListWhere(
    companyId: string,
    query: QueryExpensesDto,
    withView = true,
  ): Prisma.ExpenseWhereInput {
    const where: Prisma.ExpenseWhereInput = {
      companyId,
    };

    if (query.search) {
      where.OR = [
        { description: { contains: query.search, mode: 'insensitive' } },
        { invoiceNumber: { contains: query.search, mode: 'insensitive' } },
        { receiptNumber: { contains: query.search, mode: 'insensitive' } },
        {
          supplier: { name: { contains: query.search, mode: 'insensitive' } },
        },
      ];
    }

    if (query.category) {
      where.category = query.category;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.paymentMethod) {
      where.paymentMethod = query.paymentMethod;
    }

    if (query.supplierId) {
      where.supplierId = query.supplierId;
    }

    if (query.siteId) {
      where.siteId = query.siteId;
    }

    if (query.dateFrom || query.dateTo) {
      where.expenseDate = {};
      if (query.dateFrom) {
        where.expenseDate.gte = new Date(query.dateFrom);
      }
      if (query.dateTo) {
        where.expenseDate.lte = new Date(query.dateTo + 'T23:59:59.999Z');
      }
    }

    if (withView) {
      const viewWhere = this.viewWhere(query.view);
      if (viewWhere) where.AND = [viewWhere];
    }

    return where;
  }

  /** Бройки за табовете при текущите останали филтри (без самия изглед). */
  async countViews(companyId: string, query: QueryExpensesDto) {
    const base = this.buildListWhere(companyId, query, false);
    const count = (view: ExpenseListView) =>
      this.prisma.expense.count({
        where: { AND: [base, this.viewWhere(view) ?? {}] },
      });
    const [active, cancelled, all] = await Promise.all([
      count('active'),
      count('cancelled'),
      count('all'),
    ]);
    return { active, cancelled, all };
  }

  async findAll(companyId: string, query: QueryExpensesDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;
    const skip = (page - 1) * limit;

    const where = this.buildListWhere(companyId, query);

    // По дата на документа, а при еднаква дата — последно въведеното отгоре
    // (без втори ключ Postgres връща разходите от един ден в случаен ред)
    const primary: Prisma.ExpenseOrderByWithRelationInput = query.sortBy
      ? { [query.sortBy]: query.sortOrder || 'desc' }
      : { expenseDate: 'desc' };
    const orderBy: Prisma.ExpenseOrderByWithRelationInput[] = [
      primary,
      { createdAt: 'desc' },
    ];

    const [data, total] = await Promise.all([
      this.prisma.expense.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          items: { orderBy: { sortOrder: 'asc' as const } },
          supplier: true,
          site: { select: { id: true, name: true } },
          advanceUser: {
            select: { id: true, firstName: true, lastName: true },
          },
          createdBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          approvedBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
            },
          },
          goodsReceipt: {
            select: {
              id: true,
              receiptNumber: true,
            },
          },
        },
      }),
      this.prisma.expense.count({ where }),
    ]);

    return {
      data: data.map(withEditLock),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(companyId: string, id: string) {
    const expense = await this.prisma.expense.findFirst({
      where: {
        id,
        companyId,
      },
      include: {
        items: { orderBy: { sortOrder: 'asc' as const } },
        supplier: true,
        site: { select: { id: true, name: true } },
        advanceUser: { select: { id: true, firstName: true, lastName: true } },
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });

    if (!expense) {
      throw new NotFoundException('Разходът не е намерен');
    }

    return withEditLock(expense);
  }

  async update(companyId: string, id: string, dto: UpdateExpenseDto) {
    const current = await this.findOne(companyId, id);

    // Разходът към доставка се редактира в доставката — иначе сумите му и
    // доставната стойност на вече заприходената стока се разминават.
    // Статус/плащане минават през approve/markAsPaid/cancel, не оттук.
    if (current.goodsReceiptId) {
      throw new BadRequestException(
        'Разходът е част от доставка и се редактира от нея',
      );
    }

    if (current.status === 'CANCELLED') {
      throw new BadRequestException('Анулиран разход не се редактира');
    }

    // Платен разход след края на месеца не се редактира; поправката е
    // анулиране и ново въвеждане.
    if (current.editLocked) {
      throw new BadRequestException(
        'Разходът е платен и месецът му е приключил — не може да се редактира',
      );
    }

    const updateData: Prisma.ExpenseUpdateInput = {};

    if (dto.description !== undefined) updateData.description = dto.description;
    if (dto.category !== undefined) updateData.category = dto.category;
    if (dto.status !== undefined) updateData.status = dto.status;
    if (dto.paymentMethod !== undefined)
      updateData.paymentMethod = dto.paymentMethod;
    if (dto.notes !== undefined) updateData.notes = dto.notes;
    if (dto.invoiceNumber !== undefined)
      updateData.invoiceNumber = dto.invoiceNumber;
    if (dto.receiptNumber !== undefined)
      updateData.receiptNumber = dto.receiptNumber;
    if (dto.attachmentUrl !== undefined)
      updateData.attachmentUrl = dto.attachmentUrl || null;
    if (dto.isRecurring !== undefined) updateData.isRecurring = dto.isRecurring;
    if (dto.recurringInterval !== undefined)
      updateData.recurringInterval = dto.recurringInterval;

    if (dto.expenseDate !== undefined) {
      updateData.expenseDate = new Date(dto.expenseDate);
    }
    if (dto.dueDate !== undefined) {
      updateData.dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
    }
    if (dto.paidAt !== undefined) {
      updateData.paidAt = dto.paidAt ? new Date(dto.paidAt) : null;
    }

    if (dto.items !== undefined) {
      // Замяна на всички редове + сборове на хедъра
      const lines = ExpensesService.linesFromDto({
        items: dto.items,
        description: dto.description ?? current.description,
      });
      if (
        lines.items.length === 0 ||
        lines.items.some((it) => !it.description.trim())
      ) {
        throw new BadRequestException(
          'Разходът трябва да има поне един ред с описание',
        );
      }
      updateData.items = { deleteMany: {}, create: lines.items };
      updateData.amount = lines.amount;
      updateData.vatAmount = lines.vatAmount;
      updateData.totalAmount = lines.totalAmount;
      updateData.category = lines.category;
      if (dto.description === undefined) {
        updateData.description = lines.items[0].description;
      }
    } else if (dto.amount !== undefined || dto.vatAmount !== undefined) {
      // Стар клиент без редове: сумите на хедъра + единственият ред
      const amount = dto.amount ?? Number(current.amount);
      const vatAmount = dto.vatAmount ?? Number(current.vatAmount);
      updateData.amount = amount;
      updateData.vatAmount = vatAmount;
      updateData.totalAmount = amount + vatAmount;
      if (current.items.length === 1) {
        updateData.items = {
          update: {
            where: { id: current.items[0].id },
            data: {
              amount,
              vatAmount,
              vatRate:
                amount > 0 ? Math.round((vatAmount / amount) * 10000) / 100 : 0,
              ...(dto.category !== undefined && { category: dto.category }),
              ...(dto.description !== undefined && {
                description: dto.description,
              }),
            },
          },
        };
      }
    }

    if (dto.supplierId !== undefined) {
      if (dto.supplierId) {
        updateData.supplier = { connect: { id: dto.supplierId } };
      } else {
        updateData.supplier = { disconnect: true };
      }
    }

    if (dto.siteId !== undefined) {
      if (dto.siteId) {
        await this.assertSiteInCompany(companyId, dto.siteId);
        updateData.site = { connect: { id: dto.siteId } };
      } else {
        updateData.site = { disconnect: true };
      }
    }

    if (dto.advanceUserId !== undefined) {
      if (dto.advanceUserId) {
        await this.assertEmployeeInCompany(companyId, dto.advanceUserId);
        updateData.advanceUser = { connect: { id: dto.advanceUserId } };
        if (dto.status === undefined && current.status === 'PENDING') {
          updateData.status = 'PAID';
          updateData.paidAt = updateData.expenseDate ?? current.expenseDate;
        }
      } else {
        updateData.advanceUser = { disconnect: true };
      }
    }

    if (dto.approvedById !== undefined) {
      if (dto.approvedById) {
        updateData.approvedBy = { connect: { id: dto.approvedById } };
        updateData.approvedAt = new Date();
      }
    }

    return this.prisma.expense.update({
      where: { id },
      data: updateData,
      include: {
        items: { orderBy: { sortOrder: 'asc' as const } },
        supplier: true,
        site: { select: { id: true, name: true } },
        advanceUser: { select: { id: true, firstName: true, lastName: true } },
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  async approve(companyId: string, id: string, userId: string) {
    const current = await this.findOne(companyId, id);
    // Само чакащ: одобряване на платен би го върнал назад и отключил
    if (current.status !== 'PENDING') {
      throw new BadRequestException('Само чакащ разход може да се одобри');
    }

    return this.prisma.expense.update({
      where: { id },
      data: {
        status: 'APPROVED',
        approvedById: userId,
        approvedAt: new Date(),
      },
      include: {
        items: { orderBy: { sortOrder: 'asc' as const } },
        supplier: true,
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  async markAsPaid(companyId: string, id: string, dto?: MarkExpensePaidDto) {
    const current = await this.findOne(companyId, id);
    // Повторно „платен" би сменило датата на плащане и отключило разхода
    if (current.status !== 'PENDING' && current.status !== 'APPROVED') {
      throw new BadRequestException(
        'Разходът вече е платен или е анулиран',
      );
    }

    // The payment may have happened earlier than the moment it is recorded;
    // the allowed range lives in expense-paid-date.ts
    let paidAt: Date;
    try {
      paidAt = resolveExpensePaidAt(dto?.paidAt);
    } catch (err) {
      if (err instanceof ExpensePaidDateError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }

    return this.prisma.expense.update({
      where: { id },
      data: {
        status: 'PAID',
        paidAt,
        // Ако при плащането е уточнен начин — записва се; иначе остава въведеният
        ...(dto?.paymentMethod ? { paymentMethod: dto.paymentMethod } : {}),
      },
      include: {
        items: { orderBy: { sortOrder: 'asc' as const } },
        supplier: true,
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  // Анулирането е позволено винаги — то е поправката за заключен разход и
  // оставя следа в таба с анулираните.
  async cancel(companyId: string, id: string) {
    const current = await this.findOne(companyId, id);
    if (current.status === 'CANCELLED') {
      throw new BadRequestException('Разходът вече е анулиран');
    }

    return this.prisma.expense.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
      },
      include: {
        items: { orderBy: { sortOrder: 'asc' as const } },
        supplier: true,
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  /**
   * Връща анулиран разход. Анулирането пипа само статуса, затова предишният
   * се познава по следите: платен (paidAt) → одобрен (approvedAt) → чакащ.
   * Разходът към доставка следва доставката и не се възстановява оттук.
   * Възможно е само до края на месеца на анулирането.
   */
  async restore(companyId: string, id: string) {
    const current = await this.findOne(companyId, id);

    if (current.status !== 'CANCELLED') {
      throw new BadRequestException('Разходът не е анулиран');
    }
    if (current.goodsReceiptId) {
      throw new BadRequestException(
        'Разходът е част от доставка и се управлява от нея',
      );
    }
    if (isExpenseEditLocked(current)) {
      throw new BadRequestException(
        'Месецът на анулирането е приключил — разходът не може да се възстанови',
      );
    }

    const status = current.paidAt
      ? 'PAID'
      : current.approvedAt
        ? 'APPROVED'
        : 'PENDING';

    return this.prisma.expense.update({
      where: { id },
      data: { status, cancelledAt: null },
      include: {
        items: { orderBy: { sortOrder: 'asc' as const } },
        supplier: true,
        createdBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        approvedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
      },
    });
  }

  async remove(companyId: string, id: string) {
    await this.findOne(companyId, id);

    return this.prisma.expense.delete({
      where: { id },
    });
  }

  // Get expenses summary for analytics
  /**
   * Разходи за периода по категория — за отчета „Продажби" (нетна печалба).
   * Смята се по РЕДОВЕТЕ (фактура с 10 разхода → 10 категории), не по хедъра.
   * Редовете „в доставната стойност" се пропускат: те вече са в
   * себестойността на стоката и влизат в печалбата през COGS при продажбата —
   * иначе транспортът се брои два пъти.
   */
  /**
   * Оперативни разходи за отчета за печалба. При фирма, регистрирана по ДДС,
   * ДДС-то по покупките се приспада и НЕ е разход → сумите са без ДДС (както
   * приходите). Без регистрация ДДС-то е реален разход → с ДДС.
   */
  async getExpensesSummary(
    companyId: string,
    dateFrom: Date,
    dateTo: Date,
    opts: { netOfVat?: boolean } = {},
  ) {
    const netOfVat = !!opts.netOfVat;
    const expenses = await this.prisma.expense.findMany({
      where: {
        companyId,
        expenseDate: {
          gte: dateFrom,
          lte: dateTo,
        },
        status: {
          in: ['APPROVED', 'PAID'],
        },
      },
      select: {
        id: true,
        category: true,
        amount: true,
        totalAmount: true,
        items: {
          select: {
            category: true,
            amount: true,
            vatAmount: true,
            exchangeRate: true,
            includeInStockCost: true,
          },
        },
      },
    });

    // Group by category
    const byCategory = new Map<string, number>();
    let totalExpenses = 0;

    for (const expense of expenses) {
      if (expense.items.length === 0) {
        // Стар запис без редове (не би трябвало след миграцията)
        const amount = Number(netOfVat ? expense.amount : expense.totalAmount);
        totalExpenses += amount;
        byCategory.set(
          expense.category,
          (byCategory.get(expense.category) || 0) + amount,
        );
        continue;
      }
      for (const it of expense.items) {
        if (it.includeInStockCost) continue;
        const amount =
          (Number(it.amount) + (netOfVat ? 0 : Number(it.vatAmount))) *
          Number(it.exchangeRate || 1);
        totalExpenses += amount;
        byCategory.set(
          it.category,
          (byCategory.get(it.category) || 0) + amount,
        );
      }
    }
    totalExpenses = Math.round(totalExpenses * 100) / 100;

    return {
      totalExpenses,
      expenseCount: expenses.length,
      byCategory: Array.from(byCategory.entries())
        .map(([category, amount]) => ({
          category,
          amount: Math.round(amount * 100) / 100,
        }))
        .sort((a, b) => b.amount - a.amount),
    };
  }
}

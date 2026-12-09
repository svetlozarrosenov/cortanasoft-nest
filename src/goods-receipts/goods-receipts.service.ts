import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WordPressService } from '../wordpress/wordpress.service';
import { CloudCartService } from '../cloudcart/cloudcart.service';
import { WebhookDispatcherService } from '../webhooks/webhook-dispatcher.service';
import {
  CreateGoodsReceiptExpenseDto,
  CreateGoodsReceiptDto,
  CreateDirectDeliveryDto,
  UpdateGoodsReceiptDto,
  QueryGoodsReceiptsDto,
} from './dto';
import { Prisma, GoodsReceiptStatus } from '@prisma/client';
import { ErrorMessages } from '../common/constants/error-messages';
import { ExpensesService } from '../expenses/expenses.service';
import {
  computeUnitCosts,
  landedCostLines,
  syncReceiptExpenses,
  generateReceiptNumber,
  recalcReceiptState,
  RECEIPT_INCLUDE,
} from './receipt-helpers';

// Valid delivery-status transitions (payment is tracked separately via the
// payment ledger, mirroring orders).
// „В транзит" е само информация за движението: от него се връща към
// „Очаквана" (забавен/отказан превоз) или се получава; складът не се пипа.
const VALID_TRANSITIONS: Record<GoodsReceiptStatus, GoodsReceiptStatus[]> = {
  EXPECTED: ['IN_TRANSIT', 'DELIVERED', 'CANCELLED'],
  IN_TRANSIT: ['EXPECTED', 'DELIVERED', 'CANCELLED'],
  DELIVERED: ['CANCELLED'],
  CANCELLED: [],
};

// Статуси, в които доставката още не е получена и може да се редактира
const BEFORE_DELIVERY: GoodsReceiptStatus[] = ['EXPECTED', 'IN_TRANSIT'];

@Injectable()
export class GoodsReceiptsService {
  private readonly logger = new Logger(GoodsReceiptsService.name);

  constructor(
    private prisma: PrismaService,
    private wordPressService: WordPressService,
    private cloudCartService: CloudCartService,
    private webhookDispatcher: WebhookDispatcherService,
  ) {}

  private generateReceiptNumber(
    companyId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    return generateReceiptNumber(tx || this.prisma, companyId);
  }

  async create(
    companyId: string,
    userId: string,
    dto: Omit<CreateGoodsReceiptDto, 'locationId'> & { locationId?: string },
    // Директна доставка (drop-ship): без локация, вързана към продажба.
    // Задава се само от createDirectDelivery(), не от публичния DTO.
    direct?: { orderId: string },
  ) {
    // Get company for default currency
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException(ErrorMessages.goodsReceipts.companyNotFound);
    }

    // Verify location exists and belongs to company (складова доставка)
    if (!direct) {
      const location = dto.locationId
        ? await this.prisma.location.findFirst({
            where: { id: dto.locationId, companyId },
          })
        : null;
      if (!location) {
        throw new NotFoundException(
          ErrorMessages.goodsReceipts.locationNotFound,
        );
      }
    }

    // Verify supplier if provided
    if (dto.supplierId) {
      const supplier = await this.prisma.supplier.findFirst({
        where: { id: dto.supplierId, companyId },
      });
      if (!supplier) {
        throw new NotFoundException(
          ErrorMessages.goodsReceipts.supplierNotFound,
        );
      }
    }

    // Verify all products exist (deduplicate IDs to avoid false mismatch)
    const uniqueProductIds = [
      ...new Set(dto.items.map((item) => item.productId)),
    ];
    const products = await this.prisma.product.findMany({
      where: { id: { in: uniqueProductIds }, companyId },
    });
    if (products.length !== uniqueProductIds.length) {
      throw new BadRequestException(
        ErrorMessages.goodsReceipts.productsNotFound,
      );
    }
    // Услугите не минават през склад — мястото им е „Разходи по доставката"
    if (products.some((p) => p.type === 'SERVICE')) {
      throw new BadRequestException(
        ErrorMessages.goodsReceipts.serviceNotAllowed,
      );
    }

    // Use company currency as default
    const currencyId = dto.currencyId || company.currencyId;
    const exchangeRate = dto.exchangeRate ?? 1;

    // Prepare data with proper null handling for optional fields
    const createData = {
      notes: dto.notes || undefined,
      invoiceNumber: dto.invoiceNumber || undefined,
      invoiceDate: dto.invoiceDate ? new Date(dto.invoiceDate) : undefined,
      attachmentUrl: dto.attachmentUrl || undefined,
      currencyId,
      exchangeRate,
      companyId,
      locationId: direct ? undefined : dto.locationId,
      directDelivery: !!direct,
      orderId: direct?.orderId,
      supplierId: dto.supplierId || undefined,
      createdById: userId,
      receiptDate: dto.receiptDate ? new Date(dto.receiptDate) : new Date(),
      expectedShipDate: dto.expectedShipDate
        ? new Date(dto.expectedShipDate)
        : undefined,
      expectedPaymentDate: dto.expectedPaymentDate
        ? new Date(dto.expectedPaymentDate)
        : undefined,
      reverseChargeVat: !!dto.reverseChargeVat,
      items: {
        create: dto.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          // ВОП: без ДДС по редовете, независимо какво е пратил клиентът
          vatRate: dto.reverseChargeVat
            ? 0
            : (item.vatRate ?? (company.vatNumber ? 20 : 0)),
          currencyId: item.currencyId || currencyId,
          exchangeRate: item.exchangeRate ?? 1,
        })),
      },
    };

    // Generate receipt number inside transaction to avoid race condition
    return this.prisma.$transaction(async (tx) => {
      const receiptNumber =
        dto.receiptNumber || (await this.generateReceiptNumber(companyId, tx));

      const receipt = await tx.goodsReceipt.create({
        data: { ...createData, receiptNumber },
        include: RECEIPT_INCLUDE,
      });

      // Разходите по доставката = ЕДИН разход с N реда (създава се само оттук)
      if (dto.expenses && dto.expenses.length > 0) {
        await tx.expense.create({
          data: this.receiptExpenseData(
            companyId,
            userId,
            receipt,
            dto.expenses,
          ),
        });
      }

      // Store totalAmount (items + expenses) + derive payment status.
      await this.recalcReceiptState(tx, receipt.id);

      return tx.goodsReceipt.findUnique({
        where: { id: receipt.id },
        include: RECEIPT_INCLUDE,
      });
    });
  }

  /**
   * Директна доставка (drop-ship) към продажба: доставчикът праща стоката
   * право при клиента. Разрешени са само продукти от директните редове на
   * поръчката — така документът остава „за тази продажба", а не обща покупка.
   */
  async createDirectDelivery(
    companyId: string,
    userId: string,
    dto: CreateDirectDeliveryDto,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, companyId },
      select: {
        id: true,
        status: true,
        items: {
          where: { directDelivery: true },
          select: { productId: true },
        },
      },
    });
    if (!order) {
      throw new NotFoundException('Поръчката не е намерена');
    }
    if (order.status === 'CANCELLED') {
      throw new BadRequestException(
        'Не може да добавите доставка към анулирана поръчка',
      );
    }
    if (order.items.length === 0) {
      throw new BadRequestException(
        'Поръчката няма редове с директна доставка',
      );
    }
    const directProductIds = new Set(order.items.map((it) => it.productId));
    if (dto.items.some((it) => !directProductIds.has(it.productId))) {
      throw new BadRequestException(
        'Доставката може да съдържа само продукти от директните редове на поръчката',
      );
    }

    return this.create(companyId, userId, dto, { orderId: order.id });
  }

  // Смяна на статус на директна доставка — само през това, за да не може
  // erp.directDelivery да пипа складови доставки (те са зад warehouse права).
  async updateDirectDeliveryStatus(
    companyId: string,
    id: string,
    targetStatus: GoodsReceiptStatus,
    deliveredAt?: string,
  ) {
    const receipt = await this.findOne(companyId, id);
    if (!receipt.directDelivery) {
      throw new BadRequestException('Това не е директна доставка');
    }
    return this.updateStatus(companyId, id, targetStatus, [], deliveredAt);
  }

  /**
   * Recompute and persist a goods receipt's totalAmount (in company currency)
   * AND re-derive its payment state from the payment ledger:
   *   totalAmount = Σ items(qty × unitPrice × exchangeRate × (1 + vatRate/100)) + Σ expenses(totalAmount)
   *   paidAmount  = Σ payments.amount (нетно; връщанията са отрицателни)
   *   paymentStatus = derivePaymentStatus() — винаги изчислен
   * Self-contained so it can run inside the receipt create/update transactions.
   */
  /**
   * Данните за разходния документ на доставката: хедър с доставчика, номера
   * и датата на доставката + редовете (категория, сума, валута/курс, дали
   * влиза в доставната стойност). Хедърът е във валутата на компанията.
   */
  private receiptExpenseData(
    companyId: string,
    userId: string | undefined,
    receipt: {
      id: string;
      receiptNumber: string;
      receiptDate: Date;
      invoiceNumber?: string | null;
      invoiceDate?: Date | null;
      attachmentUrl?: string | null;
      supplierId?: string | null;
      currencyId?: string | null;
    },
    rows: CreateGoodsReceiptExpenseDto[],
  ): Prisma.ExpenseUncheckedCreateInput {
    const receiptId = receipt.id;
    const receiptNumber = receipt.receiptNumber;
    const supplierId = receipt.supplierId ?? undefined;
    const currencyId = receipt.currencyId ?? undefined;
    const lines = ExpensesService.linesFromDto({
      items: rows.map((r) => ({
        description: r.description,
        category: r.category,
        amount: r.amount,
        quantity: r.quantity,
        unitPrice: r.unitPrice,
        vatRate: r.vatRate ?? 0,
        vatAmount: Math.round(r.amount * (r.vatRate ?? 0)) / 100,
        currencyId: r.currencyId || currencyId,
        exchangeRate: r.exchangeRate ?? 1,
        includeInStockCost: !!r.includeInStockCost,
        stockCostAllocation: r.stockCostAllocation,
      })),
    });
    return {
      description: `Разходи по доставка ${receiptNumber}`,
      category: lines.category,
      amount: lines.amount,
      vatAmount: lines.vatAmount,
      totalAmount: lines.totalAmount,
      currencyId: currencyId ?? null,
      exchangeRate: 1,
      // Хедърът е фактурата на доставчика: номер, дата, сканираният файл
      expenseDate: receipt.invoiceDate ?? receipt.receiptDate,
      invoiceNumber: receipt.invoiceNumber ?? null,
      attachmentUrl: receipt.attachmentUrl ?? null,
      notes: `Доставка ${receiptNumber}`,
      status: 'PENDING',
      companyId,
      supplierId: supplierId ?? null,
      createdById: userId ?? null,
      goodsReceiptId: receiptId,
      items: { create: lines.items },
    };
  }

  /**
   * Хедърът на разходния документ следва хедъра на доставката (номер и
   * дата на фактурата, файл, доставчик, валута) — при редакция на доставката
   * без промяна по редовете-разходи.
   */
  private async syncReceiptExpenseHeader(
    tx: Prisma.TransactionClient,
    receiptId: string,
  ) {
    const r = await tx.goodsReceipt.findUnique({
      where: { id: receiptId },
      select: {
        receiptDate: true,
        invoiceNumber: true,
        invoiceDate: true,
        attachmentUrl: true,
        supplierId: true,
        currencyId: true,
      },
    });
    if (!r) return;
    await tx.expense.updateMany({
      where: { goodsReceiptId: receiptId },
      data: {
        expenseDate: r.invoiceDate ?? r.receiptDate,
        invoiceNumber: r.invoiceNumber,
        attachmentUrl: r.attachmentUrl,
        supplierId: r.supplierId,
        currencyId: r.currencyId,
      },
    });
  }

  private recalcReceiptState(
    tx: Prisma.TransactionClient,
    receiptId: string,
  ): Promise<void> {
    return recalcReceiptState(tx, receiptId);
  }

  async findAll(
    companyId: string,
    query: QueryGoodsReceiptsDto,
    // Търсене по клиента на продажбата (директна доставка) — само за роли с
    // колоната „Клиент", иначе търсенето би издавало скрита информация
    opts: { searchCustomer?: boolean } = {},
  ) {
    const {
      search,
      status,
      locationId,
      supplierId,
      type,
      awaitingSupplier,
      dateFrom,
      dateTo,
      dateField = 'receiptDate',
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;

    const where: Prisma.GoodsReceiptWhereInput = {
      companyId,
      ...(status && { status }),
      ...(locationId && { locationId }),
      ...(supplierId && { supplierId }),
      // Тип: складова (през локация) / дропшип (към продажба, без локация)
      ...(type === 'direct' && { directDelivery: true }),
      ...(type === 'warehouse' && { directDelivery: false }),
      // Дропшип заявки, които още нямат доставчик — „светят" в списъка
      ...(awaitingSupplier && {
        directDelivery: true,
        status: 'EXPECTED' as const,
        supplierId: null,
      }),
      ...(dateFrom || dateTo
        ? dateField === 'paidAt'
          ? {
              // Доставки с поне едно плащане в периода
              payments: {
                some: {
                  paidAt: {
                    ...(dateFrom && {
                      gte: new Date(dateFrom + 'T00:00:00.000Z'),
                    }),
                    ...(dateTo && { lte: new Date(dateTo + 'T23:59:59.999Z') }),
                  },
                },
              },
            }
          : {
              receiptDate: {
                ...(dateFrom && {
                  gte: new Date(dateFrom + 'T00:00:00.000Z'),
                }),
                ...(dateTo && { lte: new Date(dateTo + 'T23:59:59.999Z') }),
              },
            }
        : {}),
      ...(search && {
        OR: [
          { receiptNumber: { contains: search, mode: 'insensitive' } },
          { invoiceNumber: { contains: search, mode: 'insensitive' } },
          // По доставчик — по-лесно се намира от кода на доставката
          { supplier: { name: { contains: search, mode: 'insensitive' } } },
          ...(opts.searchCustomer
            ? [
                {
                  order: {
                    customerName: { contains: search, mode: 'insensitive' },
                  },
                } as Prisma.GoodsReceiptWhereInput,
              ]
            : []),
        ],
      }),
    };

    const [data, total] = await Promise.all([
      this.prisma.goodsReceipt.findMany({
        where,
        include: {
          location: true,
          supplier: true,
          currency: true,
          // Продажбата при дропшип — етикет + линк в списъка
          order: {
            select: { id: true, orderNumber: true, customerName: true },
          },
          createdBy: {
            select: { id: true, firstName: true, lastName: true },
          },
          _count: { select: { items: true } },
          items: {
            select: {
              quantity: true,
              unitPrice: true,
              exchangeRate: true,
              vatRate: true,
            },
          },
          expenses: {
            select: {
              amount: true,
              totalAmount: true,
            },
          },
          // Плащанията в списъка — за сверяване с банково извлечение
          payments: {
            select: {
              id: true,
              paidAt: true,
              amount: true,
              method: true,
              reference: true,
              currency: { select: { code: true } },
            },
            orderBy: { paidAt: 'asc' },
          },
        },
        // Очакваната дата може да е празна — празните винаги накрая
        orderBy:
          sortBy === 'expectedShipDate' || sortBy === 'expectedPaymentDate'
            ? { [sortBy]: { sort: sortOrder, nulls: 'last' } }
            : { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.goodsReceipt.count({ where }),
    ]);

    const dataWithTotals = data.map((receipt) => {
      const totalAmount = receipt.items.reduce((sum, item) => {
        const itemTotal =
          Number(item.quantity) *
          Number(item.unitPrice) *
          Number(item.exchangeRate);
        const vatAmount = itemTotal * (Number(item.vatRate) / 100);
        return sum + itemTotal + vatAmount;
      }, 0);
      const totalExpenses = receipt.expenses.reduce(
        (sum, exp) => sum + Number(exp.totalAmount),
        0,
      );
      const totalQuantity = receipt.items.reduce(
        (sum, item) => sum + Number(item.quantity),
        0,
      );
      const { items: _items, expenses: _expenses, ...rest } = receipt;
      return {
        ...rest,
        totalAmount: totalAmount + totalExpenses,
        totalExpenses,
        totalQuantity,
      };
    });

    return {
      data: dataWithTotals,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(companyId: string, id: string) {
    const receipt = await this.prisma.goodsReceipt.findFirst({
      where: { id, companyId },
      include: RECEIPT_INCLUDE,
    });

    if (!receipt) {
      throw new NotFoundException(ErrorMessages.goodsReceipts.notFound);
    }

    return receipt;
  }

  async update(companyId: string, id: string, dto: UpdateGoodsReceiptDto) {
    const receipt = await this.findOne(companyId, id);

    if (!BEFORE_DELIVERY.includes(receipt.status)) {
      throw new BadRequestException(
        ErrorMessages.goodsReceipts.canOnlyUpdateExpected,
      );
    }

    // Verify new location if provided
    if (dto.locationId) {
      const location = await this.prisma.location.findFirst({
        where: { id: dto.locationId, companyId },
      });
      if (!location) {
        throw new NotFoundException(
          ErrorMessages.goodsReceipts.locationNotFound,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // If items are provided, validate products and replace all items
      if (dto.items && dto.items.length > 0) {
        const newItems = dto.items;
        const company = await tx.company.findUnique({
          where: { id: companyId },
        });

        const uniqueProductIds = [
          ...new Set(newItems.map((item) => item.productId)),
        ];
        const products = await tx.product.findMany({
          where: { id: { in: uniqueProductIds }, companyId },
        });
        if (products.length !== uniqueProductIds.length) {
          throw new BadRequestException(
            ErrorMessages.goodsReceipts.productsNotFound,
          );
        }
        if (products.some((p) => p.type === 'SERVICE')) {
          throw new BadRequestException(
            ErrorMessages.goodsReceipts.serviceNotAllowed,
          );
        }

        const currencyId = dto.currencyId || receipt.currencyId;
        const reverseCharge = dto.reverseChargeVat ?? receipt.reverseChargeVat;

        // Delete existing items
        await tx.goodsReceiptItem.deleteMany({
          where: { goodsReceiptId: id },
        });

        // Create new items
        for (const item of newItems) {
          await tx.goodsReceiptItem.create({
            data: {
              goodsReceiptId: id,
              productId: item.productId,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              vatRate: reverseCharge
                ? 0
                : (item.vatRate ?? (company?.vatNumber ? 20 : 0)),
              currencyId: item.currencyId || currencyId,
              exchangeRate: item.exchangeRate ?? 1,
            },
          });
        }
      }

      // If expenses are provided, replace the receipt's expense document
      if (dto.expenses !== undefined) {
        await tx.expense.deleteMany({
          where: { goodsReceiptId: id },
        });
        if (dto.expenses && dto.expenses.length > 0) {
          await tx.expense.create({
            data: this.receiptExpenseData(
              companyId,
              receipt.createdById ?? undefined,
              {
                id,
                receiptNumber: receipt.receiptNumber,
                receiptDate: dto.receiptDate
                  ? new Date(dto.receiptDate)
                  : receipt.receiptDate,
                invoiceNumber: dto.invoiceNumber ?? receipt.invoiceNumber,
                invoiceDate:
                  dto.invoiceDate !== undefined
                    ? dto.invoiceDate
                      ? new Date(dto.invoiceDate)
                      : null
                    : receipt.invoiceDate,
                attachmentUrl:
                  dto.attachmentUrl !== undefined
                    ? dto.attachmentUrl || null
                    : receipt.attachmentUrl,
                supplierId: dto.supplierId ?? receipt.supplierId,
                currencyId: dto.currencyId || receipt.currencyId,
              },
              dto.expenses,
            ),
          });
        }
      }

      // Update receipt fields
      await tx.goodsReceipt.update({
        where: { id },
        data: {
          ...(dto.receiptDate && { receiptDate: new Date(dto.receiptDate) }),
          ...(dto.expectedShipDate !== undefined && {
            expectedShipDate: dto.expectedShipDate
              ? new Date(dto.expectedShipDate)
              : null,
          }),
          ...(dto.expectedPaymentDate !== undefined && {
            expectedPaymentDate: dto.expectedPaymentDate
              ? new Date(dto.expectedPaymentDate)
              : null,
          }),
          ...(dto.locationId && { locationId: dto.locationId }),
          ...(dto.supplierId !== undefined && {
            supplierId: dto.supplierId || null,
          }),
          ...(dto.invoiceNumber !== undefined && {
            invoiceNumber: dto.invoiceNumber,
          }),
          ...(dto.invoiceDate !== undefined && {
            invoiceDate: dto.invoiceDate ? new Date(dto.invoiceDate) : null,
          }),
          ...(dto.notes !== undefined && { notes: dto.notes }),
          ...(dto.attachmentUrl !== undefined && {
            attachmentUrl: dto.attachmentUrl || null,
          }),
          ...(dto.currencyId && { currencyId: dto.currencyId }),
          ...(dto.exchangeRate !== undefined && {
            exchangeRate: dto.exchangeRate,
          }),
          ...(dto.reverseChargeVat !== undefined && {
            reverseChargeVat: dto.reverseChargeVat,
          }),
        },
      });
      // ВОП включен без нови редове → нулираме ДДС на съществуващите
      if (dto.reverseChargeVat === true && !(dto.items && dto.items.length)) {
        await tx.goodsReceiptItem.updateMany({
          where: { goodsReceiptId: id },
          data: { vatRate: 0 },
        });
      }

      // Хедърът на разхода по доставката следва хедъра на доставката
      await this.syncReceiptExpenseHeader(tx, id);

      // Items/expenses may have changed → refresh totalAmount + payment status.
      await this.recalcReceiptState(tx, id);

      return tx.goodsReceipt.findUnique({
        where: { id },
        include: RECEIPT_INCLUDE,
      });
    });
  }

  async updateStatus(
    companyId: string,
    id: string,
    targetStatus: GoodsReceiptStatus,
    itemSerials?: { goodsReceiptItemId: string; serialNumbers: string[] }[],
    deliveredAtOverride?: string,
    itemBatches?: {
      goodsReceiptItemId: string;
      batchNumber?: string;
      expiryDate?: string;
      manufacturingDate?: string;
    }[],
  ) {
    const receipt = await this.findOne(companyId, id);

    // Validate transition
    const allowedTransitions = VALID_TRANSITIONS[receipt.status];
    if (!allowedTransitions.includes(targetStatus)) {
      throw new BadRequestException(
        ErrorMessages.goodsReceipts.invalidStatusTransition,
      );
    }

    const isDelivering =
      BEFORE_DELIVERY.includes(receipt.status) && targetStatus === 'DELIVERED';

    const isCancellingDelivered =
      receipt.status === 'DELIVERED' && targetStatus === 'CANCELLED';

    // Директна доставка (drop-ship): стоката не влиза в наш склад — няма
    // партиди/серийни номера; при получаване само записваме покупната цена
    // като себестойност в директните редове на продажбата.
    if (receipt.directDelivery) {
      if (isDelivering && (!receipt.items || receipt.items.length === 0)) {
        throw new BadRequestException(
          ErrorMessages.goodsReceipts.cannotConfirmWithoutItems,
        );
      }
      return this.prisma.$transaction(async (tx) => {
        if ((isDelivering || isCancellingDelivered) && receipt.orderId) {
          // Себестойност във валутата на компанията, с дела от разходите
          // към доставката, които влизат в стойността на стоката
          const unitCosts = computeUnitCosts(
            receipt.items,
            landedCostLines(receipt.expenses),
          );
          if (isDelivering) {
            await this.updateLastLandedCosts(
              tx,
              receipt.items,
              unitCosts,
              deliveredAtOverride ? new Date(deliveredAtOverride) : new Date(),
            );
          }
          for (const item of receipt.items) {
            const unitCost = isDelivering
              ? (unitCosts.get(item.id) ?? 0)
              : null;
            await tx.orderItem.updateMany({
              where: {
                orderId: receipt.orderId,
                productId: item.productId,
                directDelivery: true,
              },
              data: { unitCost },
            });
          }
        }
        const updated = await tx.goodsReceipt.update({
          where: { id },
          data: {
            status: targetStatus,
            ...(isDelivering && {
              deliveredAt: deliveredAtOverride
                ? new Date(deliveredAtOverride)
                : new Date(),
            }),
          },
          include: RECEIPT_INCLUDE,
        });
        // Разходите на доставката следват статуса ѝ (доставена → одобрен,
        // анулирана → анулиран)
        await syncReceiptExpenses(tx, id);
        return updated;
      });
    }

    // Validate serial numbers if delivering
    if (isDelivering) {
      if (!receipt.items || receipt.items.length === 0) {
        throw new BadRequestException(
          ErrorMessages.goodsReceipts.cannotConfirmWithoutItems,
        );
      }

      const serialsMap = new Map<string, string[]>();
      (itemSerials ?? []).forEach(({ goodsReceiptItemId, serialNumbers }) => {
        serialsMap.set(
          goodsReceiptItemId,
          serialNumbers.filter((s) => s.trim() !== ''),
        );
      });

      // Validate that ALL serial products have complete serial numbers
      for (const item of receipt.items) {
        if (item.product?.type !== 'SERIAL') continue;

        const quantity = Math.round(Number(item.quantity));
        const provided = serialsMap.get(item.id) ?? [];

        if (provided.length < quantity) {
          throw new BadRequestException(
            `Всички серийни номера са задължителни. Продукт "${item.product.name}" изисква ${quantity} серийни номер(а), но са предоставени ${provided.length}.`,
          );
        }
      }
    }

    // Складова доставка винаги има локация (null е само при directDelivery)
    const locationId = receipt.locationId;
    if (!locationId) {
      throw new BadRequestException(
        ErrorMessages.goodsReceipts.locationNotFound,
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      // === Create inventory when delivering ===
      if (isDelivering) {
        const serialsMap = new Map<string, string[]>();
        (itemSerials ?? []).forEach(({ goodsReceiptItemId, serialNumbers }) => {
          serialsMap.set(
            goodsReceiptItemId,
            serialNumbers.filter((s) => s.trim() !== ''),
          );
        });

        // Себестойност на единица ВЪВ ВАЛУТАТА НА КОМПАНИЯТА (цена × курс
        // на реда) плюс дела от разходите към доставката с includeInStockCost.
        // Дропшип пътят по-горе прави същото за OrderItem.unitCost.
        const unitCosts = computeUnitCosts(
          receipt.items,
          landedCostLines(receipt.expenses),
        );
        await this.updateLastLandedCosts(
          tx,
          receipt.items,
          unitCosts,
          deliveredAtOverride ? new Date(deliveredAtOverride) : new Date(),
        );

        for (const item of receipt.items) {
          const product = await tx.product.findUnique({
            where: { id: item.productId },
          });

          if (!product || product.type === 'SERVICE') continue;
          const unitCost = unitCosts.get(item.id) ?? 0;

          if (product.type === 'SERIAL') {
            const provided = serialsMap.get(item.id) ?? [];
            const serialsToCreate = provided.map((s) => s.trim());

            // Check for duplicate serial numbers
            const existing = await tx.inventorySerial.findMany({
              where: {
                companyId,
                productId: item.productId,
                serialNumber: { in: serialsToCreate },
              },
              select: { serialNumber: true },
            });

            if (existing.length > 0) {
              const dupes = existing.map((s) => s.serialNumber).join(', ');
              throw new BadRequestException(
                `Дублирани серийни номера: ${dupes}`,
              );
            }

            for (const serialNumber of serialsToCreate) {
              await tx.inventorySerial.create({
                data: {
                  serialNumber,
                  status: 'IN_STOCK',
                  unitCost,
                  companyId,
                  productId: item.productId,
                  locationId,
                  goodsReceiptItemId: item.id,
                },
              });
            }
          } else {
            // PRODUCT, BATCH — create InventoryBatch
            const info = (itemBatches ?? []).find(
              (b) => b.goodsReceiptItemId === item.id,
            );
            const batchNumber =
              info?.batchNumber?.trim() ||
              `${receipt.receiptNumber}-${item.id.slice(-4)}`;

            const manufacturingDate = info?.manufacturingDate
              ? new Date(info.manufacturingDate)
              : null;
            // Срок: ръчно зададен има приоритет; иначе авто = дата на производство + срок на годност (дни)
            let expiryDate: Date | null = info?.expiryDate
              ? new Date(info.expiryDate)
              : null;
            if (!expiryDate && manufacturingDate && product.shelfLifeDays) {
              expiryDate = new Date(manufacturingDate);
              expiryDate.setDate(expiryDate.getDate() + product.shelfLifeDays);
            }

            await tx.inventoryBatch.create({
              data: {
                batchNumber,
                quantity: item.quantity,
                initialQty: item.quantity,
                unitCost,
                manufacturingDate,
                expiryDate,
                companyId,
                productId: item.productId,
                locationId,
                goodsReceiptItemId: item.id,
              },
            });
          }
        }
      }

      // === Remove inventory when cancelling a delivered receipt ===
      if (isCancellingDelivered) {
        const itemIds = receipt.items.map((item) => item.id);

        // Check that no inventory batches have been partially consumed
        const consumedBatches = await tx.inventoryBatch.findMany({
          where: { goodsReceiptItemId: { in: itemIds } },
        });
        for (const batch of consumedBatches) {
          if (Number(batch.quantity) < Number(batch.initialQty)) {
            throw new BadRequestException(
              'Не може да се отмени доставка, от която вече е изписана стока. ' +
                `Партида ${batch.batchNumber}: налични ${batch.quantity} от ${batch.initialQty}`,
            );
          }
        }

        // Check that no serials have been sold/reserved
        const consumedSerials = await tx.inventorySerial.findMany({
          where: {
            goodsReceiptItemId: { in: itemIds },
            status: { not: 'IN_STOCK' },
          },
          select: { serialNumber: true, status: true },
        });
        if (consumedSerials.length > 0) {
          const examples = consumedSerials
            .slice(0, 3)
            .map((s) => s.serialNumber)
            .join(', ');
          throw new BadRequestException(
            `Не може да се отмени доставка със серийни номера, които вече не са в наличност: ${examples}`,
          );
        }

        // Safe to delete — all inventory is untouched
        await tx.inventoryBatch.deleteMany({
          where: { goodsReceiptItemId: { in: itemIds } },
        });
        await tx.inventorySerial.deleteMany({
          where: { goodsReceiptItemId: { in: itemIds } },
        });
      }

      // === Cancel attached expenses when the receipt is cancelled ===
      // Разходният документ на доставката следва статуса ѝ — синхронизира се
      // след записа на новия статус по-долу (syncReceiptExpenses).

      // === Update receipt status ===
      // При EXPECTED → DELIVERED записваме реалната дата на доставка.
      const receiptUpdateData: {
        status: GoodsReceiptStatus;
        deliveredAt?: Date;
      } = { status: targetStatus };
      if (isDelivering) {
        receiptUpdateData.deliveredAt = deliveredAtOverride
          ? new Date(deliveredAtOverride)
          : new Date();
      }
      const updated = await tx.goodsReceipt.update({
        where: { id },
        data: receiptUpdateData,
        include: RECEIPT_INCLUDE,
      });
      await syncReceiptExpenses(tx, id);
      return updated;
    });

    // Sync inventory to integrations (fire-and-forget). Each provider is
    // wrapped in its own .catch — one failing must never block the others.
    if (isDelivering || isCancellingDelivered) {
      const productIds = [
        ...new Set(receipt.items.map((item) => item.productId)),
      ];
      for (const productId of productIds) {
        this.wordPressService.syncProduct(companyId, productId).catch(() => {});
        this.cloudCartService
          .syncProductToCloudCart(companyId, productId)
          .catch(() => {});
      }
      this.dispatchStockChanged(companyId, productIds).catch(() => {});
    }

    return result;
  }

  // Build the `stock.changed` event payload for a batch of products and
  // hand it off to the webhook dispatcher. Reads current inventory from
  // InventoryBatch totals so subscribers get the post-update number.
  /**
   * „Последна доставна стойност" в картона на продукта: при потвърдена
   * доставка Product.lastLandedCost става доставната стойност за единица (с
   * дела от разходите, във валутата на компанията). Справочна колона в
   * Продукти. Покупната цена (purchasePrice) НЕ се пипа — тя е цената към
   * доставчика и предпопълва следващата доставка. Складът си пази стойността
   * на всяка доставка (FIFO). Услугите се пропускат; при отмяна не се връща.
   */
  private async updateLastLandedCosts(
    tx: Prisma.TransactionClient,
    items: {
      id: string;
      productId: string;
      product?: { type: string } | null;
    }[],
    unitCosts: Map<string, number>,
    at: Date,
  ) {
    // При няколко реда с един продукт последният ред печели
    const byProduct = new Map<string, number>();
    for (const item of items) {
      if (item.product?.type === 'SERVICE') continue;
      const cost = unitCosts.get(item.id);
      if (cost == null || cost <= 0) continue;
      byProduct.set(item.productId, cost);
    }
    for (const [productId, lastLandedCost] of byProduct) {
      await tx.product.update({
        where: { id: productId },
        data: { lastLandedCost, lastLandedCostAt: at },
      });
    }
  }

  private async dispatchStockChanged(
    companyId: string,
    productIds: string[],
  ): Promise<void> {
    if (productIds.length === 0) return;
    const products = await this.prisma.product.findMany({
      where: { id: { in: productIds }, companyId },
      select: {
        id: true,
        sku: true,
        name: true,
        trackInventory: true,
        inventoryBatches: {
          where: { quantity: { gt: 0 } },
          select: { quantity: true },
        },
      },
    });
    const items = products.map((p) => ({
      productId: p.id,
      sku: p.sku,
      name: p.name,
      stock: p.trackInventory
        ? p.inventoryBatches.reduce((sum, b) => sum + Number(b.quantity), 0)
        : null,
    }));
    await this.webhookDispatcher.dispatch(companyId, 'stock.changed', {
      items,
    });
  }

  async cancel(companyId: string, id: string) {
    return this.updateStatus(companyId, id, 'CANCELLED');
  }

  async remove(companyId: string, id: string) {
    const receipt = await this.findOne(companyId, id);

    if (receipt.status !== 'EXPECTED') {
      throw new BadRequestException(
        ErrorMessages.goodsReceipts.canOnlyDeleteExpected,
      );
    }

    // Delete linked expenses first, then the receipt
    await this.prisma.$transaction(async (tx) => {
      await tx.expense.deleteMany({
        where: { goodsReceiptId: id },
      });
      await tx.goodsReceipt.delete({ where: { id } });
    });

    return { message: 'Доставката е изтрита успешно' };
  }
}

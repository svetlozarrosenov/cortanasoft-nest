import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateOrderDto,
  UpdateOrderDto,
  QueryOrdersDto,
  OrderListView,
  QueryUnfulfilledDto,
  FulfillOrderDto,
} from './dto';
import { OrderItem, OrderStatus, Prisma, Product } from '@prisma/client';
import { ErrorMessages } from '../common/constants/error-messages';
import { calculateDocumentTotals } from '../common/utils/document-totals';
import { WarrantiesService } from '../warranties/warranties.service';
import { PaymentsService } from '../payments/payments.service';
import { WebhookDispatcherService } from '../webhooks/webhook-dispatcher.service';
import { PushNotificationsService } from '../push-notifications/push-notifications.service';
import { DirectDeliveriesService } from '../goods-receipts/direct-deliveries.service';
import {
  compareByInvoicingUrgency,
  computeInvoicingState,
  invoiceDueDate,
} from './invoicing-state';

/** Round a number to 2 decimal places to avoid floating-point drift */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

// Статуси, в които поръчката държи изписана стока (виж update() → смяна на статус)
const STOCK_HELD_STATUSES: OrderStatus[] = [
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
];

// Приключени без продажба: не са оборот, не се дължат, не се фактурират.
// RETURNED = непотърсена/върната пратка — като CANCELLED за склада и парите,
// но отделен статус, за да се вижда историята на клиента.
const CLOSED_STATUSES: OrderStatus[] = ['CANCELLED', 'RETURNED'];

const ORDER_INCLUDE = {
  location: true,
  // referredBy — за бързия преглед на поръчка (партньорска атрибуция)
  customer: {
    include: {
      referredBy: {
        select: {
          id: true,
          type: true,
          companyName: true,
          firstName: true,
          lastName: true,
        },
      },
    },
  },
  billToCustomer: {
    select: {
      id: true,
      type: true,
      companyName: true,
      firstName: true,
      lastName: true,
      eik: true,
      vatNumber: true,
      address: true,
      city: true,
      postalCode: true,
    },
  },
  site: { select: { id: true, name: true } },
  currency: true,
  createdBy: {
    select: { id: true, firstName: true, lastName: true },
  },
  items: {
    include: {
      product: true,
      inventoryBatch: true,
      inventorySerial: true,
      location: true,
      batchAllocations: true,
    },
  },
  acceptanceProtocols: {
    where: { status: { not: 'CANCELLED' as const } },
    select: { id: true, documentNumber: true },
  },
  // Директни доставки от доставчик за тази продажба (drop-ship) — секцията
  // „Доставка от доставчик" в прегледа; вижда се само с erp.directDelivery
  goodsReceipts: {
    where: { directDelivery: true },
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      receiptNumber: true,
      status: true,
      receiptDate: true,
      deliveredAt: true,
      sentToSupplierAt: true,
      invoiceNumber: true,
      totalAmount: true,
      paidAmount: true,
      paymentStatus: true,
      supplierId: true,
      supplier: { select: { id: true, name: true } },
      items: {
        select: {
          id: true,
          productId: true,
          quantity: true,
          unitPrice: true,
          product: { select: { name: true, sku: true } },
        },
      },
    },
  },
  // Последната активна товарителница — badge върху иконката „Създай
  // пратка" в списъка с продажби
  shipments: {
    where: { status: { not: 'CANCELLED' } },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: { id: true, shipmentNumber: true, status: true, provider: true },
  },
  // Издадени гаранции — показват се в бързия преглед на поръчката
  // (срок + оставащи дни)
  issuedWarranties: {
    select: {
      id: true,
      warrantyNumber: true,
      startDate: true,
      endDate: true,
      status: true,
      serialNumber: true,
      productId: true,
    },
  },
  creditApplication: {
    select: {
      id: true,
      status: true,
      bank: true,
      bankRef: true,
      requestedAmount: true,
      termMonths: true,
      monthlyPayment: true,
      appliedAt: true,
      decisionAt: true,
      signedAt: true,
      paidAt: true,
      cancelledAt: true,
      notes: true,
    },
  },
  _count: { select: { items: true, invoices: true, proformas: true } },
} as const;

type OrderForStatus = {
  acceptanceProtocols?: Array<{ id: string }>;
};

function computeDeliveryStatus(order: OrderForStatus): 'NONE' | 'FULL' {
  return (order.acceptanceProtocols?.length ?? 0) > 0 ? 'FULL' : 'NONE';
}

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);
  constructor(
    private prisma: PrismaService,
    private warrantiesService: WarrantiesService,
    private paymentsService: PaymentsService,
    private webhookDispatcher: WebhookDispatcherService,
    private pushNotifications: PushNotificationsService,
    private directDeliveries: DirectDeliveriesService,
  ) {}

  private async generateOrderNumber(
    companyId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    const client = tx || this.prisma;
    const year = new Date().getFullYear();
    const prefix = `ORD-${year}-`;

    const lastOrder = await client.order.findFirst({
      where: {
        companyId,
        orderNumber: { startsWith: prefix },
      },
      orderBy: { orderNumber: 'desc' },
    });

    let nextNumber = 1;
    if (lastOrder) {
      const lastNumber = parseInt(
        lastOrder.orderNumber.split('-').pop() || '0',
      );
      nextNumber = lastNumber + 1;
    }

    return `${prefix}${nextNumber.toString().padStart(5, '0')}`;
  }

  /**
   * Проверява редовете, взети от „Изписване към обект", и връща за всеки
   * цената на придобиване и серийния номер от изписването. Редът трябва да е
   * от изписан документ към СЪЩИЯ обект на тази фирма, за същия продукт, и
   * количеството да не надвишава непродаденото: изписано − върнато − вече
   * включено в други активни продажби.
   */
  private async resolveSiteIssueLines(
    companyId: string,
    siteId: string | null | undefined,
    items: CreateOrderDto['items'],
    excludeOrderId?: string,
  ) {
    const lines = new Map<
      string,
      {
        unitCost: number;
        inventorySerialId: string | null;
        locationId: string;
      }
    >();
    const wanted = new Map<string, { productId: string; quantity: number }>();
    for (const item of items) {
      if (!item.siteIssueItemId) continue;
      if (item.directDelivery) {
        throw new BadRequestException(
          'Ред от изписване към обект не може да е директна доставка',
        );
      }
      const prev = wanted.get(item.siteIssueItemId);
      if (prev && prev.productId !== item.productId) {
        throw new BadRequestException(ErrorMessages.orders.productsNotFound);
      }
      wanted.set(item.siteIssueItemId, {
        productId: item.productId,
        quantity: (prev?.quantity ?? 0) + item.quantity,
      });
    }
    if (wanted.size === 0) return lines;
    if (!siteId) {
      throw new BadRequestException(
        'Продажба с материали от обект трябва да е към същия обект',
      );
    }

    const issueItems = await this.prisma.siteIssueItem.findMany({
      where: {
        id: { in: [...wanted.keys()] },
        siteIssue: { companyId, siteId, status: 'ISSUED' },
      },
      include: {
        product: { select: { name: true } },
        siteIssue: { select: { locationId: true } },
        orderItems: {
          where: {
            order: { status: { notIn: CLOSED_STATUSES } },
            ...(excludeOrderId && { orderId: { not: excludeOrderId } }),
          },
          select: { quantity: true },
        },
      },
    });
    if (issueItems.length !== wanted.size) {
      throw new NotFoundException(
        'Изписаният към обекта материал не е намерен',
      );
    }
    for (const issueItem of issueItems) {
      const want = wanted.get(issueItem.id)!;
      if (issueItem.productId !== want.productId) {
        throw new BadRequestException(ErrorMessages.orders.productsNotFound);
      }
      const sold = issueItem.orderItems.reduce(
        (sum, oi) => sum + Number(oi.quantity),
        0,
      );
      const unsold =
        Math.round(
          (Number(issueItem.quantity) - Number(issueItem.returnedQty) - sold) *
            1000,
        ) / 1000;
      if (want.quantity > unsold) {
        throw new BadRequestException(
          `„${issueItem.product.name}": на обекта има непродадени ${unsold}, а в продажбата са ${want.quantity}`,
        );
      }
      lines.set(issueItem.id, {
        unitCost: Number(issueItem.unitCost),
        inventorySerialId: issueItem.inventorySerialId,
        // Складът, от който е изписано — проследимостта остава в продажбата
        locationId: issueItem.siteIssue.locationId,
      });
    }
    return lines;
  }

  // Lines taken from a service request: the request has already taken the
  // part out of the warehouse, so the sale only bills it. The line must be
  // exactly that part (product and quantity), the request must not be billed
  // by another open sale, and on edit only lines the sale already has are
  // accepted — new ones come solely from "create sale" in the request.
  private async resolveServicePartLines(
    companyId: string,
    items: CreateOrderDto['items'],
    orderId?: string,
  ) {
    const lines = new Map<
      string,
      {
        unitCost: number;
        inventorySerialId: string | null;
        locationId: string | null;
      }
    >();
    const wanted = items.filter((it) => it.serviceOrderPartId);
    if (wanted.length === 0) return lines;

    const ids = wanted.map((it) => it.serviceOrderPartId!);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException(
        'Част от сервизна заявка може да е само на един ред',
      );
    }
    if (orderId) {
      const existing = await this.prisma.orderItem.findMany({
        where: { orderId, serviceOrderPartId: { in: ids } },
        select: { serviceOrderPartId: true },
      });
      if (existing.length !== ids.length) {
        throw new BadRequestException(
          'Части от сервизна заявка се добавят само от заявката',
        );
      }
    }
    const parts = await this.prisma.serviceOrderPart.findMany({
      where: { id: { in: ids }, serviceOrder: { companyId } },
      include: {
        serviceOrder: {
          select: {
            orderNumber: true,
            saleOrder: { select: { id: true, status: true } },
          },
        },
      },
    });
    for (const item of wanted) {
      const part = parts.find((p) => p.id === item.serviceOrderPartId);
      if (!part || !part.stockDeducted) {
        throw new BadRequestException(
          'Частта от сервизната заявка не е намерена',
        );
      }
      if (
        part.productId !== item.productId ||
        Number(part.quantity) !== Number(item.quantity)
      ) {
        throw new BadRequestException(
          `Продуктът и количеството на част от сервизна заявка ${part.serviceOrder.orderNumber} се променят в заявката`,
        );
      }
      const sale = part.serviceOrder.saleOrder;
      if (
        sale &&
        sale.id !== orderId &&
        !CLOSED_STATUSES.includes(sale.status)
      ) {
        throw new BadRequestException(
          `Сервизна заявка ${part.serviceOrder.orderNumber} вече има друга продажба`,
        );
      }
      lines.set(part.id, {
        unitCost: Number(part.unitCost),
        inventorySerialId: part.inventorySerialId,
        // Warehouse the request took it from — kept on the sale for the record
        locationId: part.locationId,
      });
    }
    return lines;
  }

  // Затворена продажба (анулирана/върната) освобождава материалите от обекта.
  // Преди да се отвори наново, те трябва още да са непродадени и невърнати.
  private async assertSiteLinesStillUnsold(
    companyId: string,
    order: {
      id: string;
      siteId: string | null;
      items: {
        siteIssueItemId: string | null;
        productId: string;
        quantity: Prisma.Decimal;
      }[];
    },
  ) {
    const items = order.items
      .filter((it) => it.siteIssueItemId)
      .map((it) => ({
        siteIssueItemId: it.siteIssueItemId!,
        productId: it.productId,
        quantity: Number(it.quantity),
      }));
    if (items.length === 0) return;
    await this.resolveSiteIssueLines(
      companyId,
      order.siteId,
      items as CreateOrderDto['items'],
      order.id,
    );
  }

  // A closed sale frees the request to be billed by a new one. Before it is
  // opened again its parts must still be on the request and not in another
  // open sale.
  private async assertServicePartsStillFree(
    companyId: string,
    order: {
      id: string;
      items: {
        serviceOrderPartId: string | null;
        productId: string;
        quantity: Prisma.Decimal;
      }[];
    },
  ) {
    const items = order.items
      .filter((it) => it.serviceOrderPartId)
      .map((it) => ({
        serviceOrderPartId: it.serviceOrderPartId!,
        productId: it.productId,
        quantity: Number(it.quantity),
      }));
    if (items.length === 0) return;
    await this.resolveServicePartLines(
      companyId,
      items as CreateOrderDto['items'],
      order.id,
    );
  }

  private calculateItemTotals(
    items: CreateOrderDto['items'],
    products: { id: string; name: string; vatRate: any }[],
    defaultVatRate: number,
    // Редове от „Изписване към обект" (вече проверени): id → цена и сериен №
    siteIssueLines: Map<
      string,
      {
        unitCost: number;
        inventorySerialId: string | null;
        locationId: string;
      }
    > = new Map(),
    // Lines from a service request (already checked): part id → cost, serial
    servicePartLines: Map<
      string,
      {
        unitCost: number;
        inventorySerialId: string | null;
        locationId: string | null;
      }
    > = new Map(),
  ) {
    let subtotal = 0;

    const itemsData = items.map((item) => {
      const product = products.find((p) => p.id === item.productId);
      const productVatRate = product ? Number(product.vatRate) : defaultVatRate;
      const itemVatRate =
        item.vatRate ??
        (isNaN(productVatRate) ? defaultVatRate : productVatRate);
      const itemDiscount = item.discount ?? 0;
      const itemSubtotal = round2(
        item.quantity * item.unitPrice - itemDiscount,
      );

      if (itemSubtotal < 0) {
        throw new BadRequestException(
          `Отстъпката не може да надвишава стойността на артикула`,
        );
      }

      subtotal += itemSubtotal;

      // Директен ред: никаква връзка със склад (партида/сериен/локация) и
      // stockDeducted=false от самото начало, за да няма какво да се
      // „възстановява" при cancel()/подмяна на редове.
      const directDelivery = item.directDelivery === true;

      // Part of a service request: already out of the warehouse with the
      // repair, so no batch/location and stockDeducted=false (nothing to
      // deduct or restore). Serial and cost come from the part.
      const servicePart = item.serviceOrderPartId
        ? servicePartLines.get(item.serviceOrderPartId)
        : undefined;
      if (servicePart) {
        return {
          productId: item.productId,
          description: item.description?.trim() || product?.name || '',
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          vatRate: itemVatRate,
          discount: itemDiscount,
          subtotal: itemSubtotal,
          inventorySerialId: servicePart.inventorySerialId ?? undefined,
          locationId: servicePart.locationId ?? undefined,
          serviceOrderPartId: item.serviceOrderPartId,
          unitCost: servicePart.unitCost,
          directDelivery: false,
          stockDeducted: false,
          printGroup: item.printGroup?.trim() || null,
        };
      }

      // Ред от изписване към обект: стоката вече е излязла от склада, затова
      // няма партида/склад и stockDeducted=false (нищо за връщане). Серийният
      // номер и себестойността идват от изписването, не от клиента.
      const siteLine = item.siteIssueItemId
        ? siteIssueLines.get(item.siteIssueItemId)
        : undefined;
      if (siteLine) {
        return {
          productId: item.productId,
          description: item.description?.trim() || product?.name || '',
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          vatRate: itemVatRate,
          discount: itemDiscount,
          subtotal: itemSubtotal,
          inventorySerialId: siteLine.inventorySerialId ?? undefined,
          locationId: siteLine.locationId,
          siteIssueItemId: item.siteIssueItemId,
          unitCost: siteLine.unitCost,
          directDelivery: false,
          stockDeducted: false,
          printGroup: item.printGroup?.trim() || null,
        };
      }

      return {
        productId: item.productId,
        // Snapshot като при фактурите: текстът на потребителя или името на
        // продукта към момента на записа. Преименуване на продукта после не
        // променя издадени продажби.
        description: item.description?.trim() || product?.name || '',
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        vatRate: itemVatRate,
        discount: itemDiscount,
        subtotal: itemSubtotal,
        inventoryBatchId: directDelivery ? undefined : item.inventoryBatchId,
        inventorySerialId: directDelivery ? undefined : item.inventorySerialId,
        locationId: directDelivery ? undefined : item.locationId,
        directDelivery,
        ...(directDelivery && { stockDeducted: false }),
        printGroup: item.printGroup?.trim() || null,
      };
    });

    return {
      itemsData,
      subtotal: round2(subtotal),
    };
  }

  // Редакция без редове: ако се сменя отстъпката или доставката, ДДС и
  // общата сума се преизчисляват от съществуващите редове, за да не се
  // разминат с тях.
  private async recalculatedHeaderTotals(
    order: {
      id: string;
      discount: any;
      discountPercent: any;
      shippingCost: any;
    },
    dto: UpdateOrderDto,
  ) {
    if (
      dto.discount === undefined &&
      dto.discountPercent === undefined &&
      dto.shippingCost === undefined
    ) {
      return {};
    }
    const items = await this.prisma.orderItem.findMany({
      where: { orderId: order.id },
      select: { subtotal: true, vatRate: true },
    });
    const itemsData = items.map((i) => ({
      subtotal: Number(i.subtotal),
      vatRate: Number(i.vatRate),
    }));
    const subtotal = round2(itemsData.reduce((sum, i) => sum + i.subtotal, 0));
    const shippingCost = dto.shippingCost ?? Number(order.shippingCost);
    const discountInput =
      dto.discount === undefined && dto.discountPercent === undefined
        ? {
            discount: Number(order.discount),
            discountPercent:
              order.discountPercent == null
                ? null
                : Number(order.discountPercent),
          }
        : dto;
    const totals = calculateDocumentTotals(
      itemsData,
      subtotal,
      discountInput,
      shippingCost,
    );
    return {
      shippingCost,
      discount: totals.discount,
      discountPercent: totals.discountPercent,
      vatAmount: totals.vatAmount,
      total: totals.total,
    };
  }

  // userId = null for a sale no person entered (e.g. a paid Stripe invoice)
  async create(
    companyId: string,
    userId: string | null,
    dto: CreateOrderDto,
  ) {
    if (!dto.items || dto.items.length === 0) {
      throw new BadRequestException(ErrorMessages.orders.mustHaveItems);
    }

    // Get company for default currency and VAT
    const company = await this.prisma.company.findUnique({
      where: { id: companyId },
    });
    if (!company) {
      throw new NotFoundException('Компанията не е намерена');
    }

    const defaultVatRate = company.vatNumber ? 20 : 0;

    // Verify location if provided
    if (dto.locationId) {
      const location = await this.prisma.location.findFirst({
        where: { id: dto.locationId, companyId },
      });
      if (!location) {
        throw new NotFoundException(ErrorMessages.orders.locationNotFound);
      }
    }

    // Verify all products exist (deduplicate to avoid false mismatch)
    const uniqueProductIds = [
      ...new Set(dto.items.map((item) => item.productId)),
    ];
    const products = await this.prisma.product.findMany({
      where: { id: { in: uniqueProductIds }, companyId },
    });
    if (products.length !== uniqueProductIds.length) {
      throw new BadRequestException(ErrorMessages.orders.productsNotFound);
    }
    // Дропшип има смисъл само за стока — услуга няма какво да се достави
    const serviceIds = new Set(
      products.filter((p) => p.type === 'SERVICE').map((p) => p.id),
    );
    if (
      dto.items.some((it) => it.directDelivery && serviceIds.has(it.productId))
    ) {
      throw new BadRequestException(ErrorMessages.orders.directDeliveryService);
    }

    // Verify the customer belongs to this company, so a client can't attach
    // (and later read back / mutate) another tenant's customer record (IDOR).
    // Партньорска атрибуция (snapshot): партньорът, довел клиента, или самият
    // клиент, ако той е партньор. Пише се тук, не от API клиента — виж
    // коментара при Order.partnerCustomerId в schema.prisma.
    let partnerCustomerId: string | null = null;
    if (dto.customerId) {
      const customer = await this.prisma.customer.findFirst({
        where: { id: dto.customerId, companyId },
        select: { id: true, isPartner: true, referredById: true },
      });
      if (!customer) {
        throw new NotFoundException('Клиентът не е намерен');
      }
      partnerCustomerId =
        customer.referredById ?? (customer.isPartner ? customer.id : null);
    }

    // Same tenant check for the bill-to customer (получател на фактурата)
    if (dto.billToCustomerId) {
      const billToCustomer = await this.prisma.customer.findFirst({
        where: { id: dto.billToCustomerId, companyId },
        select: { id: true },
      });
      if (!billToCustomer) {
        throw new NotFoundException('Клиентът за фактуриране не е намерен');
      }
    }

    // Same tenant check for the site (обект)
    if (dto.siteId) {
      const site = await this.prisma.site.findFirst({
        where: { id: dto.siteId, companyId },
        select: { id: true },
      });
      if (!site) {
        throw new NotFoundException('Обектът не е намерен');
      }
    }

    // Use company currency as default
    const currencyId = dto.currencyId || company.currencyId;

    const siteIssueLines = await this.resolveSiteIssueLines(
      companyId,
      dto.siteId,
      dto.items,
    );
    const servicePartLines = await this.resolveServicePartLines(
      companyId,
      dto.items,
    );

    // Calculate totals with proper rounding
    const { itemsData, subtotal } = this.calculateItemTotals(
      dto.items,
      products,
      defaultVatRate,
      siteIssueLines,
      servicePartLines,
    );

    const shippingCost = dto.shippingCost ?? 0;
    const {
      discount: orderDiscount,
      discountPercent,
      vatAmount,
      total,
    } = calculateDocumentTotals(itemsData, subtotal, dto, shippingCost);

    // Generate order number inside transaction to avoid race condition
    const initialPaymentStatus =
      (dto.paymentStatus as 'PENDING' | 'PARTIAL' | 'PAID') || 'PENDING';

    const order = await this.prisma.$transaction(async (tx) => {
      const orderNumber =
        dto.orderNumber || (await this.generateOrderNumber(companyId, tx));

      const createdOrder = await tx.order.create({
        data: {
          orderNumber,
          externalId: dto.externalId,
          orderDate: dto.orderDate ? new Date(dto.orderDate) : new Date(),
          status: 'DRAFT',
          paymentStatus: 'PENDING',
          customerId: dto.customerId,
          billToCustomerId: dto.billToCustomerId,
          siteId: dto.siteId || undefined,
          partnerCustomerId,
          customerName: dto.customerName,
          customerEmail: dto.customerEmail,
          customerPhone: dto.customerPhone,
          deliveryMethod: dto.deliveryMethod || 'none',
          shippingAddress: dto.shippingAddress,
          shippingCity: dto.shippingCity,
          shippingPostalCode: dto.shippingPostalCode,
          receiverName: dto.receiverName,
          receiverPhone: dto.receiverPhone,
          econtOfficeCode: dto.econtOfficeCode,
          econtOfficeName: dto.econtOfficeName,
          speedySiteId: dto.speedySiteId,
          speedyOfficeId: dto.speedyOfficeId,
          speedyOfficeName: dto.speedyOfficeName,
          shipmentWeight: dto.shipmentWeight,
          shipmentPackCount: dto.shipmentPackCount,
          paymentMethod: dto.paymentMethod,
          shippingCost,
          discount: orderDiscount,
          discountPercent,
          subtotal,
          vatAmount,
          total,
          notes: dto.notes,
          currencyId,
          sourceOfferId: dto.sourceOfferId,
          companyId,
          locationId: dto.locationId,
          createdById: userId,
          items: {
            create: itemsData,
          },
        },
        include: ORDER_INCLUDE,
      });

      // Плащания, получени при създаването (в брой на място и т.н.)
      if (dto.payments?.length) {
        for (const p of dto.payments) {
          await tx.payment.create({
            data: {
              orderId: createdOrder.id,
              companyId,
              amount: p.amount,
              method: p.method ?? createdOrder.paymentMethod,
              paidAt: p.paidAt ? new Date(p.paidAt) : new Date(),
              reference: p.reference,
              notes: p.notes,
              currencyId,
              exchangeRate: 1,
              createdById: userId,
            },
          });
        }
        await this.paymentsService.recalculateOrderState(tx, createdOrder.id);
      }

      // Seed payment if integration passed a non-PENDING status
      if (initialPaymentStatus !== 'PENDING') {
        await this.paymentsService.syncPaymentsFromStatus(
          tx,
          companyId,
          createdOrder.id,
          initialPaymentStatus,
          Number(createdOrder.total),
          createdOrder.paymentMethod,
        );
      }

      if (dto.payments?.length || initialPaymentStatus !== 'PENDING') {
        // paidAmount/paymentStatus са преизчислени след include-а
        return tx.order.findUniqueOrThrow({
          where: { id: createdOrder.id },
          include: ORDER_INCLUDE,
        });
      }
      return createdOrder;
    });

    // Warranties are intentionally NOT auto-created at order creation.
    // Most shop orders here are credit-financed and get cancelled when the
    // bank rejects; creating warranties up front means orphaned ACTIVE rows.
    // Warranty issuance moved to the DELIVERED status transition in update().

    // Fire-and-forget push to users whose role has notifyOnNewOrder=true.
    // Gated by Company.pushNotificationsEnabled inside sendToCompany().
    const currencyCode = order.currency?.code || '';
    this.pushNotifications
      .sendToCompany(
        companyId,
        {
          title: 'Нова поръчка',
          body: `${order.orderNumber} — ${order.customerName} (${Number(order.total).toFixed(2)} ${currencyCode})`,
          url: `/dashboard/${companyId}/erp/orders?view=${order.id}`,
          tag: `order-${order.id}`,
        },
        { onlyRolesWith: 'notifyOnNewOrder' },
      )
      .catch(() => {
        // Non-blocking: push delivery failures must not break order creation.
      });

    // Auto-confirm: deduct inventory and set to CONFIRMED
    if (dto.autoConfirm) {
      return this.confirm(companyId, order.id);
    }

    return order;
  }

  /**
   * Where-клауза на списъка. Споделена между findAll, тоталите, бройките по
   * табове и експорта, за да показват едно и също. `withView=false` при
   * броенето на табовете (там изгледът е това, което се брои).
   */
  private buildListWhere(
    companyId: string,
    query: QueryOrdersDto,
    withView = true,
  ): Prisma.OrderWhereInput {
    const {
      search,
      status,
      paymentStatus,
      locationId,
      siteId,
      customerId,
      deliveryMethod,
      dateFrom,
      dateTo,
      view,
    } = query;

    const and: Prisma.OrderWhereInput[] = [];
    if (withView) {
      const v = this.viewWhere(view);
      if (v) and.push(v);
    }
    if (deliveryMethod === 'econt' || deliveryMethod === 'speedy') {
      and.push({ deliveryMethod: { startsWith: deliveryMethod } });
    } else if (deliveryMethod) {
      and.push({ deliveryMethod });
    }

    return {
      companyId,
      ...(status && { status }),
      ...(paymentStatus && { paymentStatus }),
      ...(locationId && { locationId }),
      ...(siteId && { siteId }),
      ...(customerId && { customerId }),
      ...(dateFrom || dateTo
        ? {
            orderDate: {
              ...(dateFrom && { gte: new Date(dateFrom + 'T00:00:00.000Z') }),
              ...(dateTo && { lte: new Date(dateTo + 'T23:59:59.999Z') }),
            },
          }
        : {}),
      ...(search && {
        OR: [
          { orderNumber: { contains: search, mode: 'insensitive' } },
          { customerName: { contains: search, mode: 'insensitive' } },
          { customerEmail: { contains: search, mode: 'insensitive' } },
          { customerPhone: { contains: search, mode: 'insensitive' } },
          // По редовете — „кой купи дървена маса" / по SKU
          {
            items: {
              some: {
                product: {
                  OR: [
                    { name: { contains: search, mode: 'insensitive' } },
                    { sku: { contains: search, mode: 'insensitive' } },
                  ],
                },
              },
            },
          },
          {
            invoices: {
              some: {
                invoiceNumber: { contains: search, mode: 'insensitive' },
              },
            },
          },
        ],
      }),
      ...(and.length && { AND: and }),
    };
  }

  /**
   * Табовете над списъка:
   *  active    — всичко без анулираните и върнатите (първият таб; all = без филтър, за API)
   *  cancelled — само анулираните (вкл. отказани кредити)
   *  returned  — само върнатите (непотърсени пратки)
   *  open    — всичко, което още не е приключило (нито доставено, нито анулирано)
   *  to-ship — потвърдени/в обработка с доставка, за които няма активна товарителница
   *  unpaid  — неплатени/частично платени, без анулираните
   */
  private viewWhere(view?: OrderListView): Prisma.OrderWhereInput | null {
    switch (view) {
      case 'active':
        return { status: { notIn: CLOSED_STATUSES } };
      case 'cancelled':
        return { status: 'CANCELLED' };
      case 'returned':
        return { status: 'RETURNED' };
      case 'open':
        return { status: { notIn: ['DELIVERED', ...CLOSED_STATUSES] } };
      case 'to-ship':
        return {
          status: { in: ['CONFIRMED', 'PROCESSING'] },
          deliveryMethod: { not: 'none' },
          shipments: { none: { status: { not: 'CANCELLED' } } },
        };
      case 'unpaid':
        return {
          paymentStatus: { in: ['PENDING', 'PARTIAL'] },
          status: { notIn: CLOSED_STATUSES },
        };
      default:
        return null;
    }
  }

  /** Бройки за табовете при текущите останали филтри (без самия изглед). */
  async countViews(companyId: string, query: QueryOrdersDto) {
    const base = this.buildListWhere(companyId, query, false);
    const count = (view: OrderListView) =>
      this.prisma.order.count({
        where: { AND: [base, this.viewWhere(view) ?? {}] },
      });
    const [active, open, toShip, unpaid, cancelled, returned, all] =
      await Promise.all([
        count('active'),
        count('open'),
        count('to-ship'),
        count('unpaid'),
        count('cancelled'),
        count('returned'),
        count('all'),
      ]);
    return { active, open, toShip, unpaid, cancelled, returned, all };
  }

  async findAll(companyId: string, query: QueryOrdersDto) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = query;

    const where = this.buildListWhere(companyId, query);

    // Тотали за целия филтриран набор (не само за страницата). Анулираните и
    // върнатите не са оборот и не се дължат — изключваме ги, освен ако
    // потребителят изрично гледа точно тях (статус или таб).
    const lookingAtClosed =
      (query.status && CLOSED_STATUSES.includes(query.status)) ||
      query.view === 'cancelled' ||
      query.view === 'returned';
    const totalsWhere: Prisma.OrderWhereInput = lookingAtClosed
      ? where
      : { AND: [where, { status: { notIn: CLOSED_STATUSES } }] };

    // „Доставена на" подрежда по спешност на фактурата (виж invoicing-state).
    // Редът зависи от сравнение на две колони (фактурирано < общо), което
    // orderBy не може — подреждаме леките редове в паметта и зареждаме
    // пълните данни само за страницата.
    let pageIds: string[] | null = null;
    if (sortBy === 'deliveredAt') {
      const light = await this.prisma.order.findMany({
        where,
        select: {
          id: true,
          status: true,
          deliveredAt: true,
          total: true,
          invoicedAmount: true,
          createdAt: true,
        },
      });
      light.sort((a, b) => compareByInvoicingUrgency(a, b, sortOrder));
      pageIds = light.slice((page - 1) * limit, page * limit).map((o) => o.id);
    }

    const [found, total, sums] = await Promise.all([
      pageIds
        ? this.prisma.order.findMany({
            where: { id: { in: pageIds } },
            include: ORDER_INCLUDE,
          })
        : this.prisma.order.findMany({
            where,
            include: ORDER_INCLUDE,
            // Вторичен ключ — orderDate е ден без час, иначе редът в деня е случаен
            orderBy:
              sortBy === 'createdAt'
                ? { createdAt: sortOrder }
                : [{ [sortBy]: sortOrder }, { createdAt: 'desc' }],
            skip: (page - 1) * limit,
            take: limit,
          }),
      this.prisma.order.count({ where }),
      this.prisma.order.aggregate({
        where: totalsWhere,
        _sum: { total: true, paidAmount: true },
      }),
    ]);
    const sumTotal = Number(sums._sum.total || 0);
    const sumPaid = Number(sums._sum.paidAmount || 0);
    const sumDue = Math.max(0, sumTotal - sumPaid);

    const data = pageIds
      ? pageIds.flatMap((id) => found.filter((o) => o.id === id))
      : found;

    return {
      data: data.map((o) => ({
        ...o,
        deliveryStatus: computeDeliveryStatus(o),
        invoicingState: computeInvoicingState(o),
        invoiceDueAt: o.deliveredAt ? invoiceDueDate(o.deliveredAt) : null,
      })),
      totals: {
        total: Math.round(sumTotal * 100) / 100,
        paid: Math.round(sumPaid * 100) / 100,
        due: Math.round(sumDue * 100) / 100,
      },
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(companyId: string, id: string) {
    const order = await this.prisma.order.findFirst({
      where: { id, companyId },
      include: ORDER_INCLUDE,
    });

    if (!order) {
      throw new NotFoundException(ErrorMessages.orders.notFound);
    }

    return { ...order, deliveryStatus: computeDeliveryStatus(order) };
  }

  // Walk every order in an open state (not CANCELLED / DELIVERED; черновите
  // влизат — продажба без наличност се записва като чернова и иначе не се
  // вижда никъде, че чака стока)
  // and surface each OrderItem whose product is inventory-tracked but
  // hasn't yet had a serial / batch assigned. The frontend tags each row
  // RED / AMBER / GRAY based on stock availability + payment status so
  // the admin sees the queue of "ready to fulfil" sales at a glance.
  async findUnfulfilledItems(
    companyId: string,
    query: QueryUnfulfilledDto = {},
  ) {
    // Само стокови редове без разпределение (услугите нямат склад) —
    // филтрира се в БД, за да не теглим всички редове на отворените поръчки.
    const pendingItemWhere: Prisma.OrderItemWhereInput = {
      inventorySerialId: null,
      inventoryBatchId: null,
      // FIFO изписването пише само batchAllocations (inventoryBatchId остава
      // null) — иначе вече изписани редове излизат като „готови".
      batchAllocations: { none: {} },
      directDelivery: false, // директните редове не чакат наличност
      siteIssueItemId: null, // изписаното към обект вече е излязло от склада
      serviceOrderPartId: null, // taken out by the service request
      product: { type: { not: 'SERVICE' } },
    };
    const orders = await this.prisma.order.findMany({
      where: {
        companyId,
        status: { notIn: ['DELIVERED', ...CLOSED_STATUSES] },
        items: { some: pendingItemWhere },
      },
      orderBy: { orderDate: 'asc' },
      select: {
        id: true,
        orderNumber: true,
        orderDate: true,
        status: true,
        paymentStatus: true,
        total: true,
        paidAmount: true,
        currency: { select: { code: true } },
        customerName: true,
        customerEmail: true,
        locationId: true,
        items: {
          where: pendingItemWhere,
          select: {
            id: true,
            quantity: true,
            unitPrice: true,
            inventorySerialId: true,
            inventoryBatchId: true,
            locationId: true,
            product: {
              select: {
                id: true,
                sku: true,
                name: true,
                type: true,
                trackInventory: true,
              },
            },
          },
        },
      },
    });

    // Collect every product we need to know live stock for.
    const productIds = new Set<string>();
    for (const o of orders) {
      for (const it of o.items) {
        productIds.add(it.product.id);
      }
    }

    // Build a stock map: `productId:locationId` → available units
    // (IN_STOCK + unassigned) и `productId` → общо за фирмата. Изписването
    // при потвърждение гледа локацията на реда (item.locationId ||
    // order.locationId), затова и готовността тук е по локация — иначе ред,
    // който чака в един обект, свети „готов", защото стоката е в друг.
    // Общата сума се ползва само за редове без локация.
    const stockMap = new Map<string, number>();
    const addStock = (
      productId: string,
      locationId: string | null,
      qty: number,
    ) => {
      stockMap.set(productId, (stockMap.get(productId) || 0) + qty);
      if (locationId) {
        const key = `${productId}:${locationId}`;
        stockMap.set(key, (stockMap.get(key) || 0) + qty);
      }
    };
    if (productIds.size > 0) {
      // SERIAL products: count InventorySerial rows with status IN_STOCK
      // and no orderItem assigned.
      const serialCounts = await this.prisma.inventorySerial.groupBy({
        by: ['productId', 'locationId'],
        where: {
          companyId,
          productId: { in: Array.from(productIds) },
          status: 'IN_STOCK',
          internalUse: false,
          orderItems: { none: {} },
        },
        _count: { _all: true },
      });
      for (const r of serialCounts) {
        addStock(r.productId, r.locationId, r._count._all);
      }

      // BATCH / PRODUCT: sum InventoryBatch.quantity (assumes batches are
      // already net of consumed; cortana decrements on order
      // confirmation).
      const batchSums = await this.prisma.inventoryBatch.groupBy({
        by: ['productId', 'locationId'],
        where: {
          companyId,
          productId: { in: Array.from(productIds) },
          quantity: { gt: 0 },
          internalUse: false,
        },
        _sum: { quantity: true },
      });
      for (const r of batchSums) {
        addStock(r.productId, r.locationId, Number(r._sum.quantity || 0));
      }
    }

    // Build one output row per OrderItem that needs allocation.
    const rows: Array<{
      orderId: string;
      orderNumber: string;
      orderDate: string;
      orderStatus: string;
      paymentStatus: string;
      total: number;
      paidAmount: number;
      currency: string | null;
      customerName: string;
      customerEmail: string | null;
      item: {
        id: string;
        productId: string;
        productName: string;
        productSku: string;
        productType: string;
        quantity: number;
        unitPrice: number;
        hasAllocation: boolean;
      };
      stockAvailable: number;
      readiness: 'ready' | 'awaiting-stock' | 'allocated' | 'no-stock-tracked';
    }> = [];

    for (const o of orders) {
      for (const it of o.items) {
        // Услугите нямат склад и не чакат изписване.
        if (it.product.type === 'SERVICE') continue;

        const hasAllocation = Boolean(
          it.inventorySerialId || it.inventoryBatchId,
        );
        const rowLocationId = it.locationId || o.locationId;
        const stockAvailable =
          (rowLocationId
            ? stockMap.get(`${it.product.id}:${rowLocationId}`)
            : stockMap.get(it.product.id)) || 0;

        let readiness:
          'ready' | 'awaiting-stock' | 'allocated' | 'no-stock-tracked';
        if (hasAllocation) {
          readiness = 'allocated';
        } else if (stockAvailable >= Number(it.quantity)) {
          readiness = 'ready';
        } else {
          readiness = 'awaiting-stock';
        }

        // Hide already-allocated rows by default — they're not "unfulfilled".
        if (readiness === 'allocated') continue;

        rows.push({
          orderId: o.id,
          orderNumber: o.orderNumber,
          orderDate: o.orderDate.toISOString(),
          orderStatus: o.status,
          paymentStatus: o.paymentStatus,
          total: Number(o.total),
          paidAmount: Number(o.paidAmount),
          currency: o.currency?.code || null,
          customerName: o.customerName,
          customerEmail: o.customerEmail,
          item: {
            id: it.id,
            productId: it.product.id,
            productName: it.product.name,
            productSku: it.product.sku,
            productType: it.product.type,
            quantity: Number(it.quantity),
            unitPrice: Number(it.unitPrice),
            hasAllocation,
          },
          stockAvailable,
          readiness,
        });
      }
    }

    // Sort: "ready to ship" (red) first, then "awaiting stock" (amber),
    // each sorted by order date ascending (oldest first).
    rows.sort((a, b) => {
      if (a.readiness !== b.readiness) {
        if (a.readiness === 'ready') return -1;
        if (b.readiness === 'ready') return 1;
      }
      return a.orderDate.localeCompare(b.orderDate);
    });

    // Summary е по пълния набор; филтри + страниране само за редовете
    const summary = {
      total: rows.length,
      ready: rows.filter((r) => r.readiness === 'ready').length,
      awaitingStock: rows.filter((r) => r.readiness === 'awaiting-stock')
        .length,
    };

    const { readiness, paymentStatus, page = 1, limit = 50 } = query;
    const tokens = (query.search || '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 5);
    const filtered = rows.filter((r) => {
      if (readiness && r.readiness !== readiness) return false;
      if (paymentStatus && r.paymentStatus !== paymentStatus) return false;
      if (tokens.length > 0) {
        const hay = [
          r.orderNumber,
          r.item.productSku,
          r.item.productName,
          r.customerName,
          r.customerEmail || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!tokens.every((tk) => hay.includes(tk))) return false;
      }
      return true;
    });

    return {
      items: filtered.slice((page - 1) * limit, page * limit),
      summary,
      meta: {
        total: filtered.length,
        page,
        limit,
        totalPages: Math.ceil(filtered.length / limit),
      },
    };
  }

  /**
   * REFUNDED не се задава на ръка — връщането на пари е плащане с
   * отрицателна сума (PaymentsService), а статусът се извежда от него.
   */
  private assertNotManualRefund(status?: string) {
    if (status === 'REFUNDED') {
      throw new BadRequestException(
        'Възстановяването се записва като плащане с отрицателна сума, не като статус',
      );
    }
  }

  async update(
    companyId: string,
    id: string,
    dto: UpdateOrderDto,
    // false = ролята няма erp.directDelivery: може да запази вече съществуващи
    // директни редове (редовете се пресъздават при всяка редакция), но не и
    // да добави директен ред към поръчка, която досега не е имала такива.
    opts: {
      canDirectDelivery?: boolean;
      canSiteIssues?: boolean;
      canPrintGroups?: boolean;
    } = {},
  ) {
    const order = await this.findOne(companyId, id);
    this.assertNotManualRefund(dto.paymentStatus);

    // Print groups: without the permission the groups the sale already has
    // are kept (the form sends them back), but no new ones are made.
    if (opts.canPrintGroups === false && dto.items) {
      const existing = new Set(
        order.items.map((o) => o.printGroup).filter(Boolean),
      );
      for (const it of dto.items) {
        if (it.printGroup && !existing.has(it.printGroup.trim())) {
          it.printGroup = undefined;
        }
      }
    }

    // Същото правило за редовете от „Изписване към обект": без правото се
    // пазят съществуващите, но не се добавят нови.
    if (
      opts.canSiteIssues === false &&
      dto.items?.some(
        (it) =>
          it.siteIssueItemId &&
          !order.items.some((o) => o.siteIssueItemId === it.siteIssueItemId),
      )
    ) {
      throw new ForbiddenException(
        'Нямате право да добавяте материали от изписване към обект',
      );
    }
    // Смяна на обекта без нови редове: материалите от стария обект не могат
    // да останат в продажба за друг обект.
    if (
      !dto.items &&
      dto.siteId !== undefined &&
      (dto.siteId || null) !== order.siteId &&
      order.items.some((it) => it.siteIssueItemId)
    ) {
      throw new BadRequestException(
        'Продажбата съдържа материали, изписани към текущия обект. Махнете ги, преди да смените обекта.',
      );
    }

    if (
      opts.canDirectDelivery === false &&
      dto.items?.some((it) => it.directDelivery) &&
      !order.items.some((it) => it.directDelivery)
    ) {
      throw new ForbiddenException(
        'Нямате право да добавяте редове с директна доставка',
      );
    }

    // Verify a reassigned customer belongs to this company (cross-tenant IDOR).
    // При смяна на клиента преизчисляваме и партньорския snapshot; undefined =
    // клиентът не се пипа → snapshot-ът остава какъвто е бил.
    let partnerCustomerId: string | null | undefined = undefined;
    if (dto.customerId !== undefined) {
      partnerCustomerId = null;
    }
    if (dto.customerId) {
      const customer = await this.prisma.customer.findFirst({
        where: { id: dto.customerId, companyId },
        select: { id: true, isPartner: true, referredById: true },
      });
      if (!customer) {
        throw new NotFoundException('Клиентът не е намерен');
      }
      partnerCustomerId =
        customer.referredById ?? (customer.isPartner ? customer.id : null);
    }

    // Same tenant check for the bill-to customer (получател на фактурата)
    if (dto.billToCustomerId) {
      const billToCustomer = await this.prisma.customer.findFirst({
        where: { id: dto.billToCustomerId, companyId },
        select: { id: true },
      });
      if (!billToCustomer) {
        throw new NotFoundException('Клиентът за фактуриране не е намерен');
      }
    }

    // Same tenant check for the site (обект)
    if (dto.siteId) {
      const site = await this.prisma.site.findFirst({
        where: { id: dto.siteId, companyId },
        select: { id: true },
      });
      if (!site) {
        throw new NotFoundException('Обектът не е намерен');
      }
    }

    // Status change. Правилото е по групи, не по конкретни преходи:
    //   без стока  = DRAFT, PENDING
    //   със стока  = CONFIRMED, PROCESSING, SHIPPED, DELIVERED (изписана при
    //                влизане в групата)
    //   CANCELLED  = стоката е върната; единствен изход е reopen()
    //   RETURNED   = като CANCELLED (стоката се връща), но не е терминален —
    //                може да се отвори наново през нормалния преход
    // „без → със" изписва както confirm(); „със → без" връща както cancel()
    // (и анулира гаранциите, издадени при „Доставена"); вътре в група е само
    // статус. Така потребителят може да сменя статусите свободно и складът
    // винаги отговаря на статуса — без „изчезнали" или фантомни бройки.
    if (dto.status && dto.status !== order.status) {
      if (order.status === 'CANCELLED') {
        throw new BadRequestException(ErrorMessages.orders.cancelledUseReopen);
      }
      if (dto.status === 'CANCELLED' || dto.status === 'RETURNED') {
        return this.cancel(companyId, id, dto.status);
      }
      if (order.status === 'RETURNED') {
        await this.assertSiteLinesStillUnsold(companyId, order);
        await this.assertServicePartsStillFree(companyId, order);
      }

      const fromHeld = STOCK_HELD_STATUSES.includes(order.status);
      const toHeld = STOCK_HELD_STATUSES.includes(dto.status);

      const updated = await this.prisma.$transaction(
        async (tx) => {
          if (!fromHeld && toHeld) {
            for (const item of order.items) {
              const product =
                item.product ??
                (await tx.product.findUnique({
                  where: { id: item.productId },
                }));
              if (!product) continue;
              await this.deductItemStock(tx, companyId, order, item, product);
            }
          } else if (fromHeld && !toHeld) {
            await this.restoreHeldStock(tx, companyId, order);
            await this.warrantiesService.voidWarrantiesForOrder(
              companyId,
              id,
              tx,
            );
          }

          // „Изпратена/Доставена" означава, че стоката физически излиза → всички
          // проследими редове трябва да са изписани преди това: партидните — със
          // stockDeducted, серийните — със закачен сериен номер. Не можеш да
          // доставиш каквото не си извадил от склада. Директните редове не минават
          // през склад — доставчикът ги праща право при клиента. Проверява се след
          // изписването по-горе, за да хване backorder редовете (недостиг).
          if (dto.status === 'SHIPPED' || dto.status === 'DELIVERED') {
            const items = await tx.orderItem.findMany({
              where: { orderId: id },
              include: { product: true },
            });
            const unfulfilled = items.filter(
              (it) =>
                it.product &&
                !it.directDelivery &&
                !it.siteIssueItemId &&
                !it.serviceOrderPartId &&
                it.product.type !== 'SERVICE' &&
                (it.product.type === 'SERIAL'
                  ? !it.inventorySerialId
                  : !it.stockDeducted),
            );
            if (unfulfilled.length > 0) {
              throw new BadRequestException(
                'Поръчката има неизписани редове. Окомплектовайте (изберете партиди/серийни номера), преди да я маркирате като изпратена/доставена.',
              );
            }
          }

          // При преход към SHIPPED/DELIVERED записваме и реалната дата на
          // изпращане/доставка: подадената от модала или момента на прехода.
          // Веднъж попълнена дата не се презаписва автоматично при повторен преход.
          return tx.order.update({
            where: { id },
            data: {
              status: dto.status,
              ...(dto.status === 'SHIPPED' && {
                shippedAt: dto.shippedAt
                  ? new Date(dto.shippedAt)
                  : order.shippedAt || new Date(),
              }),
              ...(dto.status === 'DELIVERED' && {
                ...(dto.shippedAt && { shippedAt: new Date(dto.shippedAt) }),
                deliveredAt: dto.deliveredAt
                  ? new Date(dto.deliveredAt)
                  : order.deliveredAt || new Date(),
              }),
            },
            include: ORDER_INCLUDE,
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      // Дропшип: „Доставена" от продажбата отбелязва и отворените заявки към
      // доставчика със същата дата (не блокира прехода при грешка — логва се).
      if (dto.status === 'DELIVERED' && updated.deliveredAt) {
        try {
          await this.directDeliveries.markDeliveredForOrder(
            companyId,
            id,
            updated.deliveredAt,
          );
        } catch (err) {
          this.logger.warn(
            `Drop-ship receipts of order ${id} not marked delivered: ${(err as Error)?.message}`,
          );
        }
      }

      // Issue warranties on DELIVERED — this is when the customer actually
      // takes possession of the goods, so it's the correct moment to start
      // the warranty clock. createWarrantiesForOrder is idempotent.
      if (dto.status === 'DELIVERED') {
        try {
          await this.warrantiesService.createWarrantiesForOrder(companyId, id);
        } catch {
          // Non-blocking: warranty failure should not block the status flip.
        }
      }

      if (fromHeld !== toHeld) {
        await this.webhookDispatcher.emitOrderChanged(companyId, id);
        // Влизане в „със стока" = потвърждаване → дропшип заявките както при confirm()
        if (toHeld && (await this.syncDirectDeliveries(companyId, id))) {
          return this.prisma.order.findUniqueOrThrow({
            where: { id },
            include: ORDER_INCLUDE,
          });
        }
      }

      return updated;
    }

    // Allow payment status updates for confirmed+ orders.
    // Delegates to PaymentsService so payments history stays authoritative:
    // PAID creates a synthetic payment for the remainder, PENDING wipes auto-generated ones.
    if (order.status === 'DELIVERED') {
      if (dto.paymentStatus) {
        this.assertNotManualRefund(dto.paymentStatus);
        return this.prisma.$transaction(async (tx) => {
          await this.paymentsService.syncPaymentsFromStatus(
            tx,
            companyId,
            id,
            dto.paymentStatus as 'PENDING' | 'PARTIAL' | 'PAID',
            Number(order.total),
            order.paymentMethod,
          );
          return tx.order.findFirst({
            where: { id },
            include: ORDER_INCLUDE,
          });
        });
      }
      throw new BadRequestException(ErrorMessages.orders.deliveredNotEditable);
    }

    // Verify new location if provided
    if (dto.locationId) {
      const location = await this.prisma.location.findFirst({
        where: { id: dto.locationId, companyId },
      });
      if (!location) {
        throw new NotFoundException(ErrorMessages.orders.locationNotFound);
      }
    }

    // If items are provided, recalculate totals and replace items in a transaction
    if (dto.items && dto.items.length > 0) {
      const company = await this.prisma.company.findUnique({
        where: { id: companyId },
      });
      const defaultVatRate = company?.vatNumber ? 20 : 0;

      const uniqueProductIds = [
        ...new Set(dto.items.map((item) => item.productId)),
      ];
      const products = await this.prisma.product.findMany({
        where: { id: { in: uniqueProductIds }, companyId },
      });
      if (products.length !== uniqueProductIds.length) {
        throw new BadRequestException(ErrorMessages.orders.productsNotFound);
      }
      const serviceIds = new Set(
        products.filter((p) => p.type === 'SERVICE').map((p) => p.id),
      );
      if (
        dto.items.some(
          (it) => it.directDelivery && serviceIds.has(it.productId),
        )
      ) {
        throw new BadRequestException(
          ErrorMessages.orders.directDeliveryService,
        );
      }

      const siteIssueLines = await this.resolveSiteIssueLines(
        companyId,
        dto.siteId !== undefined ? dto.siteId : order.siteId,
        dto.items,
        id,
      );
      const servicePartLines = await this.resolveServicePartLines(
        companyId,
        dto.items,
        id,
      );

      const { itemsData, subtotal } = this.calculateItemTotals(
        dto.items,
        products,
        defaultVatRate,
        siteIssueLines,
        servicePartLines,
      );

      const shippingCost = dto.shippingCost ?? Number(order.shippingCost);
      // Ако формата не праща отстъпка, пазим текущата (сума или %)
      const discountInput =
        dto.discount === undefined && dto.discountPercent === undefined
          ? {
              discount: Number(order.discount),
              discountPercent:
                order.discountPercent == null
                  ? null
                  : Number(order.discountPercent),
            }
          : dto;
      const {
        discount: orderDiscount,
        discountPercent,
        vatAmount,
        total,
      } = calculateDocumentTotals(
        itemsData,
        subtotal,
        discountInput,
        shippingCost,
      );

      // Build a quick lookup so the apply step below knows each new item's
      // product type without an extra DB round-trip.
      const productById = new Map(products.map((p) => [p.id, p]));

      // Складът се пипа само ако поръчката реално държи стока (изписана при
      // confirm). Преди confirm stockDeducted е DB default (true) без реално
      // изписване — ако тук връщахме/изписвахме, редакция на чернова щеше да
      // „връща" стока, която не е излизала (фантомна наличност), и да маркира
      // серийни номера като продадени, след което confirm() гърми. Същият
      // критерий като needsRestore в cancel(); при CANCELLED вече е върнато.
      const stockHeld = ['CONFIRMED', 'PROCESSING', 'SHIPPED'].includes(
        order.status,
      );

      const updated = await this.prisma.$transaction(async (tx) => {
        // 1. Revert inventory side effects of items that previously consumed
        //    stock. Mirrors cancel()'s restore logic so update() is reversible.
        //    Without this, replacing an item silently leaves the old serial as
        //    SOLD or the old batch decremented forever.
        for (const oldItem of stockHeld ? order.items : []) {
          if (oldItem.siteIssueItemId) {
            // Ред от изписване към обект: складът не се пипа; серийният
            // номер се връща „на обект", докато новите редове го вземат пак
            await this.releaseSiteSerial(tx, companyId, oldItem);
            continue;
          }
          // Service request part: the request holds the stock, not the sale
          if (oldItem.serviceOrderPartId) continue;
          if (!oldItem.stockDeducted || oldItem.directDelivery) continue;
          const oldProduct = oldItem.product;
          if (!oldProduct || oldProduct.type === 'SERVICE') {
            continue;
          }

          if (oldProduct.type === 'SERIAL' && oldItem.inventorySerialId) {
            await tx.inventorySerial.update({
              where: { id: oldItem.inventorySerialId },
              data: { status: 'IN_STOCK' },
            });
            continue;
          }

          const oldQty = Number(oldItem.quantity);
          // Ново: ако имаме точни разпределения по партиди, връщаме по тях
          // (важно е да стане ПРЕДИ deleteMany, който каскадно ги трие).
          const restoredByAllocations = await this.restoreBatchAllocations(
            tx,
            oldItem.id,
          );
          if (restoredByAllocations) {
            continue;
          }
          if (oldItem.inventoryBatchId) {
            await tx.inventoryBatch.update({
              where: { id: oldItem.inventoryBatchId },
              data: { quantity: { increment: oldQty } },
            });
          } else {
            // FIFO-deducted at confirm time — restore to oldest batch at the
            // item/order location, same fallback cancel() uses.
            const restoreLocationId = oldItem.locationId || order.locationId;
            const batch = await tx.inventoryBatch.findFirst({
              where: {
                companyId,
                productId: oldItem.productId,
                ...(restoreLocationId && { locationId: restoreLocationId }),
              },
              orderBy: { createdAt: 'asc' },
            });
            if (batch) {
              await tx.inventoryBatch.update({
                where: { id: batch.id },
                data: { quantity: { increment: oldQty } },
              });
            }
          }
        }

        // 2. Delete existing items
        await tx.orderItem.deleteMany({
          where: { orderId: id },
        });

        // 3. Update order + recreate items
        const updatedOrder = await tx.order.update({
          where: { id },
          data: {
            ...(dto.orderDate && { orderDate: new Date(dto.orderDate) }),
            ...(dto.customerId !== undefined && {
              customerId: dto.customerId || null,
              partnerCustomerId: partnerCustomerId ?? null,
            }),
            ...(dto.billToCustomerId !== undefined && {
              billToCustomerId: dto.billToCustomerId || null,
            }),
            ...(dto.siteId !== undefined && { siteId: dto.siteId || null }),
            ...(dto.customerName && { customerName: dto.customerName }),
            ...(dto.customerEmail !== undefined && {
              customerEmail: dto.customerEmail,
            }),
            ...(dto.customerPhone !== undefined && {
              customerPhone: dto.customerPhone,
            }),
            ...(dto.deliveryMethod !== undefined && {
              deliveryMethod: dto.deliveryMethod,
            }),
            ...(dto.shippingAddress !== undefined && {
              shippingAddress: dto.shippingAddress,
            }),
            ...(dto.shippingCity !== undefined && {
              shippingCity: dto.shippingCity,
            }),
            ...(dto.shippingPostalCode !== undefined && {
              shippingPostalCode: dto.shippingPostalCode,
            }),
            ...(dto.receiverName !== undefined && {
              receiverName: dto.receiverName,
            }),
            ...(dto.receiverPhone !== undefined && {
              receiverPhone: dto.receiverPhone,
            }),
            ...(dto.econtOfficeCode !== undefined && {
              econtOfficeCode: dto.econtOfficeCode,
            }),
            ...(dto.econtOfficeName !== undefined && {
              econtOfficeName: dto.econtOfficeName,
            }),
            ...(dto.paymentMethod && { paymentMethod: dto.paymentMethod }),
            // paymentStatus НЕ се пише директно — минава през PaymentsService
            // по-долу, за да е консистентен с плащанията
            ...(dto.locationId && { locationId: dto.locationId }),
            ...(dto.notes !== undefined && { notes: dto.notes }),
            shippingCost,
            discount: orderDiscount,
            discountPercent,
            subtotal,
            vatAmount,
            total,
            items: {
              create: itemsData,
            },
          },
          include: ORDER_INCLUDE,
        });

        // Смяна на платежния статус — ВИНАГИ през PaymentsService, за да
        // останат плащанията авторитетни: PAID създава синтетично плащане
        // за остатъка, PENDING трие автоматичните. Директен запис на
        // статуса без плащанията оставя paidAmount разминат (оранжев бар
        // „PENDING с пари") и касовите отчети броят несъществуващи пари.
        if (dto.paymentStatus && dto.paymentStatus !== order.paymentStatus) {
          await this.paymentsService.syncPaymentsFromStatus(
            tx,
            companyId,
            id,
            dto.paymentStatus as 'PENDING' | 'PARTIAL' | 'PAID',
            Number(updatedOrder.total),
            updatedOrder.paymentMethod,
          );
        }

        // 4. Поръчка, която държи стока (потвърдена и нагоре): стъпка 1 върна
        //    старите редове в склада, затова новите се изписват наново по
        //    същите правила като confirm() — сериен номер, конкретна партида
        //    или FEFO/FIFO; при недостиг редът остава backorder. Без това
        //    редовете се пресъздават със stockDeducted=true (DB default) без
        //    реално изписване и всяка следваща редакция „връща" още веднъж
        //    (фантомна наличност). За непотвърдена поръчка не се пипа нищо.
        for (const newItem of stockHeld ? updatedOrder.items : []) {
          const newProduct = productById.get(newItem.productId);
          if (!newProduct) continue;
          await this.deductItemStock(
            tx,
            companyId,
            updatedOrder,
            newItem,
            newProduct,
          );
        }
        // Re-fetch so stockDeducted updates land in the returned payload.
        return tx.order.findFirst({
          where: { id },
          include: ORDER_INCLUDE,
        });
      });
      await this.webhookDispatcher.emitOrderChanged(companyId, id);
      if (stockHeld && (await this.syncDirectDeliveries(companyId, id))) {
        return this.prisma.order.findUniqueOrThrow({
          where: { id },
          include: ORDER_INCLUDE,
        });
      }
      return updated;
    }

    // Update metadata only (no items change)
    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        ...(dto.orderDate && { orderDate: new Date(dto.orderDate) }),
        ...(dto.customerId !== undefined && {
          customerId: dto.customerId || null,
          partnerCustomerId: partnerCustomerId ?? null,
        }),
        ...(dto.billToCustomerId !== undefined && {
          billToCustomerId: dto.billToCustomerId || null,
        }),
        ...(dto.customerName && { customerName: dto.customerName }),
        ...(dto.customerEmail !== undefined && {
          customerEmail: dto.customerEmail,
        }),
        ...(dto.customerPhone !== undefined && {
          customerPhone: dto.customerPhone,
        }),
        ...(dto.deliveryMethod !== undefined && {
          deliveryMethod: dto.deliveryMethod,
        }),
        ...(dto.shippingAddress !== undefined && {
          shippingAddress: dto.shippingAddress,
        }),
        ...(dto.shippingCity !== undefined && {
          shippingCity: dto.shippingCity,
        }),
        ...(dto.shippingPostalCode !== undefined && {
          shippingPostalCode: dto.shippingPostalCode,
        }),
        ...(dto.receiverName !== undefined && {
          receiverName: dto.receiverName,
        }),
        ...(dto.receiverPhone !== undefined && {
          receiverPhone: dto.receiverPhone,
        }),
        ...(dto.econtOfficeCode !== undefined && {
          econtOfficeCode: dto.econtOfficeCode,
        }),
        ...(dto.econtOfficeName !== undefined && {
          econtOfficeName: dto.econtOfficeName,
        }),
        ...(dto.speedySiteId !== undefined && {
          speedySiteId: dto.speedySiteId,
        }),
        ...(dto.speedyOfficeId !== undefined && {
          speedyOfficeId: dto.speedyOfficeId,
        }),
        ...(dto.speedyOfficeName !== undefined && {
          speedyOfficeName: dto.speedyOfficeName,
        }),
        ...(dto.shipmentWeight !== undefined && {
          shipmentWeight: dto.shipmentWeight,
        }),
        ...(dto.shipmentPackCount !== undefined && {
          shipmentPackCount: dto.shipmentPackCount,
        }),
        ...(dto.paymentMethod && { paymentMethod: dto.paymentMethod }),
        // paymentStatus НЕ се пише директно — минава през PaymentsService
        ...(dto.locationId && { locationId: dto.locationId }),
        ...(await this.recalculatedHeaderTotals(order, dto)),
        ...(dto.notes !== undefined && { notes: dto.notes }),
      },
      include: ORDER_INCLUDE,
    });

    // Смяна на платежния статус — през PaymentsService (виж коментара в
    // items клона по-горе): плащанията остават източникът на истината,
    // paidAmount и статусът се преизчисляват заедно.
    let result = updated;
    if (dto.paymentStatus && dto.paymentStatus !== order.paymentStatus) {
      await this.prisma.$transaction(async (tx) => {
        await this.paymentsService.syncPaymentsFromStatus(
          tx,
          companyId,
          id,
          dto.paymentStatus as 'PENDING' | 'PARTIAL' | 'PAID',
          Number(updated.total),
          updated.paymentMethod,
        );
      });
      result =
        (await this.prisma.order.findFirst({
          where: { id, companyId },
          include: ORDER_INCLUDE,
        })) || updated;
    }

    await this.webhookDispatcher.emitOrderChanged(companyId, id);
    return result;
  }

  // Записва от кои партиди (и по колко) е изписан даден ред — за проследимост
  // и за експедиционния лист. Извиква се при всяко изписване на BATCH продукт.
  private async createBatchAllocations(
    tx: Prisma.TransactionClient,
    orderItemId: string,
    allocations: { batchId: string; batchNumber: string; quantity: number }[],
  ) {
    if (allocations.length === 0) return;
    await tx.orderItemBatchAllocation.createMany({
      data: allocations.map((a) => ({
        orderItemId,
        inventoryBatchId: a.batchId,
        batchNumber: a.batchNumber,
        quantity: a.quantity,
      })),
    });
  }

  // Връща наличността точно по записаните разпределения и ги изтрива. Връща
  // true, ако е намерил разпределения (нова логика). За стари поръчки без
  // разпределения връща false и викащият пада към старото възстановяване.
  private async restoreBatchAllocations(
    tx: Prisma.TransactionClient,
    orderItemId: string,
  ): Promise<boolean> {
    const allocations = await tx.orderItemBatchAllocation.findMany({
      where: { orderItemId },
    });
    if (allocations.length === 0) return false;
    for (const alloc of allocations) {
      if (alloc.inventoryBatchId) {
        // updateMany не хвърля, ако партидата вече не съществува (SetNull)
        await tx.inventoryBatch.updateMany({
          where: { id: alloc.inventoryBatchId },
          data: { quantity: { increment: Number(alloc.quantity) } },
        });
      }
    }
    await tx.orderItemBatchAllocation.deleteMany({ where: { orderItemId } });
    return true;
  }

  // Връща плана за окомплектоване: за всеки неизписан партиден ред — наличните
  // партиди (FEFO подредени) + предложено разпределение; за всеки сериен ред
  // без закачен номер — свободните серийни номера за избор. Непроследимите
  // редове се прескачат.
  async getFulfillmentPlan(companyId: string, id: string) {
    const order = await this.findOne(companyId, id);
    const lines: Array<{
      orderItemId: string;
      kind: 'batch' | 'serial';
      productId: string;
      productName: string;
      unit: string;
      quantity: number;
      totalAvailable: number;
      availableBatches: Array<{
        id: string;
        batchNumber: string;
        quantity: number;
        expiryDate: Date | null;
        locationName: string | null;
      }>;
      availableSerials: Array<{
        id: string;
        serialNumber: string;
        locationName: string | null;
      }>;
      suggested: Array<{ inventoryBatchId: string; quantity: number }>;
    }> = [];

    for (const item of order.items) {
      const product = item.product;
      if (
        !product ||
        item.directDelivery ||
        item.siteIssueItemId ||
        item.serviceOrderPartId ||
        product.type === 'SERVICE'
      ) {
        continue;
      }

      // Сериен ред без закачен номер: изисква избор при окомплектоване.
      // Гледаме inventorySerialId, не stockDeducted — интеграционни поръчки
      // може да носят грешен флаг, а липсващият номер е фактът, който тежи.
      if (product.type === 'SERIAL') {
        if (item.inventorySerialId) continue;
        const serialLocId = item.locationId || order.locationId;
        // Върнат/анулиран ред пази номера за история, но номерът е свободен —
        // изключваме само закачените към активни продажби (както findAllSerials).
        const serials = await this.prisma.inventorySerial.findMany({
          where: {
            companyId,
            productId: item.productId,
            status: 'IN_STOCK',
            internalUse: false,
            orderItems: {
              none: { order: { status: { notIn: CLOSED_STATUSES } } },
            },
            ...(serialLocId && { locationId: serialLocId }),
          },
          orderBy: { createdAt: 'asc' },
          include: { location: { select: { name: true } } },
        });
        lines.push({
          orderItemId: item.id,
          kind: 'serial',
          productId: item.productId,
          productName: product.name,
          unit: product.unit,
          quantity: Number(item.quantity),
          totalAvailable: serials.length,
          availableBatches: [],
          availableSerials: serials.map((s) => ({
            id: s.id,
            serialNumber: s.serialNumber,
            locationName: s.location?.name ?? null,
          })),
          suggested: [],
        });
        continue;
      }

      if (item.stockDeducted) continue;

      const locId = item.locationId || order.locationId;
      const batches = await this.prisma.inventoryBatch.findMany({
        where: {
          companyId,
          productId: item.productId,
          quantity: { gt: 0 },
          internalUse: false,
          ...(locId && { locationId: locId }),
        },
        orderBy: [
          { expiryDate: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ],
        include: { location: { select: { name: true } } },
      });

      // FEFO предложение до количеството на реда
      let remaining = Number(item.quantity);
      const suggested: Array<{ inventoryBatchId: string; quantity: number }> =
        [];
      for (const b of batches) {
        if (remaining <= 0) break;
        const take = Math.min(Number(b.quantity), remaining);
        suggested.push({ inventoryBatchId: b.id, quantity: round2(take) });
        remaining -= take;
      }

      lines.push({
        orderItemId: item.id,
        kind: 'batch',
        productId: item.productId,
        productName: product.name,
        unit: product.unit,
        quantity: Number(item.quantity),
        totalAvailable: round2(
          batches.reduce((s, b) => s + Number(b.quantity), 0),
        ),
        availableBatches: batches.map((b) => ({
          id: b.id,
          batchNumber: b.batchNumber,
          quantity: Number(b.quantity),
          expiryDate: b.expiryDate,
          locationName: b.location?.name ?? null,
        })),
        availableSerials: [],
        suggested,
      });
    }

    return { orderId: id, lines };
  }

  // Окомплектоване/изписване: изписва посочените редове от избраните партиди
  // (сумата по ред трябва да е точно количеството) или от избран сериен номер
  // (маркира го SOLD и го закача към реда). Записва разпределенията и маркира
  // редовете като изписани.
  async fulfill(companyId: string, id: string, dto: FulfillOrderDto) {
    const order = await this.findOne(companyId, id);

    const result = await this.prisma.$transaction(async (tx) => {
      for (const lineAlloc of dto.items) {
        const item = order.items.find((i) => i.id === lineAlloc.orderItemId);
        if (!item) {
          throw new BadRequestException('Невалиден ред в поръчката');
        }

        const product = await tx.product.findUnique({
          where: { id: item.productId },
        });
        // Директен ред няма какво да се окомплектова от склад.
        if (
          !product ||
          item.directDelivery ||
          item.siteIssueItemId ||
          item.serviceOrderPartId ||
          product.type === 'SERVICE'
        ) {
          continue;
        }

        // Серийни: закача избрания номер, ако съществува и е свободен.
        // Проверката е по inventorySerialId (не stockDeducted) — виж плана.
        if (product.type === 'SERIAL') {
          if (item.inventorySerialId) continue; // вече е изписан
          if (!lineAlloc.inventorySerialId) {
            throw new BadRequestException(
              `Изберете сериен номер за "${product.name}"`,
            );
          }
          const serial = await tx.inventorySerial.findFirst({
            where: {
              id: lineAlloc.inventorySerialId,
              companyId,
              productId: item.productId,
              internalUse: false,
            },
          });
          if (!serial) {
            throw new BadRequestException(
              ErrorMessages.inventory.serialNotFound,
            );
          }
          if (serial.status !== 'IN_STOCK') {
            throw new BadRequestException(
              `${ErrorMessages.inventory.serialNotInStock}: "${product.name}" - SN: ${serial.serialNumber}`,
            );
          }
          await tx.inventorySerial.update({
            where: { id: serial.id },
            data: { status: 'SOLD' },
          });
          await tx.orderItem.update({
            where: { id: item.id },
            data: { inventorySerialId: serial.id, stockDeducted: true },
          });
          continue;
        }

        if (item.stockDeducted) continue; // вече е изписан

        const sum = lineAlloc.batches.reduce(
          (s, b) => s + Number(b.quantity),
          0,
        );
        if (round2(sum) !== round2(Number(item.quantity))) {
          throw new BadRequestException(
            `Сумата на избраните партиди (${round2(sum)}) трябва да е ${Number(
              item.quantity,
            )} за "${product.name}"`,
          );
        }

        const consumed: {
          batchId: string;
          batchNumber: string;
          quantity: number;
        }[] = [];
        for (const b of lineAlloc.batches) {
          if (Number(b.quantity) <= 0) continue;
          const batch = await tx.inventoryBatch.findFirst({
            where: {
              id: b.inventoryBatchId,
              companyId,
              productId: item.productId,
              internalUse: false,
            },
          });
          if (!batch) {
            throw new BadRequestException(
              `Партидата за "${product.name}" не е намерена`,
            );
          }
          if (Number(batch.quantity) < Number(b.quantity)) {
            throw new BadRequestException(
              `Партида ${batch.batchNumber}: налични ${Number(
                batch.quantity,
              )}, заявени ${Number(b.quantity)}`,
            );
          }
          await tx.inventoryBatch.update({
            where: { id: batch.id },
            data: { quantity: { decrement: Number(b.quantity) } },
          });
          consumed.push({
            batchId: batch.id,
            batchNumber: batch.batchNumber,
            quantity: Number(b.quantity),
          });
        }

        await tx.orderItem.update({
          where: { id: item.id },
          data: { stockDeducted: true },
        });
        await this.createBatchAllocations(tx, item.id, consumed);
      }

      return tx.order.findFirst({ where: { id }, include: ORDER_INCLUDE });
    });

    await this.webhookDispatcher.emitOrderChanged(companyId, id);
    return result;
  }

  /**
   * Дропшип: след потвърждаване/редакция на продажба с директни редове
   * заявката към доставчик се създава/синхронизира в Склад > Доставки.
   * Не спира операцията при грешка — има ръчен бутон като резерва.
   */
  private async syncDirectDeliveries(
    companyId: string,
    orderId: string,
  ): Promise<boolean> {
    try {
      const receipts = await this.directDeliveries.ensureForOrder(
        companyId,
        orderId,
      );
      // null/undefined = продажбата няма директни редове → нищо за презареждане
      return receipts != null;
    } catch (e) {
      this.logger.warn(
        `Дропшип заявка за поръчка ${orderId}: ${(e as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Изписва един ред от склада по правилата на потвърждаването: услуга и
   * директна доставка не пипат склада; сериен продукт продава закачения номер
   * (без номер = backorder); партиден — конкретната партида или FEFO/FIFO при
   * няколко, с разпределения по партиди; при недостиг редът остава backorder
   * (stockDeducted=false) за „Очакват изписване". Общ за confirm() и за
   * редакция на потвърдена поръчка (update), за да изписват еднакво.
   */
  private async deductItemStock(
    tx: Prisma.TransactionClient,
    companyId: string,
    order: { locationId: string | null },
    item: OrderItem,
    product: Product,
  ) {
    // Skip inventory deduction for services
    if (product.type === 'SERVICE') {
      return;
    }

    // Директна доставка: стоката не минава през наш склад — нищо за
    // изписване, редът не е и backorder (не се показва в „Чакащи").
    if (item.directDelivery) {
      await tx.orderItem.update({
        where: { id: item.id },
        data: { stockDeducted: false },
      });
      return;
    }

    // Service request part: the request took it out when the part was added
    // (the serial is already sold) — nothing to deduct, not a backorder.
    if (item.serviceOrderPartId) {
      await tx.orderItem.update({
        where: { id: item.id },
        data: { stockDeducted: false },
      });
      return;
    }

    // Изписано към обект: стоката вече е извън склада — нищо за изписване и
    // не е backorder. Серийният номер минава от „на обект" към „продаден".
    if (item.siteIssueItemId) {
      if (item.inventorySerialId) {
        await tx.inventorySerial.updateMany({
          where: { id: item.inventorySerialId, companyId, status: 'ON_SITE' },
          data: { status: 'SOLD' },
        });
      }
      await tx.orderItem.update({
        where: { id: item.id },
        data: { stockDeducted: false },
      });
      return;
    }

    // Handle SERIAL products
    if (product.type === 'SERIAL') {
      if (!item.inventorySerialId) {
        // Backorder: no serial assigned yet. Leave stockDeducted=false
        // so cancel() won't restore something that was never deducted.
        await tx.orderItem.update({
          where: { id: item.id },
          data: { stockDeducted: false },
        });
        return;
      }

      const serial = await tx.inventorySerial.findFirst({
        where: {
          id: item.inventorySerialId,
          companyId,
          productId: item.productId,
          internalUse: false,
        },
      });

      if (!serial) {
        throw new BadRequestException(ErrorMessages.inventory.serialNotFound);
      }

      if (serial.status !== 'IN_STOCK') {
        throw new BadRequestException(
          `${ErrorMessages.inventory.serialNotInStock}: "${product.name}" - SN: ${serial.serialNumber}`,
        );
      }

      await tx.inventorySerial.update({
        where: { id: item.inventorySerialId },
        data: { status: 'SOLD' },
      });
      await tx.orderItem.update({
        where: { id: item.id },
        data: { stockDeducted: true },
      });

      return;
    }

    const quantity = Number(item.quantity);

    if (item.inventoryBatchId) {
      // Deduct from specific batch using atomic decrement.
      // Scope by companyId + productId so a client can't pass another
      // tenant's batch id and decrement their stock (IDOR).
      const batch = await tx.inventoryBatch.findFirst({
        where: {
          id: item.inventoryBatchId,
          companyId,
          productId: item.productId,
          internalUse: false,
        },
      });

      if (!batch) {
        throw new BadRequestException(
          `Партидата за продукт "${product.name}" не е намерена`,
        );
      }

      if (Number(batch.quantity) < quantity) {
        throw new BadRequestException(
          `${ErrorMessages.inventory.insufficientStock}: "${product.name}" - ` +
            `налични: ${Number(batch.quantity)}, заявени: ${quantity}`,
        );
      }

      await tx.inventoryBatch.update({
        where: { id: item.inventoryBatchId },
        data: { quantity: { decrement: quantity } },
      });
      await tx.orderItem.update({
        where: { id: item.id },
        data: { stockDeducted: true },
      });
      await this.createBatchAllocations(tx, item.id, [
        {
          batchId: batch.id,
          batchNumber: batch.batchNumber,
          quantity,
        },
      ]);
    } else {
      // Auto-deduct using FEFO (first-expired-first-out) — за стоки със
      // срок излиза първо най-скоро изтичащата; без срок → най-старата (FIFO).
      // Prefer item-level locationId, fall back to order-level
      const deductLocationId = item.locationId || order.locationId;
      const batches = await tx.inventoryBatch.findMany({
        where: {
          companyId,
          productId: item.productId,
          quantity: { gt: 0 },
          // Company equipment (assigned to an employee before) is never sold
          internalUse: false,
          ...(deductLocationId && { locationId: deductLocationId }),
        },
        orderBy: [
          { expiryDate: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
        ], // FEFO, после FIFO
      });

      const totalAvailable = batches.reduce(
        (sum, b) => sum + Number(b.quantity),
        0,
      );

      if (totalAvailable < quantity) {
        // Backorder: insufficient stock. Skip deduction; the row stays
        // in "Awaiting fulfilment" until a goods receipt arrives.
        await tx.orderItem.update({
          where: { id: item.id },
          data: { stockDeducted: false },
        });
        return;
      }

      let remaining = quantity;
      const consumed: {
        batchId: string;
        batchNumber: string;
        quantity: number;
      }[] = [];
      for (const batch of batches) {
        if (remaining <= 0) break;

        const batchQty = Number(batch.quantity);
        const deduct = Math.min(batchQty, remaining);

        await tx.inventoryBatch.update({
          where: { id: batch.id },
          data: { quantity: { decrement: deduct } },
        });
        consumed.push({
          batchId: batch.id,
          batchNumber: batch.batchNumber,
          quantity: deduct,
        });

        remaining -= deduct;
      }
      await tx.orderItem.update({
        where: { id: item.id },
        data: { stockDeducted: true },
      });
      await this.createBatchAllocations(tx, item.id, consumed);
    }
  }

  async confirm(companyId: string, id: string) {
    const order = await this.findOne(companyId, id);

    if (order.status === 'CANCELLED') {
      throw new BadRequestException(ErrorMessages.orders.cancelledUseReopen);
    }
    if (order.status === 'CONFIRMED') {
      return order;
    }

    if (!order.items || order.items.length === 0) {
      throw new BadRequestException(
        ErrorMessages.orders.cannotConfirmWithoutItems,
      );
    }

    // Поръчка, която вече държи стока (в обработка/изпратена/доставена), само
    // сменя статуса — складът е изписан при влизането в групата.
    if (STOCK_HELD_STATUSES.includes(order.status)) {
      const back = await this.prisma.order.update({
        where: { id },
        data: { status: 'CONFIRMED' },
        include: ORDER_INCLUDE,
      });
      await this.webhookDispatcher.emitOrderChanged(companyId, id);
      return back;
    }

    // Deduct inventory where possible; items without stock/serial become
    // backorders (stockDeducted=false) and stay listed in the "Awaiting
    // fulfilment" dashboard until stock arrives. The order still becomes
    // CONFIRMED so the user can collect payment and issue invoices.
    const result = await this.prisma.$transaction(
      async (tx) => {
        for (const item of order.items) {
          const product = await tx.product.findUnique({
            where: { id: item.productId },
          });
          if (!product) continue;
          await this.deductItemStock(tx, companyId, order, item, product);
        }

        // Update order status
        return tx.order.update({
          where: { id },
          data: { status: 'CONFIRMED' },
          include: ORDER_INCLUDE,
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    await this.webhookDispatcher.emitOrderChanged(companyId, id);
    // Дропшип заявката се създава след транзакцията → презареждаме, за да я
    // има в отговора (секцията в прегледа на продажбата)
    if (await this.syncDirectDeliveries(companyId, id)) {
      return this.prisma.order.findUniqueOrThrow({
        where: { id },
        include: ORDER_INCLUDE,
      });
    }
    return result;
  }

  // Издава експедиционен лист — маркира поръчката, че листът е изваден.
  // Идемпотентно: издава се само веднъж; повторно "издаване" връща поръчката
  // непроменена (запазва оригиналния момент), а UI-ят просто препечатва PDF-а.
  // Разрешено е във всички статуси на поръчката.
  async issueExpedition(companyId: string, id: string) {
    const order = await this.findOne(companyId, id);
    if (order.expeditionIssuedAt) {
      return order;
    }
    return this.prisma.order.update({
      where: { id },
      data: { expeditionIssuedAt: new Date() },
      include: ORDER_INCLUDE,
    });
  }

  // status = RETURNED: непотърсена/върната пратка — същото за склада и
  // документите, друг статус за историята на клиента.
  async cancel(
    companyId: string,
    id: string,
    status: 'CANCELLED' | 'RETURNED' = 'CANCELLED',
  ) {
    const order = await this.findOne(companyId, id);

    if (order.status === status) {
      throw new BadRequestException(
        status === 'RETURNED'
          ? ErrorMessages.orders.alreadyReturned
          : ErrorMessages.orders.alreadyCancelled,
      );
    }
    if (order.status === 'CANCELLED') {
      throw new BadRequestException(ErrorMessages.orders.cancelledUseReopen);
    }

    // Restore inventory if the order holds stock (deducted when it entered the
    // CONFIRMED+ group). „Доставена" също се анулира — стоката се връща и
    // гаранциите се анулират; физическото връщане е грижа на потребителя.
    const needsRestore = STOCK_HELD_STATUSES.includes(order.status);

    const result = await this.prisma.$transaction(async (tx) => {
      if (needsRestore) {
        await this.restoreHeldStock(tx, companyId, order);
      }

      // Void any warranties this order had issued. After today only DELIVERED
      // orders get warranties, so usually nothing to void; the cascade exists
      // so legacy CONFIRMED-with-warranty orders are also cleaned up the
      // moment they are cancelled.
      await this.warrantiesService.voidWarrantiesForOrder(companyId, id, tx);

      return tx.order.update({
        where: { id },
        data: { status },
        include: ORDER_INCLUDE,
      });
    });
    await this.directDeliveries.cancelUnsentForOrder(companyId, id);
    await this.webhookDispatcher.emitOrderChanged(companyId, id);
    return result;
  }

  // Възстановява грешно анулирана поръчка: CANCELLED → PENDING. Не пипа
  // склада — cancel() вече е върнал количествата, а повторното изписване
  // става по нормалния път при confirm() (с всички проверки за наличност).
  // Гаранциите не се възстановяват (издават се наново при DELIVERED).
  /**
   * Връща в склада всичко, което редовете на поръчката държат (изписано при
   * confirm): серийните номера стават IN_STOCK, партидите се увеличават по
   * записаните разпределения (или по конкретната/най-старата партида, ако
   * няма разпределения) и stockDeducted пада на false. Общ код за cancel() и
   * за връщане на потвърдена поръчка в чернова — за да няма две версии.
   */
  // Сериен номер от ред „изписано към обект": продаден → обратно на обекта
  private async releaseSiteSerial(
    tx: Prisma.TransactionClient,
    companyId: string,
    item: { inventorySerialId: string | null },
  ) {
    if (!item.inventorySerialId) return;
    await tx.inventorySerial.updateMany({
      where: { id: item.inventorySerialId, companyId, status: 'SOLD' },
      data: { status: 'ON_SITE' },
    });
  }

  private async restoreHeldStock(
    tx: Prisma.TransactionClient,
    companyId: string,
    order: { locationId: string | null; items: OrderItem[] },
  ) {
    for (const item of order.items) {
      const product = await tx.product.findUnique({
        where: { id: item.productId },
      });

      // Skip for services or non-tracked products
      if (!product || product.type === 'SERVICE') {
        continue;
      }

      // Ред от изписване към обект: стоката не се връща в склада — остава на
      // обекта (серийният номер пак е „на обект" и може да влезе в нова продажба).
      if (item.siteIssueItemId) {
        await this.releaseSiteSerial(tx, companyId, item);
        continue;
      }

      // Service request part: it stays taken out by the request; removing
      // the part there is what puts it back.
      if (item.serviceOrderPartId) continue;

      // Backorder items never had their stock decremented at confirm — nothing to restore.
      // Direct-delivery items never touch our stock at all.
      if (!item.stockDeducted || item.directDelivery) {
        continue;
      }

      // Restore SERIAL products
      if (product.type === 'SERIAL' && item.inventorySerialId) {
        await tx.inventorySerial.update({
          where: { id: item.inventorySerialId },
          data: { status: 'IN_STOCK' },
        });
        await tx.orderItem.update({
          where: { id: item.id },
          data: { stockDeducted: false },
        });
        continue;
      }

      const quantity = Number(item.quantity);

      // Ново: ако имаме точни разпределения по партиди — връщаме по тях.
      const restoredByAllocations = await this.restoreBatchAllocations(
        tx,
        item.id,
      );
      if (restoredByAllocations) {
        // нищо повече — разпределенията върнаха точните количества
      } else if (item.inventoryBatchId) {
        // Restore to the specific batch using atomic increment
        await tx.inventoryBatch.update({
          where: { id: item.inventoryBatchId },
          data: { quantity: { increment: quantity } },
        });
      } else {
        // If no specific batch, restore to the oldest batch of this product at the item/order location
        const restoreLocationId = item.locationId || order.locationId;
        const batch = await tx.inventoryBatch.findFirst({
          where: {
            companyId,
            productId: item.productId,
            ...(restoreLocationId && { locationId: restoreLocationId }),
          },
          orderBy: { createdAt: 'asc' },
        });

        if (batch) {
          await tx.inventoryBatch.update({
            where: { id: batch.id },
            data: { quantity: { increment: quantity } },
          });
        }
      }
      await tx.orderItem.update({
        where: { id: item.id },
        data: { stockDeducted: false },
      });
    }
  }

  async reopen(companyId: string, id: string) {
    const order = await this.findOne(companyId, id);

    if (order.status !== 'CANCELLED') {
      throw new BadRequestException(
        ErrorMessages.orders.canOnlyReopenCancelled,
      );
    }
    await this.assertSiteLinesStillUnsold(companyId, order);
    await this.assertServicePartsStillFree(companyId, order);

    const result = await this.prisma.order.update({
      where: { id },
      data: { status: 'PENDING' },
      include: ORDER_INCLUDE,
    });
    await this.webhookDispatcher.emitOrderChanged(companyId, id);
    return result;
  }

  async remove(companyId: string, id: string) {
    const order = await this.findOne(companyId, id);

    if (order.status !== 'DRAFT' && order.status !== 'PENDING') {
      throw new BadRequestException(ErrorMessages.orders.canOnlyDeletePending);
    }

    await this.prisma.order.delete({ where: { id } });

    return { message: 'Поръчката е изтрита успешно' };
  }
}

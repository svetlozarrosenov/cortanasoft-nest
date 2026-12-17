import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { Prisma, ServiceOrderStatus, ServicePartSource } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ErrorMessages } from '../common/constants/error-messages';
import { ServiceNumberingService } from './service-numbering.service';
import { ServiceStockService } from './service-stock.service';
import { ServiceAssetsService } from './service-assets.service';
import { UploadsService } from '../uploads/uploads.service';
import { decodeUploadedFileName } from '../common/utils/upload-filename';
import { assertOwned } from '../common/utils/assert-owned';
import { OrdersService } from '../orders/orders.service';
import {
  CreateServiceOrderDto,
  UpdateServiceOrderDto,
  QueryServiceOrdersDto,
  ChangeServiceOrderStatusDto,
  AddServicePartDto,
  UpdateVisitAssetDto,
} from './dto';
import { today } from './service-contracts.schedule';

export const SERVICE_ATTACHMENT_KINDS = [
  'photo_in',
  'photo_out',
  'invoice_supplier',
  'other',
] as const;
export type ServiceAttachmentKind = (typeof SERVICE_ATTACHMENT_KINDS)[number];

const ORDER_INCLUDE = {
  customer: true,
  asset: true,
  technician: {
    select: { id: true, firstName: true, lastName: true, email: true },
  },
  receivedBy: {
    select: { id: true, firstName: true, lastName: true },
  },
  parts: {
    include: {
      product: true,
      inventoryBatch: true,
      inventorySerial: true,
      location: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: 'asc' },
  },
  saleOrder: {
    select: { id: true, orderNumber: true, status: true, total: true },
  },
  // Set when the request is a visit under a maintenance contract
  contractVisit: {
    select: {
      id: true,
      dueMonth: true,
      contract: {
        select: {
          id: true,
          contractNumber: true,
          tasks: true,
          excluded: true,
        },
      },
      assets: {
        select: {
          assetId: true,
          done: true,
          note: true,
          asset: {
            select: {
              id: true,
              name: true,
              assetNumber: true,
              serialNumber: true,
            },
          },
        },
        orderBy: { asset: { name: 'asc' } },
      },
    },
  },
  attachments: {
    include: {
      uploadedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  },
  statusHistory: {
    orderBy: { createdAt: 'desc' },
    include: {
      changedBy: { select: { id: true, firstName: true, lastName: true } },
    },
  },
} as const satisfies Prisma.ServiceOrderInclude;

// Естественият път на заявката (само документация — всеки статус може да
// се смени към всеки, историята пази промените):
// NEW → DIAGNOSING → AWAITING_PARTS → IN_REPAIR → READY → DELIVERED

type SaleLinked = {
  saleOrder: { orderNumber: string; status: string } | null;
};

// A cancelled or returned sale gave the stock back, so it no longer counts.
function hasActiveSale(order: SaleLinked): boolean {
  return (
    !!order.saleOrder &&
    order.saleOrder.status !== 'CANCELLED' &&
    order.saleOrder.status !== 'RETURNED'
  );
}

@Injectable()
export class ServiceOrdersService {
  constructor(
    private prisma: PrismaService,
    private numbering: ServiceNumberingService,
    private stock: ServiceStockService,
    private uploads: UploadsService,
    private ordersService: OrdersService,
    private assets: ServiceAssetsService,
  ) {}

  // ==================== CRUD ====================

  async create(
    companyId: string,
    userId: string | undefined,
    dto: CreateServiceOrderDto,
  ) {
    return this.prisma.$transaction((tx) =>
      this.createInTx(tx, companyId, userId, dto),
    );
  }

  /** For callers that create the request together with records of their own. */
  async createInTx(
    tx: Prisma.TransactionClient,
    companyId: string,
    userId: string | undefined,
    dto: CreateServiceOrderDto,
  ) {
    const customer = await tx.customer.findFirst({
      where: { id: dto.customerId, companyId },
    });
    if (!customer) {
      throw new NotFoundException(ErrorMessages.customers.notFound);
    }

    let assetId = dto.assetId;
    if (assetId) {
      const asset = await tx.serviceAsset.findFirst({
        where: { id: assetId, companyId },
      });
      if (!asset) throw new NotFoundException('Артикулът не е намерен');
    } else if (dto.inventorySerialId) {
      const asset = await this.assets.createFromSale(tx, companyId, {
        inventorySerialId: dto.inventorySerialId,
        customerId: dto.customerId,
      });
      assetId = asset?.id;
    }

    await this.assertTechnician(companyId, dto.technicianId, tx);

    const receivedAt = dto.receivedAt ? new Date(dto.receivedAt) : new Date();
    const warrantyEndAt = await this.resolveWarrantyEndAt(
      tx,
      companyId,
      assetId,
    );

    const orderNumber =
      dto.orderNumber || (await this.numbering.next('order', companyId, tx));

    const order = await tx.serviceOrder.create({
      data: {
        companyId,
        orderNumber,
        priority: dto.priority || 'NORMAL',
        receivedAt,
        promisedAt: dto.promisedAt ? new Date(dto.promisedAt) : null,
        warrantyEndAt,
        customerComplaint: dto.customerComplaint,
        accessories: dto.accessories,
        cosmeticState: dto.cosmeticState,
        declaredFault: dto.declaredFault,
        internalNotes: dto.internalNotes,
        customerId: dto.customerId,
        assetId,
        technicianId: dto.technicianId,
        receivedById: userId,
      },
      include: ORDER_INCLUDE,
    });

    await tx.serviceOrderStatusHistory.create({
      data: {
        serviceOrderId: order.id,
        fromStatus: null,
        toStatus: 'NEW',
        changedById: userId,
        note: 'Заявката е приета',
      },
    });

    return order;
  }

  async findAll(companyId: string, query: QueryServiceOrdersDto) {
    const page = query.page || 1;
    const limit = query.limit || 20;

    const where: Prisma.ServiceOrderWhereInput = { companyId };
    if (query.status) where.status = query.status;
    if (query.priority) where.priority = query.priority;
    if (query.technicianId) where.technicianId = query.technicianId;
    if (query.customerId) where.customerId = query.customerId;
    if (query.assetId) {
      // Its own requests and the contract visits that covered it
      where.AND = [
        {
          OR: [
            { assetId: query.assetId },
            { contractVisit: { assets: { some: { assetId: query.assetId } } } },
          ],
        },
      ];
    }
    if (query.dateFrom || query.dateTo) {
      where.receivedAt = {};
      if (query.dateFrom) where.receivedAt.gte = new Date(query.dateFrom);
      if (query.dateTo) where.receivedAt.lte = new Date(query.dateTo);
    }
    if (query.search) {
      const s = query.search;
      where.OR = [
        { orderNumber: { contains: s, mode: 'insensitive' } },
        { customerComplaint: { contains: s, mode: 'insensitive' } },
        { customer: { companyName: { contains: s, mode: 'insensitive' } } },
        { customer: { lastName: { contains: s, mode: 'insensitive' } } },
        { asset: { serialNumber: { contains: s, mode: 'insensitive' } } },
        { asset: { name: { contains: s, mode: 'insensitive' } } },
      ];
    }

    const sortBy = query.sortBy || 'createdAt';
    const sortOrder = query.sortOrder || 'desc';

    const [data, total] = await Promise.all([
      this.prisma.serviceOrder.findMany({
        where,
        include: {
          customer: true,
          asset: true,
          technician: {
            select: { id: true, firstName: true, lastName: true },
          },
          // Иконите за приемен/предавателен протокол в реда
          acceptanceProtocols: {
            where: { status: { not: 'CANCELLED' } },
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              documentNumber: true,
              status: true,
              serviceKind: true,
            },
          },
          ascertainmentProtocols: {
            where: { status: { not: 'CANCELLED' } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, documentNumber: true, status: true },
          },
          contractVisit: {
            select: { contract: { select: { contractNumber: true } } },
          },
          _count: { select: { parts: true, attachments: true } },
        },
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.serviceOrder.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  async findOne(companyId: string, id: string) {
    const order = await this.prisma.serviceOrder.findFirst({
      where: { id, companyId },
      include: ORDER_INCLUDE,
    });
    if (!order) {
      throw new NotFoundException('Сервизната заявка не е намерена');
    }
    return order;
  }

  async update(companyId: string, id: string, dto: UpdateServiceOrderDto) {
    const existing = await this.findOne(companyId, id);

    if (existing.status === 'DELIVERED' || existing.status === 'CANCELED') {
      throw new BadRequestException('Не може да редактирате приключена заявка');
    }

    if (dto.assetId) {
      const asset = await this.prisma.serviceAsset.findFirst({
        where: { id: dto.assetId, companyId },
      });
      if (!asset) throw new NotFoundException('Артикулът не е намерен');
    }

    await this.assertTechnician(companyId, dto.technicianId);

    // Смяна на артикула → снимката на гаранцията се прави наново
    const warrantyEndAt =
      dto.assetId && dto.assetId !== existing.assetId
        ? await this.resolveWarrantyEndAt(this.prisma, companyId, dto.assetId)
        : undefined;

    return this.prisma.serviceOrder.update({
      where: { id },
      data: {
        ...dto,
        promisedAt: dto.promisedAt ? new Date(dto.promisedAt) : undefined,
        warrantyEndAt,
      },
      include: ORDER_INCLUDE,
    });
  }

  // ==================== Status flow ====================

  async changeStatus(
    companyId: string,
    id: string,
    userId: string | undefined,
    dto: ChangeServiceOrderStatusDto,
  ) {
    const order = await this.findOne(companyId, id);

    if (order.status === dto.status) return order;

    // Без ограничения в преходите (по желание на потребителя): собственикът
    // на сервиза може да върне назад или да отвори отказана заявка; историята
    // на статусите пази кой, кога и защо.

    return this.prisma.$transaction(async (tx) => {
      const data: Prisma.ServiceOrderUpdateInput = { status: dto.status };

      const now = new Date();
      if (dto.status === 'DIAGNOSING' && !order.diagnosedAt) {
        data.diagnosedAt = now;
      }
      if (dto.status === 'READY' && !order.completedAt) {
        data.completedAt = now;
      }
      if (dto.status === 'DELIVERED') {
        // Parts leave the warehouse when they are added. What is left for
        // hand-over are parts added before that rule; a sale created from
        // such a request carries them as ordinary lines and moves the stock
        // itself. Only the first time we enter DELIVERED.
        if (!order.deliveredAt) {
          data.deliveredAt = now;
          if (!hasActiveSale(order)) {
            await this.stock.deductPartsForOrder(tx, id, companyId);
          }
        }
      }

      const updated = await tx.serviceOrder.update({
        where: { id },
        data,
      });

      await tx.serviceOrderStatusHistory.create({
        data: {
          serviceOrderId: id,
          fromStatus: order.status,
          toStatus: dto.status,
          note: dto.note,
          changedById: userId,
        },
      });

      return tx.serviceOrder.findUniqueOrThrow({
        where: { id: updated.id },
        include: ORDER_INCLUDE,
      });
    });
  }

  private assertEditable(order: { status: ServiceOrderStatus }) {
    if (order.status === 'DELIVERED' || order.status === 'CANCELED') {
      throw new BadRequestException(
        'Не може да правите промени по приключена заявка',
      );
    }
  }

  // Once the repair has a sale, the lines live there: changing them here
  // would leave the sale and the stock out of step.
  private assertNoActiveSale(order: SaleLinked) {
    if (hasActiveSale(order)) {
      throw new BadRequestException(
        `Заявката има продажба ${order.saleOrder?.orderNumber}. Промените по частите и услугите се правят в нея.`,
      );
    }
  }

  // ==================== Maintenance visit ====================

  /** Ticks one item of a contract visit, or writes what was found on it. */
  async updateVisitAsset(
    companyId: string,
    id: string,
    assetId: string,
    dto: UpdateVisitAssetDto,
  ) {
    const order = await this.findOne(companyId, id);
    this.assertEditable(order);
    const visit = order.contractVisit;
    if (!visit?.assets.some((row) => row.assetId === assetId)) {
      throw new NotFoundException('Артикулът не е в това посещение');
    }
    await this.prisma.serviceContractVisitAsset.update({
      where: { visitId_assetId: { visitId: visit.id, assetId } },
      data: {
        done: dto.done,
        note: dto.note === undefined ? undefined : dto.note.trim() || null,
      },
    });
    return this.findOne(companyId, id);
  }

  /** The maintenance contract in force for an item, or for any item of a customer. */
  async contractCoverage(
    companyId: string,
    query: { assetId?: string; customerId?: string },
  ) {
    if (!query.assetId && !query.customerId) return null;
    const day = today();
    return this.prisma.serviceContract.findFirst({
      where: {
        companyId,
        status: 'ACTIVE',
        startDate: { lte: day },
        endDate: { gte: day },
        ...(query.assetId
          ? { assets: { some: { assetId: query.assetId } } }
          : { customerId: query.customerId }),
      },
      orderBy: { endDate: 'desc' },
      select: { id: true, contractNumber: true, endDate: true },
    });
  }

  // ==================== Parts ====================

  async addPart(companyId: string, id: string, dto: AddServicePartDto) {
    const order = await this.findOne(companyId, id);
    this.assertEditable(order);
    this.assertNoActiveSale(order);

    const product = await this.prisma.product.findFirst({
      where: { id: dto.productId, companyId },
    });
    if (!product) {
      throw new NotFoundException(ErrorMessages.products.notFound);
    }
    // Партидата и серийният номер трябва да са на фирмата и на този продукт
    await assertOwned(
      this.prisma,
      'inventoryBatch',
      dto.inventoryBatchId,
      companyId,
      { productId: dto.productId },
    );
    if (dto.inventorySerialId) {
      const serial = await this.prisma.inventorySerial.findFirst({
        where: {
          id: dto.inventorySerialId,
          companyId,
          productId: dto.productId,
        },
        select: { id: true },
      });
      if (!serial) {
        throw new NotFoundException('Серийният номер не е намерен');
      }
    }

    const source = dto.source || ServicePartSource.STOCK;
    // The customer's own part costs us nothing and is not charged.
    const fromStock = source === ServicePartSource.STOCK;
    const locationId =
      fromStock && product.type !== 'SERVICE'
        ? await this.resolvePartLocation(companyId, product, dto)
        : null;
    const unitCost = fromStock
      ? await this.resolveUnitCost(companyId, product, dto, locationId)
      : 0;

    // The part leaves the warehouse the moment it goes into the repair; not
    // enough stock rejects the line.
    await this.prisma.$transaction(async (tx) => {
      const part = await tx.serviceOrderPart.create({
        data: {
          serviceOrderId: order.id,
          productId: dto.productId,
          source,
          quantity: dto.quantity,
          unitPrice: fromStock ? (dto.unitPrice ?? product.salePrice) : 0,
          unitCost,
          inventoryBatchId: dto.inventoryBatchId,
          inventorySerialId: dto.inventorySerialId,
          locationId,
        },
      });
      await this.stock.deductPart(tx, part, product, companyId);
    });
    return this.findOne(companyId, id);
  }

  async removePart(companyId: string, id: string, partId: string) {
    const order = await this.findOne(companyId, id);
    this.assertEditable(order);
    this.assertNoActiveSale(order);
    const part = await this.prisma.serviceOrderPart.findUnique({
      where: { id: partId },
    });
    if (!part || part.serviceOrderId !== order.id) {
      throw new NotFoundException('Резервната част не е намерена');
    }
    // Removing the part puts it back in the warehouse
    await this.prisma.$transaction(async (tx) => {
      await this.stock.restorePart(tx, part, companyId);
      await tx.serviceOrderPart.delete({ where: { id: partId } });
    });
    return this.findOne(companyId, id);
  }

  /**
   * Warehouse the part comes from: the chosen serial's or batch's own, the
   * one picked in the form, otherwise the only warehouse that has the
   * product. In stock in several and none picked = the user has to choose.
   */
  private async resolvePartLocation(
    companyId: string,
    product: { id: string; name: string },
    dto: AddServicePartDto,
  ): Promise<string | null> {
    if (dto.inventorySerialId) {
      const serial = await this.prisma.inventorySerial.findFirst({
        where: { id: dto.inventorySerialId, companyId },
        select: { locationId: true },
      });
      return serial?.locationId ?? null;
    }
    if (dto.inventoryBatchId) {
      const batch = await this.prisma.inventoryBatch.findFirst({
        where: { id: dto.inventoryBatchId, companyId },
        select: { locationId: true },
      });
      return batch?.locationId ?? null;
    }
    if (dto.locationId) {
      const location = await this.prisma.location.findFirst({
        where: { id: dto.locationId, companyId },
        select: { id: true },
      });
      if (!location) throw new NotFoundException('Складът не е намерен');
      return location.id;
    }
    const stocked = await this.prisma.inventoryBatch.groupBy({
      by: ['locationId'],
      where: { companyId, productId: product.id, quantity: { gt: 0 } },
    });
    if (stocked.length > 1) {
      throw new BadRequestException(
        `"${product.name}" е наличен в няколко склада. Изберете от кой да се изпише.`,
      );
    }
    return stocked[0]?.locationId ?? null;
  }

  /**
   * Acquisition cost of one unit at the moment the line is added: the serial,
   * the chosen batch, otherwise the batches the stock will be taken from
   * (oldest first, as on hand-over). With no stock or stock received at zero,
   * and for services, the product's last known cost.
   */
  private async resolveUnitCost(
    companyId: string,
    product: {
      id: string;
      type: string;
      purchasePrice: Prisma.Decimal | null;
      lastLandedCost: Prisma.Decimal | null;
    },
    dto: AddServicePartDto,
    locationId: string | null,
  ): Promise<number> {
    const fallback = Number(
      product.lastLandedCost ?? product.purchasePrice ?? 0,
    );
    if (product.type === 'SERVICE') return Number(product.purchasePrice ?? 0);

    if (dto.inventorySerialId) {
      const serial = await this.prisma.inventorySerial.findFirst({
        where: { id: dto.inventorySerialId, companyId },
        select: { unitCost: true },
      });
      return Number(serial?.unitCost) || fallback;
    }
    if (dto.inventoryBatchId) {
      const batch = await this.prisma.inventoryBatch.findFirst({
        where: { id: dto.inventoryBatchId, companyId },
        select: { unitCost: true },
      });
      return Number(batch?.unitCost) || fallback;
    }

    const batches = await this.prisma.inventoryBatch.findMany({
      where: {
        companyId,
        productId: product.id,
        quantity: { gt: 0 },
        ...(locationId && { locationId }),
      },
      orderBy: { createdAt: 'asc' },
      select: { quantity: true, unitCost: true },
    });
    let remaining = dto.quantity;
    let taken = 0;
    let costSum = 0;
    for (const batch of batches) {
      if (remaining <= 0) break;
      const take = Math.min(remaining, Number(batch.quantity));
      costSum += take * Number(batch.unitCost);
      taken += take;
      remaining -= take;
    }
    // Stock received without a price says nothing about the cost
    if (taken <= 0 || costSum <= 0) return fallback;
    return Math.round((costSum / taken) * 10000) / 10000;
  }

  // ==================== Sale ====================

  /**
   * Paid repair: creates a draft sale with the repair's own parts and
   * services at the prices recorded here. The sale is what gets invoiced
   * and paid; the parts stay taken out by the request.
   */
  async createSale(companyId: string, id: string, userId: string) {
    const order = await this.findOne(companyId, id);
    if (order.status === 'CANCELED') {
      throw new BadRequestException('Заявката е отказана');
    }
    if (hasActiveSale(order)) {
      throw new BadRequestException(
        `Заявката вече има продажба ${order.saleOrder?.orderNumber}`,
      );
    }
    const lines = order.parts.filter((p) => p.source === 'STOCK');
    if (lines.length === 0) {
      throw new BadRequestException(
        'Добавете поне една част или услуга, преди да създадете продажба',
      );
    }

    const c = order.customer;
    const customerName =
      c.companyName || `${c.firstName || ''} ${c.lastName || ''}`.trim() || '—';

    const sale = await this.ordersService.create(companyId, userId, {
      customerId: c.id,
      customerName,
      customerEmail: c.email || undefined,
      customerPhone: c.phone || undefined,
      notes: `Сервизна заявка ${order.orderNumber}`,
      items: lines.map((p) =>
        p.stockDeducted
          ? {
              // Already out of the warehouse with the repair: the sale only
              // bills it and never moves the stock.
              productId: p.productId,
              quantity: Number(p.quantity),
              unitPrice: Number(p.unitPrice),
              serviceOrderPartId: p.id,
            }
          : {
              productId: p.productId,
              quantity: Number(p.quantity),
              unitPrice: Number(p.unitPrice),
              inventoryBatchId: p.inventoryBatchId || undefined,
              inventorySerialId: p.inventorySerialId || undefined,
            },
      ),
    });

    await this.prisma.serviceOrder.update({
      where: { id: order.id },
      data: { saleOrderId: sale.id },
    });
    return this.findOne(companyId, id);
  }

  // ==================== Attachments ====================

  // Файлът отива в R2 (частен bucket); клиентът го отваря през
  // GET :id/attachments/:attachmentId/file
  async addAttachment(
    companyId: string,
    id: string,
    userId: string | undefined,
    file: Express.Multer.File,
    kind: ServiceAttachmentKind | undefined,
  ) {
    const order = await this.findOne(companyId, id);
    this.assertEditable(order);
    const { key } = await this.uploads.uploadFile(
      companyId,
      'service-orders',
      file,
    );
    return this.prisma.serviceOrderAttachment.create({
      data: {
        serviceOrderId: order.id,
        fileKey: key,
        fileSize: file.size,
        fileName: decodeUploadedFileName(file.originalname),
        mimeType: file.mimetype,
        kind: kind ?? 'other',
        uploadedById: userId,
      },
    });
  }

  async getAttachmentStream(
    companyId: string,
    id: string,
    attachmentId: string,
  ) {
    const att = await this.prisma.serviceOrderAttachment.findFirst({
      where: {
        id: attachmentId,
        serviceOrderId: id,
        serviceOrder: { companyId },
      },
    });
    if (!att || !att.fileKey) {
      throw new NotFoundException('Прикаченият файл не е намерен');
    }
    const { stream, contentType } = await this.uploads.getFile(att.fileKey);
    return { stream, contentType, fileName: att.fileName };
  }

  async removeAttachment(companyId: string, id: string, attachmentId: string) {
    const order = await this.findOne(companyId, id);
    const att = await this.prisma.serviceOrderAttachment.findUnique({
      where: { id: attachmentId },
    });
    if (!att || att.serviceOrderId !== order.id) {
      throw new NotFoundException('Прикаченият файл не е намерен');
    }
    const deleted = await this.prisma.serviceOrderAttachment.delete({
      where: { id: attachmentId },
    });
    if (att.fileKey) await this.uploads.deleteFile(att.fileKey);
    return deleted;
  }

  // ==================== Helpers ====================

  /**
   * До кога е валидна гаранцията на артикула: първо закачената за него,
   * иначе най-дългата активна гаранция по сериен номер + продукт (както при
   * завеждане от продажба). Статусът EXPIRED/VOIDED не се брои.
   */
  private async resolveWarrantyEndAt(
    tx: Prisma.TransactionClient,
    companyId: string,
    assetId: string | null | undefined,
  ): Promise<Date | null> {
    if (!assetId) return null;
    const asset = await tx.serviceAsset.findFirst({
      where: { id: assetId, companyId },
      include: { warranty: { select: { status: true, endDate: true } } },
    });
    if (!asset) return null;
    if (asset.warranty?.status === 'ACTIVE') return asset.warranty.endDate;
    if (!asset.serialNumber || !asset.productId) return null;
    const bySerial = await tx.issuedWarranty.findFirst({
      where: {
        companyId,
        serialNumber: asset.serialNumber,
        productId: asset.productId,
        status: 'ACTIVE',
      },
      orderBy: { endDate: 'desc' },
      select: { endDate: true },
    });
    return bySerial?.endDate ?? null;
  }

  /**
   * Техникът трябва да е потребител на същата фирма (служител с или без
   * достъп). Без проверката API-то приема произволен userId от друг наемател.
   */
  private async assertTechnician(
    companyId: string,
    technicianId: string | null | undefined,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    if (!technicianId) return;
    const membership = await tx.userCompany.findFirst({
      where: { companyId, userId: technicianId },
      select: { id: true },
    });
    if (!membership) {
      throw new NotFoundException(ErrorMessages.employees.notFound);
    }
  }
}

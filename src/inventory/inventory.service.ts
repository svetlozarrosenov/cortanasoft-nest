import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  QueryInventoryDto,
  QueryStockLevelsDto,
  UpdateInventoryBatchDto,
  UpdateInventorySerialDto,
} from './dto';
import { Prisma } from '@prisma/client';
import { buildTokenSearch } from '../common/utils/search-tokens';
import { ErrorMessages } from '../common/constants/error-messages';

@Injectable()
export class InventoryService {
  constructor(private prisma: PrismaService) {}

  async findAll(companyId: string, query: QueryInventoryDto) {
    const {
      search,
      productId,
      locationId,
      storageZoneId,
      goodsReceiptId,
      expiryDateFrom,
      expiryDateTo,
      productType,
      hasStock,
      expiringSoon,
      page = 1,
      limit = 20,
      sortBy = 'createdAt',
      sortOrder = 'desc',
      forSale,
    } = query;

    // Calculate date for "expiring soon" (next 30 days)
    const expiringSoonDate = new Date();
    expiringSoonDate.setDate(expiringSoonDate.getDate() + 30);

    const where: Prisma.InventoryBatchWhereInput = {
      companyId,
      ...(productId && { productId }),
      ...(forSale && { internalUse: false }),
      ...(locationId && { locationId }),
      ...(storageZoneId && { storageZoneId }),
      ...(productType && { product: { type: productType as any } }),
      ...(goodsReceiptId && {
        goodsReceiptItem: {
          goodsReceiptId: goodsReceiptId,
        },
      }),
      ...(hasStock === true && { quantity: { gt: 0 } }),
      ...(hasStock === false && { quantity: { lte: 0 } }),
      ...((expiringSoon || expiryDateFrom || expiryDateTo) && {
        expiryDate: {
          ...(expiringSoon && !expiryDateFrom && { gte: new Date() }),
          ...(expiringSoon && !expiryDateTo && { lte: expiringSoonDate }),
          ...(expiryDateFrom && { gte: new Date(expiryDateFrom) }),
          ...(expiryDateTo && { lte: new Date(expiryDateTo) }),
        },
      }),
      ...(search && {
        OR: [
          { batchNumber: { contains: search, mode: 'insensitive' } },
          { product: { name: { contains: search, mode: 'insensitive' } } },
          { product: { sku: { contains: search, mode: 'insensitive' } } },
        ],
      }),
    };

    // Handle custom sorting
    let orderBy: Prisma.InventoryBatchOrderByWithRelationInput = {};
    if (sortBy === 'productName') {
      orderBy = { product: { name: sortOrder } };
    } else {
      orderBy = { [sortBy]: sortOrder };
    }

    const [data, total] = await Promise.all([
      this.prisma.inventoryBatch.findMany({
        where,
        include: {
          product: {
            select: {
              id: true,
              sku: true,
              name: true,
              unit: true,
              type: true,
            },
          },
          location: {
            select: {
              id: true,
              code: true,
              name: true,
              type: true,
            },
          },
          storageZone: {
            select: {
              id: true,
              code: true,
              name: true,
            },
          },
          goodsReceiptItem: {
            select: {
              id: true,
              quantity: true,
              unitPrice: true,
              goodsReceipt: {
                select: {
                  id: true,
                  receiptNumber: true,
                  receiptDate: true,
                  status: true,
                  supplier: {
                    select: {
                      id: true,
                      name: true,
                    },
                  },
                },
              },
            },
          },
          productionOrder: {
            select: { id: true, orderNumber: true, title: true },
          },
        },
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.inventoryBatch.count({ where }),
    ]);

    // Стойност на наличността по филтъра (всички страници): Σ количество ×
    // себестойност. Празните партиди дават 0 сами по себе си.
    const valueRows = await this.prisma.inventoryBatch.findMany({
      where,
      select: { quantity: true, unitCost: true },
    });
    const totalValue =
      Math.round(
        valueRows.reduce(
          (s, b) => s + Number(b.quantity) * Number(b.unitCost),
          0,
        ) * 100,
      ) / 100;

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        totalValue,
      },
    };
  }

  async findOne(companyId: string, id: string) {
    const batch = await this.prisma.inventoryBatch.findFirst({
      where: { id, companyId },
      include: {
        product: {
          select: {
            id: true,
            sku: true,
            name: true,
            unit: true,
            type: true,
            category: {
              select: { id: true, name: true },
            },
          },
        },
        location: {
          select: {
            id: true,
            code: true,
            name: true,
            type: true,
          },
        },
        storageZone: {
          select: {
            id: true,
            code: true,
            name: true,
          },
        },
        goodsReceiptItem: {
          select: {
            id: true,
            quantity: true,
            unitPrice: true,
            vatRate: true,
            goodsReceipt: {
              select: {
                id: true,
                receiptNumber: true,
                receiptDate: true,
                deliveredAt: true,
                status: true,
                invoiceNumber: true,
                invoiceDate: true,
                supplier: {
                  select: {
                    id: true,
                    name: true,
                    eik: true,
                  },
                },
              },
            },
          },
        },
        productionOrder: {
          select: {
            id: true,
            orderNumber: true,
            title: true,
            status: true,
            plannedStartDate: true,
            plannedEndDate: true,
            actualStartDate: true,
            actualEndDate: true,
            bom: { select: { name: true } },
            consumptions: {
              select: {
                id: true,
                quantity: true,
                unitCost: true,
                sourceBatchNumber: true,
                product: {
                  select: { id: true, name: true, sku: true, unit: true },
                },
              },
              orderBy: { createdAt: 'asc' as const },
            },
          },
        },
        // Паспорт: ВСИЧКИ производства, излели в партидата (вкл. доливания).
        // batch.productionOrder по-горе остава за съвместимост — сочи първото.
        filledByOrders: {
          select: {
            id: true,
            orderNumber: true,
            title: true,
            status: true,
            quantity: true,
            actualStartDate: true,
            actualEndDate: true,
            bom: { select: { name: true } },
            consumptions: {
              select: {
                id: true,
                quantity: true,
                unitCost: true,
                sourceBatchNumber: true,
                product: {
                  select: { id: true, name: true, sku: true, unit: true },
                },
              },
              orderBy: { createdAt: 'asc' as const },
            },
          },
          orderBy: { actualEndDate: 'asc' as const },
        },
      },
    });

    if (!batch) {
      throw new NotFoundException(ErrorMessages.inventory.batchNotFound);
    }

    return batch;
  }

  async update(companyId: string, id: string, dto: UpdateInventoryBatchDto) {
    const batch = await this.findOne(companyId, id);

    // Verify storage zone if provided
    if (dto.storageZoneId) {
      const zone = await this.prisma.storageZone.findFirst({
        where: { id: dto.storageZoneId, locationId: batch.locationId },
      });
      if (!zone) {
        throw new BadRequestException(
          ErrorMessages.inventory.storageZoneNotFound,
        );
      }
    }

    return this.prisma.inventoryBatch.update({
      where: { id },
      data: {
        ...(dto.notes !== undefined && { notes: dto.notes }),
        ...(dto.expiryDate !== undefined && {
          expiryDate: dto.expiryDate ? new Date(dto.expiryDate) : null,
        }),
        ...(dto.manufacturingDate !== undefined && {
          manufacturingDate: dto.manufacturingDate
            ? new Date(dto.manufacturingDate)
            : null,
        }),
        ...(dto.storageZoneId !== undefined && {
          storageZoneId: dto.storageZoneId || null,
        }),
      },
      include: {
        product: {
          select: {
            id: true,
            sku: true,
            name: true,
            unit: true,
            type: true,
          },
        },
        location: {
          select: {
            id: true,
            code: true,
            name: true,
            type: true,
          },
        },
        storageZone: {
          select: {
            id: true,
            code: true,
            name: true,
          },
        },
      },
    });
  }

  async findOneSerial(companyId: string, id: string) {
    const serial = await this.prisma.inventorySerial.findFirst({
      where: { id, companyId },
      include: {
        product: {
          select: {
            id: true,
            sku: true,
            name: true,
            unit: true,
            type: true,
          },
        },
        location: {
          select: { id: true, code: true, name: true },
        },
        storageZone: {
          select: { id: true, code: true, name: true },
        },
      },
    });

    if (!serial) {
      throw new NotFoundException(ErrorMessages.inventory.serialNotFound);
    }

    return serial;
  }

  async updateSerial(
    companyId: string,
    id: string,
    dto: UpdateInventorySerialDto,
  ) {
    const serial = await this.findOneSerial(companyId, id);

    // Verify storage zone if provided
    if (dto.storageZoneId) {
      const zone = await this.prisma.storageZone.findFirst({
        where: { id: dto.storageZoneId, locationId: serial.locationId },
      });
      if (!zone) {
        throw new BadRequestException(
          ErrorMessages.inventory.storageZoneNotFound,
        );
      }
    }

    // If changing serial number, only allow when IN_STOCK and check uniqueness
    if (dto.serialNumber && dto.serialNumber !== serial.serialNumber) {
      if (serial.status !== 'IN_STOCK') {
        throw new BadRequestException(
          'Може да променяте серийния номер само когато е наличен на склад',
        );
      }

      const existing = await this.prisma.inventorySerial.findFirst({
        where: {
          companyId,
          productId: serial.productId,
          serialNumber: dto.serialNumber,
          id: { not: id },
        },
      });
      if (existing) {
        throw new BadRequestException(
          ErrorMessages.inventory.serialDuplicate(dto.serialNumber),
        );
      }
    }

    return this.prisma.inventorySerial.update({
      where: { id },
      data: {
        ...(dto.serialNumber !== undefined && {
          serialNumber: dto.serialNumber,
        }),
        ...(dto.notes !== undefined && { notes: dto.notes }),
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.storageZoneId !== undefined && {
          storageZoneId: dto.storageZoneId || null,
        }),
      },
      include: {
        product: {
          select: {
            id: true,
            sku: true,
            name: true,
            unit: true,
            type: true,
          },
        },
        location: {
          select: { id: true, code: true, name: true },
        },
        storageZone: {
          select: { id: true, code: true, name: true },
        },
      },
    });
  }

  async getStockLevels(companyId: string, query: QueryStockLevelsDto) {
    const {
      search,
      type,
      locationId,
      categoryId,
      hasStock,
      allLocations,
      belowMinStock,
      page = 1,
      limit = 20,
      forSale,
      stockOnly,
    } = query;
    // Партиите/серийните се ограничават до склада в заявката, освен ако
    // се иска разбивка по всички складове (броят за склада се смята по-долу)
    const scopeToLocation =
      locationId && !allLocations ? locationId : undefined;

    // Build product filter
    const productWhere: Prisma.ProductWhereInput = {
      companyId,
      ...(type
        ? { type }
        : stockOnly
          ? { type: { not: 'SERVICE' as const } }
          : {}),
      ...(categoryId && { categoryId }),
      // Всяка дума от търсенето трябва да съвпадне в име/SKU/баркод/категория
      ...buildTokenSearch<Prisma.ProductWhereInput>(search, [
        'name',
        'sku',
        'barcode',
        (f) => ({ category: { name: f } }),
      ]),
    };

    // When hasStock or belowMinStock filters are active, we need to fetch ALL products
    // and filter in-memory BEFORE applying pagination, to get correct results and counts.
    const needsInMemoryFilter = hasStock !== undefined || belowMinStock;

    // Get products with inventory aggregation
    const products = await this.prisma.product.findMany({
      where: productWhere,
      select: {
        id: true,
        sku: true,
        name: true,
        barcode: true,
        unit: true,
        minStock: true,
        type: true,
        courierProvider: true,
        salePrice: true,
        vatRate: true,
        weight: true,
        dimensionsL: true,
        dimensionsW: true,
        dimensionsH: true,
        lastLandedCost: true,
        lastLandedCostAt: true,
        category: {
          select: { id: true, name: true },
        },
        inventoryBatches: {
          where: {
            ...(forSale && { internalUse: false }),
            ...(scopeToLocation && { locationId: scopeToLocation }),
          },
          select: {
            id: true,
            quantity: true,
            unitCost: true,
            locationId: true,
            location: {
              select: {
                id: true,
                code: true,
                name: true,
              },
            },
          },
        },
        inventorySerials: {
          where: {
            status: 'IN_STOCK',
            ...(forSale && { internalUse: false }),
            ...(scopeToLocation && { locationId: scopeToLocation }),
          },
          select: {
            id: true,
            unitCost: true,
            locationId: true,
            location: {
              select: {
                id: true,
                code: true,
                name: true,
              },
            },
          },
        },
      },
      // Only apply DB-level pagination when no in-memory filters are needed
      ...(!needsInMemoryFilter && {
        skip: (page - 1) * limit,
        take: limit,
      }),
      orderBy: { name: 'asc' },
    });

    // Calculate stock levels
    const stockLevels = products.map((product) => {
      const locationMap = new Map<
        string,
        { location: any; quantity: number }
      >();

      let totalQuantity: number;
      // Стойност на наличността на продукта (Σ количество × себестойност) и
      // средна претеглена себестойност — за обикновени продукти това е
      // мястото, където се вижда доставната стойност след заприходяване
      let stockValue = 0;

      // Наличност/стойност за заявения склад; разбивката по-долу обхожда всичко
      const scopedSerials =
        locationId && allLocations
          ? product.inventorySerials.filter((s) => s.locationId === locationId)
          : product.inventorySerials;
      const scopedBatches =
        locationId && allLocations
          ? product.inventoryBatches.filter((b) => b.locationId === locationId)
          : product.inventoryBatches;

      if (product.type === 'SERIAL') {
        // For SERIAL products: count InventorySerial records with IN_STOCK status
        totalQuantity = scopedSerials.length;
        stockValue = scopedSerials.reduce(
          (sum, s) => sum + Number(s.unitCost),
          0,
        );

        for (const serial of product.inventorySerials) {
          const existing = locationMap.get(serial.locationId);
          if (existing) {
            existing.quantity += 1;
          } else {
            locationMap.set(serial.locationId, {
              location: serial.location,
              quantity: 1,
            });
          }
        }
      } else {
        // For PRODUCT, BATCH — sum batch quantities
        totalQuantity = scopedBatches.reduce(
          (sum, batch) => sum + Number(batch.quantity),
          0,
        );
        stockValue = scopedBatches.reduce(
          (sum, batch) => sum + Number(batch.quantity) * Number(batch.unitCost),
          0,
        );

        for (const batch of product.inventoryBatches) {
          const existing = locationMap.get(batch.locationId);
          if (existing) {
            existing.quantity += Number(batch.quantity);
          } else {
            locationMap.set(batch.locationId, {
              location: batch.location,
              quantity: Number(batch.quantity),
            });
          }
        }
      }

      return {
        productId: product.id,
        product: {
          id: product.id,
          sku: product.sku,
          name: product.name,
          barcode: product.barcode,
          unit: product.unit,
          minStock: product.minStock,
          type: product.type,
          courierProvider: product.courierProvider,
          salePrice: product.salePrice,
          vatRate: product.vatRate,
          weight: product.weight,
          dimensionsL: product.dimensionsL,
          dimensionsW: product.dimensionsW,
          dimensionsH: product.dimensionsH,
          category: product.category,
          // Последна доставна стойност — до средната показва посоката на цените
          lastLandedCost: product.lastLandedCost,
          lastLandedCostAt: product.lastLandedCostAt,
        },
        totalQuantity,
        minStock: product.minStock ? Number(product.minStock) : null,
        isBelowMinStock: product.minStock
          ? totalQuantity < Number(product.minStock)
          : false,
        locationBreakdown: Array.from(locationMap.values()),
        batchCount:
          product.type === 'SERIAL'
            ? scopedSerials.length
            : scopedBatches.length,
        stockValue: Math.round(stockValue * 100) / 100,
        avgUnitCost:
          totalQuantity > 0
            ? Math.round((stockValue / totalQuantity) * 100) / 100
            : null,
      };
    });

    // Apply in-memory filters
    let filtered = stockLevels;
    if (hasStock === true) {
      filtered = filtered.filter((s) => s.totalQuantity > 0);
    } else if (hasStock === false) {
      filtered = filtered.filter((s) => s.totalQuantity <= 0);
    }
    if (belowMinStock) {
      filtered = filtered.filter((s) => s.isBelowMinStock);
    }

    // When in-memory filtering is active, apply pagination after filtering
    const total = needsInMemoryFilter
      ? filtered.length
      : await this.prisma.product.count({ where: productWhere });

    const paginatedData = needsInMemoryFilter
      ? filtered.slice((page - 1) * limit, page * limit)
      : filtered;

    // Обща стойност на наличността по филтъра за продукти/локация, независимо
    // от страницата: партиди (qty × себестойност) + серийни номера в склада
    const [batchRows, serialAgg] = await Promise.all([
      this.prisma.inventoryBatch.findMany({
        where: {
          companyId,
          product: productWhere,
          ...(locationId && { locationId }),
        },
        select: { quantity: true, unitCost: true },
      }),
      this.prisma.inventorySerial.aggregate({
        where: {
          companyId,
          status: 'IN_STOCK',
          product: productWhere,
          ...(locationId && { locationId }),
        },
        _sum: { unitCost: true },
      }),
    ]);
    const totalValue =
      Math.round(
        (batchRows.reduce(
          (sum, b) => sum + Number(b.quantity) * Number(b.unitCost),
          0,
        ) +
          Number(serialAgg._sum.unitCost || 0)) *
          100,
      ) / 100;

    return {
      data: paginatedData,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        totalValue,
      },
    };
  }

  async findAllSerials(
    companyId: string,
    params: {
      productId?: string;
      locationId?: string;
      status?: string;
      search?: string;
      forSale?: boolean;
      page?: number;
      limit?: number;
    },
  ) {
    const {
      productId,
      locationId,
      status,
      search,
      forSale,
      page = 1,
      limit = 20,
    } = params;

    const where: Prisma.InventorySerialWhereInput = {
      companyId,
      ...(productId && { productId }),
      ...(locationId && { locationId }),
      ...(status && { status: status as any }),
      ...(forSale && { internalUse: false }),
      ...(search && {
        OR: [
          { serialNumber: { contains: search, mode: 'insensitive' } },
          {
            product: {
              name: { contains: search, mode: 'insensitive' },
            },
          },
          {
            product: {
              sku: { contains: search, mode: 'insensitive' },
            },
          },
        ],
      }),
    };

    const [data, total] = await Promise.all([
      this.prisma.inventorySerial.findMany({
        where,
        include: {
          product: {
            select: {
              id: true,
              sku: true,
              name: true,
              unit: true,
              type: true,
            },
          },
          location: {
            select: { id: true, code: true, name: true },
          },
          goodsReceiptItem: {
            select: {
              id: true,
              goodsReceipt: {
                select: {
                  id: true,
                  receiptNumber: true,
                  receiptDate: true,
                  status: true,
                },
              },
            },
          },
          // Проследяемост: към коя продажба/клиент е отишъл серийният номер
          orderItems: {
            where: { order: { status: { notIn: ['CANCELLED', 'RETURNED'] } } },
            select: {
              order: {
                select: {
                  id: true,
                  orderNumber: true,
                  customerName: true,
                  orderDate: true,
                },
              },
            },
            take: 1,
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.inventorySerial.count({ where }),
    ]);

    // Стойност на наличността: само серийните номера, които са в склада
    const valueAgg = await this.prisma.inventorySerial.aggregate({
      where: { ...where, status: 'IN_STOCK' },
      _sum: { unitCost: true },
    });
    const totalValue =
      Math.round(Number(valueAgg._sum.unitCost || 0) * 100) / 100;

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        totalValue,
      },
    };
  }

  async getByLocation(
    companyId: string,
    locationId: string,
    query: QueryInventoryDto,
  ) {
    // Verify location exists
    const location = await this.prisma.location.findFirst({
      where: { id: locationId, companyId },
    });
    if (!location) {
      throw new NotFoundException(ErrorMessages.inventory.locationNotFound);
    }

    return this.findAll(companyId, { ...query, locationId });
  }

  async getByProduct(
    companyId: string,
    productId: string,
    query: QueryInventoryDto,
  ) {
    // Verify product exists
    const product = await this.prisma.product.findFirst({
      where: { id: productId, companyId },
    });
    if (!product) {
      throw new NotFoundException(ErrorMessages.inventory.productNotFound);
    }

    return this.findAll(companyId, { ...query, productId });
  }

  async getByGoodsReceipt(companyId: string, goodsReceiptId: string) {
    // Verify goods receipt exists
    const receipt = await this.prisma.goodsReceipt.findFirst({
      where: { id: goodsReceiptId, companyId },
    });
    if (!receipt) {
      throw new NotFoundException(ErrorMessages.inventory.goodsReceiptNotFound);
    }

    return this.findAll(companyId, { goodsReceiptId, limit: 100 });
  }
}

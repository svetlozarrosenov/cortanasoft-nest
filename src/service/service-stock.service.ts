import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, Product, ServiceOrderPart } from '@prisma/client';

interface BatchAllocation {
  batchId: string;
  quantity: number;
}

@Injectable()
export class ServiceStockService {
  /**
   * Takes one part out of the warehouse and records where it came from, so
   * restorePart can put it back. Called when the part is added to the request.
   * Services and the customer's own parts never touch the stock.
   * SERIAL -> the serial becomes SOLD; otherwise the chosen batch or the
   * oldest batches first.
   */
  async deductPart(
    tx: Prisma.TransactionClient,
    part: ServiceOrderPart,
    product: Product,
    companyId: string,
  ) {
    if (
      part.source !== 'STOCK' ||
      part.stockDeducted ||
      product.type === 'SERVICE'
    ) {
      return;
    }

    if (product.type === 'SERIAL') {
      if (!part.inventorySerialId) {
        throw new BadRequestException(
          `За "${product.name}" изберете сериен номер`,
        );
      }
      const serial = await tx.inventorySerial.findFirst({
        where: {
          id: part.inventorySerialId,
          companyId,
          productId: part.productId,
        },
      });
      if (!serial) {
        throw new BadRequestException(
          `Серийният номер за "${product.name}" не е намерен`,
        );
      }
      if (serial.status !== 'IN_STOCK') {
        throw new BadRequestException(
          `Серийният номер ${serial.serialNumber} вече не е наличен`,
        );
      }
      await tx.inventorySerial.update({
        where: { id: serial.id },
        data: { status: 'SOLD' },
      });
      await tx.serviceOrderPart.update({
        where: { id: part.id },
        data: { stockDeducted: true },
      });
      return;
    }

    const quantity = Number(part.quantity);
    const allocations: BatchAllocation[] = [];

    if (part.inventoryBatchId) {
      const batch = await tx.inventoryBatch.findFirst({
        where: {
          id: part.inventoryBatchId,
          companyId,
          productId: part.productId,
        },
      });
      if (!batch) {
        throw new BadRequestException(
          `Партидата за "${product.name}" не е намерена`,
        );
      }
      if (Number(batch.quantity) < quantity) {
        throw new BadRequestException(
          `Недостатъчна наличност за "${product.name}" — ${Number(batch.quantity)} налични, ${quantity} необходими`,
        );
      }
      await tx.inventoryBatch.update({
        where: { id: batch.id },
        data: { quantity: { decrement: quantity } },
      });
      allocations.push({ batchId: batch.id, quantity });
    } else {
      // Oldest batches first
      const batches = await tx.inventoryBatch.findMany({
        where: {
          companyId,
          productId: part.productId,
          quantity: { gt: 0 },
          ...(part.locationId && { locationId: part.locationId }),
        },
        orderBy: { createdAt: 'asc' },
      });
      const totalAvailable = batches.reduce(
        (sum, b) => sum + Number(b.quantity),
        0,
      );
      if (totalAvailable < quantity) {
        throw new BadRequestException(
          `Недостатъчна наличност за "${product.name}" — ${totalAvailable} налични, ${quantity} необходими`,
        );
      }
      let remaining = quantity;
      for (const batch of batches) {
        if (remaining <= 0) break;
        const take = Math.min(remaining, Number(batch.quantity));
        await tx.inventoryBatch.update({
          where: { id: batch.id },
          data: { quantity: { decrement: take } },
        });
        allocations.push({ batchId: batch.id, quantity: take });
        remaining -= take;
      }
    }

    await tx.serviceOrderPart.update({
      where: { id: part.id },
      data: {
        stockDeducted: true,
        batchAllocations: allocations as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * Puts a part back in the warehouse: the serial is in stock again, the
   * batches get back exactly what was taken from them. Called when the part
   * is removed from the request.
   */
  async restorePart(
    tx: Prisma.TransactionClient,
    part: ServiceOrderPart,
    companyId: string,
  ) {
    if (!part.stockDeducted) return;

    if (part.inventorySerialId) {
      await tx.inventorySerial.updateMany({
        where: { id: part.inventorySerialId, companyId, status: 'SOLD' },
        data: { status: 'IN_STOCK' },
      });
    }
    const allocations = (part.batchAllocations ??
      []) as unknown as BatchAllocation[];
    for (const a of allocations) {
      await tx.inventoryBatch.updateMany({
        where: { id: a.batchId, companyId },
        data: { quantity: { increment: a.quantity } },
      });
    }
    await tx.serviceOrderPart.update({
      where: { id: part.id },
      data: { stockDeducted: false, batchAllocations: Prisma.DbNull },
    });
  }

  /**
   * Hand-over: takes out the parts that are still in the warehouse. Those
   * are only parts added before stock started moving on adding the part.
   */
  async deductPartsForOrder(
    tx: Prisma.TransactionClient,
    serviceOrderId: string,
    companyId: string,
  ) {
    const parts = await tx.serviceOrderPart.findMany({
      where: { serviceOrderId, source: 'STOCK', stockDeducted: false },
      include: { product: true },
    });
    for (const { product, ...part } of parts) {
      if (!product) continue;
      await this.deductPart(tx, part, product, companyId);
    }
  }
}

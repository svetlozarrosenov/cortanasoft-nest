-- AlterTable
ALTER TABLE "service_order_parts" ADD COLUMN     "stockDeducted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "batchAllocations" JSONB;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "serviceOrderPartId" TEXT;

-- CreateIndex
CREATE INDEX "order_items_serviceOrderPartId_idx" ON "order_items"("serviceOrderPartId");

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_serviceOrderPartId_fkey" FOREIGN KEY ("serviceOrderPartId") REFERENCES "service_order_parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

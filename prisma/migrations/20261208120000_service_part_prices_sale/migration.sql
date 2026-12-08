-- Service parts keep the sale price and the acquisition cost at the moment
-- they are added; a repair can be linked to the sale created from it.
ALTER TABLE "service_order_parts"
  ADD COLUMN "unitPrice" DECIMAL(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN "unitCost" DECIMAL(12,4) NOT NULL DEFAULT 0;

ALTER TABLE "service_orders" ADD COLUMN "saleOrderId" TEXT;

CREATE UNIQUE INDEX "service_orders_saleOrderId_key" ON "service_orders"("saleOrderId");

ALTER TABLE "service_orders"
  ADD CONSTRAINT "service_orders_saleOrderId_fkey"
  FOREIGN KEY ("saleOrderId") REFERENCES "orders"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

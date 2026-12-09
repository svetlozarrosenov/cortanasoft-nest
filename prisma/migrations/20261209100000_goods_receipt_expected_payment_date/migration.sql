-- Goods receipts: planned date for paying the supplier (planning only).
ALTER TABLE "goods_receipts" ADD COLUMN "expectedPaymentDate" TIMESTAMP(3);

CREATE INDEX "goods_receipts_companyId_expectedPaymentDate_idx" ON "goods_receipts"("companyId", "expectedPaymentDate");

-- AlterTable
ALTER TABLE "cortana_plan_sales" ADD COLUMN "stripeInvoiceId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "cortana_plan_sales_stripeInvoiceId_key" ON "cortana_plan_sales"("stripeInvoiceId");

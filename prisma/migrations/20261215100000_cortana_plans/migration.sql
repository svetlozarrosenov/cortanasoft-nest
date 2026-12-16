-- CreateEnum
CREATE TYPE "CortanaPlanStatus" AS ENUM ('TRIAL', 'PENDING', 'ACTIVE', 'PAST_DUE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "CortanaPlanBilling" AS ENUM ('MONTHLY', 'YEARLY');

-- CreateEnum
CREATE TYPE "CortanaPlanChannel" AS ENUM ('CARD', 'BANK');

-- DropForeignKey
ALTER TABLE "company_plan_invoices" DROP CONSTRAINT "company_plan_invoices_invoiceId_fkey";

-- DropForeignKey
ALTER TABLE "company_plan_invoices" DROP CONSTRAINT "company_plan_invoices_planId_fkey";

-- DropForeignKey
ALTER TABLE "company_plan_items" DROP CONSTRAINT "company_plan_items_planId_fkey";

-- DropForeignKey
ALTER TABLE "company_plan_items" DROP CONSTRAINT "company_plan_items_productId_fkey";

-- DropForeignKey
ALTER TABLE "company_plans" DROP CONSTRAINT "company_plans_companyId_fkey";

-- DropForeignKey
ALTER TABLE "company_plans" DROP CONSTRAINT "company_plans_createdById_fkey";

-- DropForeignKey
ALTER TABLE "company_plans" DROP CONSTRAINT "company_plans_currencyId_fkey";

-- DropTable
DROP TABLE "company_plan_invoices";

-- DropTable
DROP TABLE "company_plan_items";

-- DropTable
DROP TABLE "company_plans";

-- DropEnum
DROP TYPE "BillingCycle";

-- DropEnum
DROP TYPE "CompanyPlanStatus";

-- CreateTable
CREATE TABLE "cortana_plan_pricing" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "basePrice" DECIMAL(10,2) NOT NULL DEFAULT 100,
    "includedUsers" INTEGER NOT NULL DEFAULT 4,
    "extraUserPrice" DECIMAL(10,2) NOT NULL DEFAULT 30,
    "modulePrice" DECIMAL(10,2) NOT NULL DEFAULT 10,
    "aiPrice" DECIMAL(10,2) NOT NULL DEFAULT 30,
    "yearlyDiscountPercent" DECIMAL(5,2) NOT NULL DEFAULT 10,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cortana_plan_pricing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cortana_plan_addons" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "monthlyPrice" DECIMAL(10,2) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cortana_plan_addons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cortana_plans" (
    "id" TEXT NOT NULL,
    "tenantCompanyId" TEXT NOT NULL,
    "customerId" TEXT,
    "status" "CortanaPlanStatus" NOT NULL DEFAULT 'TRIAL',
    "billing" "CortanaPlanBilling" NOT NULL DEFAULT 'MONTHLY',
    "channel" "CortanaPlanChannel" NOT NULL DEFAULT 'CARD',
    "users" INTEGER NOT NULL DEFAULT 4,
    "aiEnabled" BOOLEAN NOT NULL DEFAULT false,
    "addonKeys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "monthlyTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "yearlyDiscountPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "currentPeriodStart" TIMESTAMP(3),
    "currentPeriodEnd" TIMESTAMP(3),
    "firstPaidAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "stripeCustomerId" TEXT,
    "stripeSubscriptionId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cortana_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cortana_plan_lines" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT,
    "name" TEXT NOT NULL,
    "quantity" DECIMAL(10,2) NOT NULL DEFAULT 1,
    "unitPrice" DECIMAL(10,2) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "cortana_plan_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cortana_plan_events" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "userId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cortana_plan_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cortana_plan_sales" (
    "id" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cortana_plan_sales_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cortana_plan_addons_key_key" ON "cortana_plan_addons"("key");

-- CreateIndex
CREATE UNIQUE INDEX "cortana_plans_tenantCompanyId_key" ON "cortana_plans"("tenantCompanyId");

-- CreateIndex
CREATE INDEX "cortana_plans_status_idx" ON "cortana_plans"("status");

-- CreateIndex
CREATE INDEX "cortana_plans_customerId_idx" ON "cortana_plans"("customerId");

-- CreateIndex
CREATE INDEX "cortana_plan_lines_planId_idx" ON "cortana_plan_lines"("planId");

-- CreateIndex
CREATE INDEX "cortana_plan_events_planId_createdAt_idx" ON "cortana_plan_events"("planId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "cortana_plan_sales_orderId_key" ON "cortana_plan_sales"("orderId");

-- CreateIndex
CREATE INDEX "cortana_plan_sales_planId_idx" ON "cortana_plan_sales"("planId");

-- AddForeignKey
ALTER TABLE "cortana_plans" ADD CONSTRAINT "cortana_plans_tenantCompanyId_fkey" FOREIGN KEY ("tenantCompanyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cortana_plans" ADD CONSTRAINT "cortana_plans_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cortana_plan_lines" ADD CONSTRAINT "cortana_plan_lines_planId_fkey" FOREIGN KEY ("planId") REFERENCES "cortana_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cortana_plan_events" ADD CONSTRAINT "cortana_plan_events_planId_fkey" FOREIGN KEY ("planId") REFERENCES "cortana_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cortana_plan_sales" ADD CONSTRAINT "cortana_plan_sales_planId_fkey" FOREIGN KEY ("planId") REFERENCES "cortana_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cortana_plan_sales" ADD CONSTRAINT "cortana_plan_sales_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;


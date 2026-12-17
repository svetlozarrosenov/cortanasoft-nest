-- CreateEnum
CREATE TYPE "ServiceContractStatus" AS ENUM ('DRAFT', 'ACTIVE', 'TERMINATED');

-- CreateEnum
CREATE TYPE "ServiceContractBilling" AS ENUM ('UPFRONT', 'YEARLY', 'PER_VISIT');

-- CreateEnum
CREATE TYPE "ServiceVisitStatus" AS ENUM ('PLANNED', 'DONE', 'SKIPPED');

-- CreateTable
CREATE TABLE "service_contracts" (
    "id" TEXT NOT NULL,
    "contractNumber" TEXT NOT NULL,
    "status" "ServiceContractStatus" NOT NULL DEFAULT 'DRAFT',
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "firstVisitMonth" DATE NOT NULL,
    "visitEveryMonths" INTEGER NOT NULL,
    "billing" "ServiceContractBilling" NOT NULL DEFAULT 'UPFRONT',
    "price" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "productId" TEXT,
    "tasks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excluded" TEXT,
    "notes" TEXT,
    "activatedAt" TIMESTAMP(3),
    "terminatedAt" DATE,
    "terminationReason" TEXT,
    "renewedFromId" TEXT,
    "companyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_contract_assets" (
    "contractId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_contract_assets_pkey" PRIMARY KEY ("contractId","assetId")
);

-- CreateTable
CREATE TABLE "service_contract_visits" (
    "id" TEXT NOT NULL,
    "dueMonth" DATE NOT NULL,
    "status" "ServiceVisitStatus" NOT NULL DEFAULT 'PLANNED',
    "doneAt" DATE,
    "skipReason" TEXT,
    "contractId" TEXT NOT NULL,
    "serviceOrderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_contract_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_contract_visit_assets" (
    "visitId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,

    CONSTRAINT "service_contract_visit_assets_pkey" PRIMARY KEY ("visitId","assetId")
);

-- CreateTable
CREATE TABLE "service_contract_sales" (
    "id" TEXT NOT NULL,
    "contractId" TEXT NOT NULL,
    "chargeKey" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "service_contract_sales_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_contracts_renewedFromId_key" ON "service_contracts"("renewedFromId");

-- CreateIndex
CREATE INDEX "service_contracts_companyId_status_endDate_idx" ON "service_contracts"("companyId", "status", "endDate");

-- CreateIndex
CREATE INDEX "service_contracts_customerId_idx" ON "service_contracts"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "service_contracts_companyId_contractNumber_key" ON "service_contracts"("companyId", "contractNumber");

-- CreateIndex
CREATE INDEX "service_contract_assets_assetId_idx" ON "service_contract_assets"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "service_contract_visits_serviceOrderId_key" ON "service_contract_visits"("serviceOrderId");

-- CreateIndex
CREATE INDEX "service_contract_visits_contractId_dueMonth_idx" ON "service_contract_visits"("contractId", "dueMonth");

-- CreateIndex
CREATE INDEX "service_contract_visits_status_dueMonth_idx" ON "service_contract_visits"("status", "dueMonth");

-- CreateIndex
CREATE INDEX "service_contract_visit_assets_assetId_idx" ON "service_contract_visit_assets"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "service_contract_sales_orderId_key" ON "service_contract_sales"("orderId");

-- CreateIndex
CREATE INDEX "service_contract_sales_contractId_idx" ON "service_contract_sales"("contractId");

-- AddForeignKey
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_renewedFromId_fkey" FOREIGN KEY ("renewedFromId") REFERENCES "service_contracts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contracts" ADD CONSTRAINT "service_contracts_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_assets" ADD CONSTRAINT "service_contract_assets_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "service_contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_assets" ADD CONSTRAINT "service_contract_assets_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "service_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_visits" ADD CONSTRAINT "service_contract_visits_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "service_contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_visits" ADD CONSTRAINT "service_contract_visits_serviceOrderId_fkey" FOREIGN KEY ("serviceOrderId") REFERENCES "service_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_visit_assets" ADD CONSTRAINT "service_contract_visit_assets_visitId_fkey" FOREIGN KEY ("visitId") REFERENCES "service_contract_visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_visit_assets" ADD CONSTRAINT "service_contract_visit_assets_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "service_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_sales" ADD CONSTRAINT "service_contract_sales_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "service_contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_contract_sales" ADD CONSTRAINT "service_contract_sales_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;


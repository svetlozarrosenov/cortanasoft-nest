-- CreateEnum
CREATE TYPE "EmployeeIssueStatus" AS ENUM ('ISSUED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "EmployeeReturnOutcome" AS ENUM ('TO_STOCK', 'SCRAPPED', 'LOST');

-- AlterEnum
ALTER TYPE "SerialStatus" ADD VALUE 'ASSIGNED';

-- CreateTable
CREATE TABLE "employee_issues" (
    "id" TEXT NOT NULL,
    "issueNumber" TEXT NOT NULL,
    "issueDate" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "EmployeeIssueStatus" NOT NULL DEFAULT 'ISSUED',
    "notes" TEXT,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "createdById" TEXT,
    "issuedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_issue_items" (
    "id" TEXT NOT NULL,
    "quantity" DECIMAL(10,3) NOT NULL,
    "returnedQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "condition" TEXT,
    "employeeIssueId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "inventoryBatchId" TEXT,
    "inventorySerialId" TEXT,

    CONSTRAINT "employee_issue_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_issue_allocations" (
    "id" TEXT NOT NULL,
    "quantity" DECIMAL(10,3) NOT NULL,
    "returnedQty" DECIMAL(10,3) NOT NULL DEFAULT 0,
    "unitCost" DECIMAL(12,4) NOT NULL DEFAULT 0,
    "batchNumber" TEXT NOT NULL,
    "employeeIssueItemId" TEXT NOT NULL,
    "inventoryBatchId" TEXT,

    CONSTRAINT "employee_issue_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_issue_returns" (
    "id" TEXT NOT NULL,
    "quantity" DECIMAL(10,3) NOT NULL,
    "returnedAt" TIMESTAMP(3) NOT NULL,
    "outcome" "EmployeeReturnOutcome" NOT NULL DEFAULT 'TO_STOCK',
    "condition" TEXT,
    "employeeIssueItemId" TEXT NOT NULL,
    "receivedById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_issue_returns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "employee_issues_companyId_userId_idx" ON "employee_issues"("companyId", "userId");

-- CreateIndex
CREATE INDEX "employee_issues_companyId_status_idx" ON "employee_issues"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "employee_issues_companyId_issueNumber_key" ON "employee_issues"("companyId", "issueNumber");

-- CreateIndex
CREATE INDEX "employee_issue_items_employeeIssueId_idx" ON "employee_issue_items"("employeeIssueId");

-- CreateIndex
CREATE INDEX "employee_issue_items_productId_idx" ON "employee_issue_items"("productId");

-- CreateIndex
CREATE INDEX "employee_issue_items_inventorySerialId_idx" ON "employee_issue_items"("inventorySerialId");

-- CreateIndex
CREATE INDEX "employee_issue_allocations_employeeIssueItemId_idx" ON "employee_issue_allocations"("employeeIssueItemId");

-- CreateIndex
CREATE INDEX "employee_issue_allocations_inventoryBatchId_idx" ON "employee_issue_allocations"("inventoryBatchId");

-- CreateIndex
CREATE INDEX "employee_issue_returns_employeeIssueItemId_idx" ON "employee_issue_returns"("employeeIssueItemId");

-- AddForeignKey
ALTER TABLE "employee_issues" ADD CONSTRAINT "employee_issues_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issues" ADD CONSTRAINT "employee_issues_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issues" ADD CONSTRAINT "employee_issues_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issues" ADD CONSTRAINT "employee_issues_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issues" ADD CONSTRAINT "employee_issues_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_items" ADD CONSTRAINT "employee_issue_items_employeeIssueId_fkey" FOREIGN KEY ("employeeIssueId") REFERENCES "employee_issues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_items" ADD CONSTRAINT "employee_issue_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_items" ADD CONSTRAINT "employee_issue_items_inventoryBatchId_fkey" FOREIGN KEY ("inventoryBatchId") REFERENCES "inventory_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_items" ADD CONSTRAINT "employee_issue_items_inventorySerialId_fkey" FOREIGN KEY ("inventorySerialId") REFERENCES "inventory_serials"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_allocations" ADD CONSTRAINT "employee_issue_allocations_employeeIssueItemId_fkey" FOREIGN KEY ("employeeIssueItemId") REFERENCES "employee_issue_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_allocations" ADD CONSTRAINT "employee_issue_allocations_inventoryBatchId_fkey" FOREIGN KEY ("inventoryBatchId") REFERENCES "inventory_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_returns" ADD CONSTRAINT "employee_issue_returns_employeeIssueItemId_fkey" FOREIGN KEY ("employeeIssueItemId") REFERENCES "employee_issue_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_returns" ADD CONSTRAINT "employee_issue_returns_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_issue_returns" ADD CONSTRAINT "employee_issue_returns_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


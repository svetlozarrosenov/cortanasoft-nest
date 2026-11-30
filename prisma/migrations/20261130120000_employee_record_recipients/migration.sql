-- A document of the dossier is issued to a list of people, and each of them
-- has their own row: notified, opened, read or signed. This replaces the
-- delivery columns on the documents (one person only), the 20-copies
-- "broadcast" of orders, and the separate signature requests on files.

-- CreateEnum
CREATE TYPE "EmployeeRecordConfirmation" AS ENUM ('NONE', 'ACKNOWLEDGE', 'SIGN');

-- CreateTable
CREATE TABLE "employee_record_recipients" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "notifiedAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "confirmedById" TEXT,
    "confirmedHash" TEXT,
    "signatureType" "EmployeeSignatureType" NOT NULL DEFAULT 'NONE',
    "declinedAt" TIMESTAMP(3),
    "declineReason" TEXT,
    "companyId" TEXT NOT NULL,
    "employmentContractId" TEXT,
    "employmentAnnexId" TEXT,
    "employmentOrderId" TEXT,
    "terminationId" TEXT,
    "employeeDocumentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_record_recipients_pkey" PRIMARY KEY ("id")
);

-- AlterTable: what the recipients are expected to do with each document
ALTER TABLE "employment_contracts" ADD COLUMN "confirmation" "EmployeeRecordConfirmation" NOT NULL DEFAULT 'SIGN';
ALTER TABLE "employment_annexes" ADD COLUMN "confirmation" "EmployeeRecordConfirmation" NOT NULL DEFAULT 'SIGN';
ALTER TABLE "employment_orders" ADD COLUMN "confirmation" "EmployeeRecordConfirmation" NOT NULL DEFAULT 'ACKNOWLEDGE';
ALTER TABLE "terminations" ADD COLUMN "confirmation" "EmployeeRecordConfirmation" NOT NULL DEFAULT 'ACKNOWLEDGE';
ALTER TABLE "employee_documents" ADD COLUMN "confirmation" "EmployeeRecordConfirmation" NOT NULL DEFAULT 'NONE';

-- Existing documents keep their one person and what was recorded for them
INSERT INTO "employee_record_recipients" ("id", "userId", "notifiedAt", "confirmedAt", "confirmedById", "companyId", "employmentContractId", "createdAt")
SELECT 'rr' || replace(gen_random_uuid()::text, '-', ''), "userId", "notifiedEmployeeAt", "deliveryConfirmedAt", "deliveryConfirmedById", "companyId", "id", "createdAt"
FROM "employment_contracts";

INSERT INTO "employee_record_recipients" ("id", "userId", "notifiedAt", "confirmedAt", "confirmedById", "companyId", "employmentAnnexId", "createdAt")
SELECT 'rr' || replace(gen_random_uuid()::text, '-', ''), "userId", "notifiedEmployeeAt", "deliveryConfirmedAt", "deliveryConfirmedById", "companyId", "id", "createdAt"
FROM "employment_annexes";

INSERT INTO "employee_record_recipients" ("id", "userId", "notifiedAt", "confirmedAt", "confirmedById", "companyId", "employmentOrderId", "createdAt")
SELECT 'rr' || replace(gen_random_uuid()::text, '-', ''), "userId", "notifiedEmployeeAt", "deliveryConfirmedAt", "deliveryConfirmedById", "companyId", "id", "createdAt"
FROM "employment_orders";

INSERT INTO "employee_record_recipients" ("id", "userId", "notifiedAt", "confirmedAt", "confirmedById", "companyId", "terminationId", "createdAt")
SELECT 'rr' || replace(gen_random_uuid()::text, '-', ''), "userId", "notifiedEmployeeAt", "deliveryConfirmedAt", "deliveryConfirmedById", "companyId", "id", "createdAt"
FROM "terminations";

INSERT INTO "employee_record_recipients" ("id", "userId", "notifiedAt", "confirmedAt", "confirmedById", "companyId", "employeeDocumentId", "createdAt")
SELECT 'rr' || replace(gen_random_uuid()::text, '-', ''), "userId", "notifiedEmployeeAt", "deliveryConfirmedAt", "deliveryConfirmedById", "companyId", "id", "createdAt"
FROM "employee_documents";

-- A file signed through a signature request becomes a signature of that
-- person on the document the file belongs to
UPDATE "employee_record_recipients" r
SET "signatureType" = 'SES',
    "confirmedAt" = COALESCE(r."confirmedAt", q."signedAt"),
    "confirmedById" = COALESCE(r."confirmedById", q."signerUserId")
FROM "employee_signature_requests" q
JOIN "employee_document_files" f ON f."id" = q."fileId"
WHERE q."status" = 'SIGNED'
  AND r."userId" = q."signerUserId"
  AND COALESCE(r."employmentContractId", r."employmentAnnexId", r."employmentOrderId", r."terminationId", r."employeeDocumentId")
    = COALESCE(f."employmentContractId", f."employmentAnnexId", f."employmentOrderId", f."terminationId", f."employeeDocumentId");

-- DropTable
DROP TABLE "employee_signature_requests";

-- DropEnum
DROP TYPE "SignatureProvider";
DROP TYPE "SignatureRequestStatus";

-- DropIndex
DROP INDEX "employee_documents_companyId_userId_idx";
DROP INDEX "employment_orders_companyId_userId_idx";

-- AlterTable
ALTER TABLE "employee_documents" DROP COLUMN "deliveryConfirmedAt",
DROP COLUMN "deliveryConfirmedById",
DROP COLUMN "notifiedEmployeeAt",
DROP COLUMN "userId";

ALTER TABLE "employment_annexes" DROP COLUMN "deliveryConfirmedAt",
DROP COLUMN "deliveryConfirmedById",
DROP COLUMN "notifiedEmployeeAt";

-- expiryNotifiedAt belonged to the daily expiry reminder, which is gone
ALTER TABLE "employment_contracts" DROP COLUMN "deliveryConfirmedAt",
DROP COLUMN "deliveryConfirmedById",
DROP COLUMN "expiryNotifiedAt",
DROP COLUMN "notifiedEmployeeAt";

ALTER TABLE "employment_orders" DROP COLUMN "deliveryConfirmedAt",
DROP COLUMN "deliveryConfirmedById",
DROP COLUMN "notifiedEmployeeAt",
DROP COLUMN "userId";

ALTER TABLE "terminations" DROP COLUMN "deliveryConfirmedAt",
DROP COLUMN "deliveryConfirmedById",
DROP COLUMN "notifiedEmployeeAt";

-- CreateIndex
CREATE INDEX "employee_record_recipients_companyId_userId_idx" ON "employee_record_recipients"("companyId", "userId");
CREATE UNIQUE INDEX "employee_record_recipients_employmentContractId_userId_key" ON "employee_record_recipients"("employmentContractId", "userId");
CREATE UNIQUE INDEX "employee_record_recipients_employmentAnnexId_userId_key" ON "employee_record_recipients"("employmentAnnexId", "userId");
CREATE UNIQUE INDEX "employee_record_recipients_employmentOrderId_userId_key" ON "employee_record_recipients"("employmentOrderId", "userId");
CREATE UNIQUE INDEX "employee_record_recipients_terminationId_userId_key" ON "employee_record_recipients"("terminationId", "userId");
CREATE UNIQUE INDEX "employee_record_recipients_employeeDocumentId_userId_key" ON "employee_record_recipients"("employeeDocumentId", "userId");

-- AddForeignKey
ALTER TABLE "employee_record_recipients" ADD CONSTRAINT "employee_record_recipients_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "employee_record_recipients" ADD CONSTRAINT "employee_record_recipients_employmentContractId_fkey" FOREIGN KEY ("employmentContractId") REFERENCES "employment_contracts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "employee_record_recipients" ADD CONSTRAINT "employee_record_recipients_employmentAnnexId_fkey" FOREIGN KEY ("employmentAnnexId") REFERENCES "employment_annexes"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "employee_record_recipients" ADD CONSTRAINT "employee_record_recipients_employmentOrderId_fkey" FOREIGN KEY ("employmentOrderId") REFERENCES "employment_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "employee_record_recipients" ADD CONSTRAINT "employee_record_recipients_terminationId_fkey" FOREIGN KEY ("terminationId") REFERENCES "terminations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "employee_record_recipients" ADD CONSTRAINT "employee_record_recipients_employeeDocumentId_fkey" FOREIGN KEY ("employeeDocumentId") REFERENCES "employee_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

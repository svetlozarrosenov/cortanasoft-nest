-- Evrotrust is removed: we will not integrate with them. Nothing ever used
-- it, and this migration refuses to run if that is no longer true.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "evrotrust_identities") THEN
    RAISE EXCEPTION 'evrotrust_identities is not empty — review before removing Evrotrust';
  END IF;
  IF EXISTS (SELECT 1 FROM "employee_signature_requests" WHERE "provider"::text = 'EVROTRUST') THEN
    RAISE EXCEPTION 'there are signature requests sent through Evrotrust — review before removing it';
  END IF;
  IF EXISTS (SELECT 1 FROM "employee_record_audit_events" WHERE "action"::text LIKE 'EVROTRUST%') THEN
    RAISE EXCEPTION 'the audit log has Evrotrust events — review before removing it';
  END IF;
END $$;

-- AlterEnum
BEGIN;
CREATE TYPE "EmployeeRecordAuditAction_new" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'VIEW', 'DOWNLOAD', 'PRINT', 'NOTIFY', 'CONFIRM_DELIVERY', 'SIGN_REQUEST', 'SIGN', 'SIGN_DECLINE', 'CONSENT_GIVEN', 'CONSENT_WITHDRAWN', 'SUBMISSION', 'COPY_REQUEST', 'COPY_FULFILLED', 'SETTINGS_UPDATE');
ALTER TABLE "employee_record_audit_events" ALTER COLUMN "action" TYPE "EmployeeRecordAuditAction_new" USING ("action"::text::"EmployeeRecordAuditAction_new");
ALTER TYPE "EmployeeRecordAuditAction" RENAME TO "EmployeeRecordAuditAction_old";
ALTER TYPE "EmployeeRecordAuditAction_new" RENAME TO "EmployeeRecordAuditAction";
DROP TYPE "EmployeeRecordAuditAction_old";
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "SignatureProvider_new" AS ENUM ('INTERNAL');
ALTER TABLE "employee_signature_requests" ALTER COLUMN "provider" DROP DEFAULT;
ALTER TABLE "employee_signature_requests" ALTER COLUMN "provider" TYPE "SignatureProvider_new" USING ("provider"::text::"SignatureProvider_new");
ALTER TYPE "SignatureProvider" RENAME TO "SignatureProvider_old";
ALTER TYPE "SignatureProvider_new" RENAME TO "SignatureProvider";
DROP TYPE "SignatureProvider_old";
ALTER TABLE "employee_signature_requests" ALTER COLUMN "provider" SET DEFAULT 'INTERNAL';
COMMIT;

-- DropForeignKey
ALTER TABLE "evrotrust_identities" DROP CONSTRAINT "evrotrust_identities_companyId_fkey";

-- DropTable
DROP TABLE "evrotrust_identities";

-- DropEnum
DROP TYPE "EvrotrustIdentityStatus";


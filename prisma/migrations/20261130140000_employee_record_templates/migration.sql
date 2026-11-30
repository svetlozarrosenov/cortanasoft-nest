-- Templates for the documents of the dossier (contract, annex, termination):
-- rich text with merge fields, turned into a PDF when the document is issued.
CREATE TYPE "EmployeeRecordTemplateKind" AS ENUM ('CONTRACT', 'ANNEX', 'TERMINATION');

CREATE TABLE "employee_record_templates" (
    "id" TEXT NOT NULL,
    "kind" "EmployeeRecordTemplateKind" NOT NULL,
    "name" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "companyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "employee_record_templates_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "employee_record_templates_companyId_kind_idx" ON "employee_record_templates"("companyId", "kind");

ALTER TABLE "employee_record_templates" ADD CONSTRAINT "employee_record_templates_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

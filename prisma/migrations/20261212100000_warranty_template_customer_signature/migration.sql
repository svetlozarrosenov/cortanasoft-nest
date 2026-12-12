-- Warranty card: the customer signature line can be switched off per template.
ALTER TABLE "warranty_templates" ADD COLUMN "showCustomerSignature" BOOLEAN NOT NULL DEFAULT true;

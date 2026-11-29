-- Company equipment: stock that has been assigned to an employee. The mark is
-- set by the assignment itself and keeps a returned item out of sales.
-- Purely additive.
ALTER TABLE "inventory_batches" ADD COLUMN "internalUse" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "inventory_serials" ADD COLUMN "internalUse" BOOLEAN NOT NULL DEFAULT false;

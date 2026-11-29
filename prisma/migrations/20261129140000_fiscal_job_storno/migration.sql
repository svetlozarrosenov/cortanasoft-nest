-- A receipt reversed on the register: the storno receipt kept with the sale
ALTER TABLE "fiscal_jobs" ADD COLUMN "stornoReceiptNumber" INTEGER,
ADD COLUMN "stornoReceiptDateTime" TEXT,
ADD COLUMN "stornoReceiptText" TEXT,
ADD COLUMN "stornoAt" TIMESTAMP(3);

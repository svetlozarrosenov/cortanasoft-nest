-- Sale lines printed on the invoice as one line (the lines themselves stay)
ALTER TABLE "order_items" ADD COLUMN "printGroup" TEXT;
ALTER TABLE "invoice_items" ADD COLUMN "printGroup" TEXT;

-- Borrel price level + charity mode.
ALTER TABLE "PppActivity" ADD COLUMN "priceLevel" "ExternalPriceLevel" NOT NULL DEFAULT 'INTERNAL';
ALTER TABLE "PppActivity" ADD COLUMN "charityActive" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PppActivity" ADD COLUMN "charityName" TEXT;
ALTER TABLE "PppActivity" ADD COLUMN "charityGoalCents" INTEGER;
ALTER TABLE "PppInvoiceLine" ADD COLUMN "donationCents" INTEGER NOT NULL DEFAULT 0;

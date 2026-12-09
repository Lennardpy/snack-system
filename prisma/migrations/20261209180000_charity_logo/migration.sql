-- Charity logo for the public /charity screen.
ALTER TABLE "PppActivity" ADD COLUMN "charityLogo" BYTEA;
ALTER TABLE "PppActivity" ADD COLUMN "charityLogoType" TEXT;
ALTER TABLE "PppActivity" ADD COLUMN "charityLogoAt" TIMESTAMP(3);

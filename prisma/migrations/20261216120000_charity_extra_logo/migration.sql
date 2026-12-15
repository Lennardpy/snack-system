-- A third logo on the charity screen (e.g. Serious Request), next to the event logo.
ALTER TABLE "PppActivity" ADD COLUMN "charityExtraLogo" BYTEA,
ADD COLUMN "charityExtraLogoType" TEXT,
ADD COLUMN "charityExtraLogoAt" TIMESTAMP(3);

-- Donations entered by hand in the admin at a charity borrel.
CREATE TABLE "PppCharityDonation" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    "removedAt" TIMESTAMP(3),
    "activityId" TEXT NOT NULL,

    CONSTRAINT "PppCharityDonation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PppCharityDonation_activityId_createdAt_idx" ON "PppCharityDonation"("activityId", "createdAt");

ALTER TABLE "PppCharityDonation" ADD CONSTRAINT "PppCharityDonation_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "PppActivity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

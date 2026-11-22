ALTER TABLE "SyncSettings"
    ADD COLUMN "pricePublishing" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "pricePreviewAt" TIMESTAMP(3),
    ADD COLUMN "priceUpdatedAt" TIMESTAMP(3),
    ADD COLUMN "priceError" TEXT;

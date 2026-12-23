ALTER TABLE "SyncJob" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "batchCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "checks" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "autoCheck" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE "SyncLine" (
  "jobId" TEXT NOT NULL REFERENCES "SyncJob"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "position" INTEGER NOT NULL CHECK ("position" >= 0),
  "review" BOOLEAN NOT NULL DEFAULT false,
  "sku" TEXT, "issue" TEXT, "deliveryName" TEXT, "manual" BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY ("jobId", "position"),
  CHECK (NOT "manual" OR "deliveryName" IS NULL)
);
CREATE TABLE "SyncDelivery" (
  "jobId" TEXT NOT NULL REFERENCES "SyncJob"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "batch" INTEGER NOT NULL, "origin" TEXT NOT NULL UNIQUE,
  "deliveryId" INTEGER NOT NULL, "deliveryName" TEXT NOT NULL, "items" JSONB NOT NULL,
  "inventory" JSONB, "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("jobId", "batch"), UNIQUE ("jobId", "deliveryId")
);
CREATE INDEX "ProductReview_shop_orderId_clearedAt_idx" ON "ProductReview"("shop","orderId","clearedAt");
ALTER TABLE "SyncLine" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SyncDelivery" ENABLE ROW LEVEL SECURITY;

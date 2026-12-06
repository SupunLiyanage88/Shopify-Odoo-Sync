ALTER TABLE "SyncSettings" ADD COLUMN "warehouseName" TEXT,
ADD COLUMN "locationName" TEXT,
ADD COLUMN "inventoryCatalogAt" TIMESTAMP(3),
ADD COLUMN "priceCatalogAt" TIMESTAMP(3);

CREATE TABLE "SyncVariant" (
    "shop" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "sku" TEXT,
    "name" TEXT,
    "issue" TEXT,
    "status" TEXT NOT NULL,
    "source" TEXT,
    "current" TEXT,
    "target" TEXT,
    "currency" TEXT,
    "error" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SyncVariant_pkey" PRIMARY KEY ("shop", "kind", "variantId")
);

CREATE INDEX "SyncVariant_shop_kind_issue_variantId_idx" ON "SyncVariant"("shop", "kind", "issue", "variantId");
ALTER TABLE "PricePublish" ADD COLUMN "catalogAt" TIMESTAMP(3);
CREATE INDEX "PricePublish_shop_variantId_status_createdAt_idx" ON "PricePublish"("shop", "variantId", "status", "createdAt");
CREATE INDEX "PricePublish_shop_variantId_catalogAt_idx" ON "PricePublish"("shop", "variantId", "catalogAt");
ALTER TABLE "SyncVariant" ENABLE ROW LEVEL SECURITY;

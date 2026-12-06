ALTER TABLE "SyncSettings"
  ADD COLUMN "inventoryMatchCount" INTEGER,
  ADD COLUMN "inventoryMatchAt" TIMESTAMP(3),
  ADD COLUMN "priceMatchCount" INTEGER,
  ADD COLUMN "priceMatchAt" TIMESTAMP(3);

ALTER TABLE "WorkerLease" ADD COLUMN "deadlineAt" TIMESTAMP(3);
ALTER TABLE "InventoryPublish" ADD COLUMN "sku" TEXT;
CREATE INDEX "InventoryPublish_shop_createdAt_id_idx" ON "InventoryPublish"("shop", "createdAt", "id");

CREATE TABLE "PricePublish" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "sku" TEXT,
    "previous" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PricePublish_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PricePublish_shop_createdAt_id_idx" ON "PricePublish"("shop", "createdAt", "id");
ALTER TABLE "PricePublish" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "SyncSettings" ADD COLUMN "inventoryCatalogCounts" JSONB,
ADD COLUMN "priceCatalogCounts" JSONB;

CREATE INDEX "SyncJob_shop_paidAt_id_idx" ON "SyncJob"("shop", "paidAt", "id");
CREATE INDEX "SyncJob_shop_status_updatedAt_idx" ON "SyncJob"("shop", "status", "updatedAt");
CREATE INDEX "ProductReview_shop_clearedAt_createdAt_id_idx" ON "ProductReview"("shop", "clearedAt", "createdAt", "id");
CREATE INDEX "InventoryPublish_latest_item_idx" ON "InventoryPublish"("shop", "inventoryItemId", "createdAt", "id");
CREATE INDEX "InventoryPublish_shop_status_updatedAt_idx" ON "InventoryPublish"("shop", "status", "updatedAt");
CREATE INDEX "PricePublish_latest_variant_idx" ON "PricePublish"("shop", "variantId", "createdAt", "id");
CREATE INDEX "PricePublish_shop_status_updatedAt_idx" ON "PricePublish"("shop", "status", "updatedAt");

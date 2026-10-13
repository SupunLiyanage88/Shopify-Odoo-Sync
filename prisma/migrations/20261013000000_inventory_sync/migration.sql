-- CreateTable
CREATE TABLE "SyncSettings" (
    "shop" TEXT NOT NULL PRIMARY KEY,
    "installed" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "publishing" BOOLEAN NOT NULL DEFAULT false,
    "mapping" JSONB,
    "activatedAt" DATETIME,
    "checkpoint" DATETIME,
    "checkedAt" DATETIME,
    "previewAt" DATETIME,
    "heartbeat" DATETIME,
    "error" TEXT
);

-- CreateTable
CREATE TABLE "SyncJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "paidAt" DATETIME NOT NULL,
    "lines" JSONB NOT NULL,
    "resolved" JSONB,
    "mapping" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "deliveryId" INTEGER,
    "deliveryName" TEXT,
    "intent" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttempt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "WebhookReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ProductReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "variantId" TEXT,
    "sku" TEXT,
    "reason" TEXT NOT NULL,
    "clearedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "InventoryPublish" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "expected" INTEGER NOT NULL,
    "target" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "WorkerLease" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "owner" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "SyncJob_shop_status_nextAttempt_idx" ON "SyncJob"("shop", "status", "nextAttempt");

-- CreateIndex
CREATE UNIQUE INDEX "SyncJob_shop_orderId_key" ON "SyncJob"("shop", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookReceipt_shop_receiptId_key" ON "WebhookReceipt"("shop", "receiptId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductReview_shop_eventKey_key" ON "ProductReview"("shop", "eventKey");

-- CreateIndex
CREATE INDEX "InventoryPublish_shop_inventoryItemId_status_idx" ON "InventoryPublish"("shop", "inventoryItemId", "status");


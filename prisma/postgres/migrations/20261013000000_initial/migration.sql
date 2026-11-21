-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "SyncSettings" (
    "shop" TEXT NOT NULL,
    "installed" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "publishing" BOOLEAN NOT NULL DEFAULT false,
    "mapping" JSONB,
    "activatedAt" TIMESTAMP(3),
    "checkpoint" TIMESTAMP(3),
    "checkedAt" TIMESTAMP(3),
    "previewAt" TIMESTAMP(3),
    "heartbeat" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "SyncSettings_pkey" PRIMARY KEY ("shop")
);

-- CreateTable
CREATE TABLE "SyncJob" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "lines" JSONB NOT NULL,
    "resolved" JSONB,
    "mapping" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "deliveryId" INTEGER,
    "deliveryName" TEXT,
    "intent" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttempt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyncJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookReceipt" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductReview" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "eventKey" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "variantId" TEXT,
    "sku" TEXT,
    "reason" TEXT NOT NULL,
    "clearedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryPublish" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "expected" INTEGER NOT NULL,
    "target" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InventoryPublish_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkerLease" (
    "id" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerLease_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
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

-- Prisma connects as the database owner. Block public Data API access to app data.
ALTER TABLE "SyncSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SyncJob" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WebhookReceipt" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ProductReview" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InventoryPublish" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WorkerLease" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "_prisma_migrations" ENABLE ROW LEVEL SECURITY;

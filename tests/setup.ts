import { beforeEach, afterAll, vi } from "vitest";
import db from "../app/db.server";
beforeEach(async () => {
  vi.restoreAllMocks();
  await db.inventoryPublish.deleteMany();
  await db.pricePublish.deleteMany();
  await db.syncVariant.deleteMany();
  await db.productReview.deleteMany();
  await db.webhookReceipt.deleteMany();
  await db.syncJob.deleteMany();
  await db.syncSettings.deleteMany();
  await db.workerLease.deleteMany();
});
afterAll(async () => {
  await db.$disconnect();
});

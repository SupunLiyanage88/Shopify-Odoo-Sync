import db from "../db.server";
import { assertExecutionTime, executionDeadline } from "./execution.server";
import {
  assertShop,
  getWorkerOwner,
  publicError,
  SyncError,
} from "./jobs.server";
import { processDueDeliveries } from "./odoo.server";
import { publishPrices } from "./prices.server";
import { publishInventory, reconcileOrders } from "./shopify.server";
import { recoverSkuOrders } from "./sku-recovery.server";
let running = false;

export type SyncPhase = "all" | "stock" | "prices";

async function runStockCycle(shop: string, now: Date) {
  let phase = "heartbeat";
  try {
    await db.syncSettings.update({
      where: { shop },
      data: { heartbeat: new Date() },
    });
    phase = "reconcileOrders";
    await reconcileOrders(shop);
    phase = "recoverSkuOrders";
    await recoverSkuOrders(shop, now);
    phase = "processDueDeliveries";
    await processDueDeliveries(shop, now);
    phase = "assertExecutionTime";
    assertExecutionTime();
    phase = "publishInventory";
    await publishInventory(shop);
  } catch (error) {
    console.error("[sync] Stock cycle failed", { phase, errorType: error instanceof SyncError ? "SyncError" : error instanceof Error ? "Error" : "non-Error" });
    await db.syncSettings.update({
      where: { shop },
      data: { error: publicError(error) },
    });
  }
}

export async function runSyncCycle(
  now: Date,
  phase: SyncPhase = "all",
): Promise<void> {
  if (process.env.VERCEL && process.env.VERCEL_ENV !== "production") return;
  if (running) return;
  const workerOwner = getWorkerOwner();
  running = true;
  let renewal: ReturnType<typeof setInterval> | undefined;
  let ownsLease = false;
  try {
    await db.workerLease.upsert({
      where: { id: "sync" },
      create: { id: "sync", owner: "", expiresAt: new Date(0) },
      update: {},
    });
    const deadline = executionDeadline();
    const acquired = await db.workerLease.updateMany({
      where: {
        id: "sync",
        OR: [{ owner: workerOwner }, { expiresAt: { lte: now } }],
      },
      data: {
        owner: workerOwner,
        expiresAt: new Date(Date.now() + 90000),
        deadlineAt: deadline === undefined ? null : new Date(deadline),
      },
    });
    if (!acquired.count) return;
    ownsLease = true;
    renewal = setInterval(() => {
      void db.workerLease
        .updateMany({
          where: {
            id: "sync",
            owner: workerOwner,
            expiresAt: { gt: new Date() },
          },
          data: { expiresAt: new Date(Date.now() + 90000) },
        })
        .catch(() => {});
    }, 15000);
    renewal.unref();
    const shops = await db.syncSettings.findMany({
      where: {
        installed: true,
        enabled: true,
        ...(phase === "prices" ? { pricePublishing: true } : {}),
      },
      select: { shop: true, pricePublishing: true },
    });
    for (const settings of shops) {
      assertShop(settings.shop);
      if (phase !== "prices") await runStockCycle(settings.shop, now);
      if (phase !== "stock" && settings.pricePublishing)
        await publishPrices(settings.shop);
    }
  } finally {
    if (renewal) clearInterval(renewal);
    try {
      if (ownsLease)
        await db.workerLease.updateMany({
          where: { id: "sync", owner: workerOwner },
          data: { expiresAt: new Date(0), deadlineAt: null },
        });
    } finally {
      running = false;
    }
  }
}
export async function startSyncWorker(): Promise<() => Promise<void>> {
  if (!process.env.ALLOWED_SHOP)
    throw new SyncError("Set ALLOWED_SHOP before starting the worker.");
  const workerOwner = getWorkerOwner();
  const workerId = `worker:${workerOwner}`;
  await db.workerLease.deleteMany({
    where: { id: { startsWith: "worker:" }, expiresAt: { lte: new Date() } },
  });
  await db.workerLease.upsert({
    where: { id: workerId },
    create: {
      id: workerId,
      owner: workerOwner,
      expiresAt: new Date(Date.now() + 15000),
    },
    update: { expiresAt: new Date(Date.now() + 15000) },
  });
  // Stay online between sync cycles; a crashed worker's heartbeat expires.
  const heartbeat = setInterval(() => {
    void db.workerLease
      .updateMany({
        where: { id: workerId },
        data: { expiresAt: new Date(Date.now() + 15000) },
      })
      .catch((error) => console.error(publicError(error)));
  }, 5000);
  let stopped = false;
  const tick = async () => {
    if (!stopped)
      await runSyncCycle(new Date()).catch((error) =>
        console.error(publicError(error)),
      );
  };
  await tick();
  const timer = setInterval(() => {
    void tick();
  }, 60000);
  return async () => {
    stopped = true;
    clearInterval(timer);
    while (running) await new Promise((resolve) => setTimeout(resolve, 100));
    clearInterval(heartbeat);
    await db.workerLease.deleteMany({ where: { id: workerId } });
    await db.$disconnect();
  };
}

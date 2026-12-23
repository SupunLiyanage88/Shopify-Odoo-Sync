import { expect, test, vi } from "vitest";
import { fakeShopify } from "./shopify-fake";
import { activate, fakeOdoo, paid, shop } from "./fixtures";
import db from "../app/db.server";
import { runSyncCycle, startSyncWorker } from "../app/sync/worker.server";
import { getWorkerOwner, paidLines } from "../app/sync/jobs.server";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
test("overlapping cycles and restart never repeat a done delivery", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  await activate();
  await Promise.all([runSyncCycle(new Date()), runSyncCycle(new Date())]);
  await db.$disconnect();
  await runSyncCycle(new Date());
  expect(state.stock).toBe(8);
  expect(s.available).toBe(8);
  expect(state.creates).toBe(1);
});
test("a missing SKU recovers after Shopify and Odoo match, exactly once", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const { id } = await activate();
  const where = { id };
  const read = () => db.syncJob.findUniqueOrThrow({ where });
  s.currentSku = null;
  await db.syncJob.update({
    where,
    data: {
      lines: [
        { ...paid.lines[0], sku: null, name: "Blue shirt" },
        { ...paid.lines[0], sku: null, inventoryTracked: false, variantId: "" },
      ],
    },
  });
  await runSyncCycle(new Date());
  const blocked = await read();
  expect(blocked.status).toBe("blocked");
  expect(blocked.error).toContain("Blue shirt");
  await runSyncCycle(blocked.nextAttempt);
  const next = (await read()).nextAttempt;
  expect(next.getTime() - blocked.nextAttempt.getTime()).toBe(300_000);
  expect(s.mutations).toHaveLength(0);
  s.currentSku = "SKU-1";
  state.matches = 0;
  await runSyncCycle(next);
  expect((await read()).error).toContain("found 0");
  expect(state.creates).toBe(0);
  state.matches = 1;
  await runSyncCycle((await read()).nextAttempt);
  await runSyncCycle(new Date());
  expect((await read()).status).toBe("synced");
  expect(state.stock).toBe(8);
  expect(state.creates).toBe(1);
});

test.each([null, "SKU-2"])(
  "a blocked order delivers only undelivered lines after correcting %s",
  async (sku) => {
    const s = fakeShopify();
    const { state } = fakeOdoo();
    const { id } = await activate();
    const where = { id };
    const read = async () => {
      const job = await db.syncJob.findUniqueOrThrow({
        where,
        include: { progress: true, deliveries: true },
      });
      return { ...job, lines: paidLines(job) };
    };
    const variantId = "gid://shopify/ProductVariant/12";
    s.extraSkus = [{ id: variantId, sku }];
    state.stock = 15;
    await db.syncJob.update({
      where,
      data: {
        status: "blocked",
        error: "Missing SKU. Check Shopify.",
        nextAttempt: new Date(0),
        lines: [
          ...paid.lines,
          { variantId, sku, quantity: 1, inventoryTracked: true },
        ],
      },
    });
    await runSyncCycle(new Date());
    const partial = await read();
    expect(partial).toMatchObject({
      status: "blocked",
      resolved: null,
      deliveryId: null,
      lines: [{ completedDelivery: "WH/OUT/42" }, { sku }],
    });
    expect(state.stock).toBe(13);
    expect(s.available).toBe(13);
    await db.$disconnect();
    await runSyncCycle(partial.nextAttempt);
    expect(state.creates).toBe(1);
    expect(state.stock).toBe(13);

    const first = state.pickings[0];
    s.currentSku = "CHANGED-AFTER-DELIVERY";
    s.extraSkus[0].sku = "SKU-2";
    state.productSku = "SKU-2";
    await runSyncCycle((await read()).nextAttempt);
    await runSyncCycle(new Date());
    expect(await read()).toMatchObject({
      status: "synced",
      lines: [{ sku: "SKU-1" }, { sku: "SKU-2" }],
    });
    expect(state.pickings[1].origin).not.toBe(first.origin);
    expect((await read()).deliveries).toHaveLength(2);
    expect(state.creates).toBe(2);
    expect(state.stock).toBe(12);
  },
);

test("a deleted variant goes to review without stopping another order", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const { mapping, paidAt } = await activate();
  const job = await db.syncJob.create({
    data: {
      mapping: mapping!,
      paidAt,
      shop,
      orderId: "102",
      lines: [
        {
          ...paid.lines[0],
          sku: null,
          variantId: "gid://shopify/ProductVariant/999",
        },
      ],
      status: "blocked",
      error: "Missing SKU. Update Shopify to match an Odoo Internal Reference.",
      nextAttempt: new Date(0),
    },
  });
  state.stock = 15;
  await runSyncCycle(new Date());
  expect(
    (await db.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status,
  ).toBe("review");
  expect(state.creates).toBe(1);
  expect(s.available).toBe(13);
});

test("uninstall prevents queued jobs from mutating either inventory", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  await activate();
  await db.syncSettings.update({
    where: { shop },
    data: { installed: false, enabled: false, publishing: false },
  });
  await runSyncCycle(new Date());
  expect(state.stock).toBe(10);
  expect(s.mutations).toHaveLength(0);
});
test("another worker lease prevents mutations", async () => {
  fakeShopify();
  const { state } = fakeOdoo();
  await activate();
  await db.workerLease.upsert({
    where: { id: "sync" },
    create: {
      id: "sync",
      owner: "other",
      expiresAt: new Date(Date.now() + 60000),
    },
    update: { owner: "other", expiresAt: new Date(Date.now() + 60000) },
  });
  await runSyncCycle(new Date());
  expect(state.creates).toBe(0);
});

test("worker renews its online heartbeat while waiting for the next sync cycle", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  let stop: (() => Promise<void>) | undefined;
  const where = { id: `worker:${getWorkerOwner()}` };
  try {
    stop = await startSyncWorker();
    const initial = await db.workerLease.findUniqueOrThrow({ where });
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(async () => {
      const renewed = await db.workerLease.findUniqueOrThrow({ where });
      expect(renewed.expiresAt.getTime()).toBeGreaterThan(
        initial.expiresAt.getTime(),
      );
    });
    expect(
      (
        await db.workerLease.findUniqueOrThrow({ where: { id: "sync" } })
      ).expiresAt.getTime(),
    ).toBe(0);
  } finally {
    await stop?.();
    vi.useRealTimers();
  }
  expect(await db.workerLease.findUnique({ where })).toBeNull();
});
test("stock cycle logs its phase without leaking exception details", async () => {
  await activate();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const update = vi.spyOn(db.syncSettings, "update").mockImplementationOnce(() => {
    throw new Error("sensitive test detail");
  });
  try {
    await runSyncCycle(new Date(), "stock");
    expect(log).toHaveBeenCalledWith("[sync] Stock cycle failed", { phase: "heartbeat", errorType: "Error" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive test detail");
  } finally {
    update.mockRestore();
    log.mockRestore();
  }
});
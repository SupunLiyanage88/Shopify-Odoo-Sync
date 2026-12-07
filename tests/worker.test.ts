import { expect, test, vi } from "vitest";
import { fakeShopify } from "./shopify-fake";
import { activate, fakeOdoo, shop } from "./fixtures";
import db from "../app/db.server";
import { runSyncCycle, startSyncWorker } from "../app/sync/worker.server";
import { getWorkerOwner } from "../app/sync/jobs.server";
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

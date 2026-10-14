import { expect, test, vi } from "vitest";
import { fakeShopify } from "./shopify-fake";
import { activate, fakeOdoo, shop } from "./fixtures";
import db from "../app/db.server";
import { runSyncCycle } from "../app/sync/worker.server";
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

test("lease-release database failure cannot permanently freeze the next invocation", async () => {
  fakeShopify();
  const { state } = fakeOdoo();
  await activate();
  if (!process.env.DATABASE_URL?.endsWith("/.tmp/test.sqlite"))
    throw new Error("Disposable test database required.");
  await db.$executeRawUnsafe('DROP TABLE "WorkerLease"');
  try {
    await expect(runSyncCycle(new Date())).rejects.toThrow();
  } finally {
    await db.$executeRawUnsafe(
      'CREATE TABLE "WorkerLease" ("id" TEXT NOT NULL PRIMARY KEY, "owner" TEXT NOT NULL, "expiresAt" DATETIME NOT NULL)',
    );
  }
  await runSyncCycle(new Date());
  expect(state.creates).toBe(1);
  expect(state.stock).toBe(8);
});

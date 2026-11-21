import { expect, test, vi } from "vitest";
import { fakeShopify } from "./shopify-fake";
import { activate, fakeOdoo, shop, paid } from "./fixtures";
import db from "../app/db.server";
import { runSyncCycle } from "../app/sync/worker.server";
import { enqueuePaidOrder } from "../app/sync/jobs.server";
import { applySettingsAction } from "../app/sync/settings.server";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
test("complete paid sale, replay, restart, receipt and manual return flow", async () => {
  const s = fakeShopify();
  s.available = 7;
  const { state } = fakeOdoo();
  await activate();
  await runSyncCycle(new Date());
  expect(state.stock).toBe(8);
  expect(s.available).toBe(8);
  expect(state.creates).toBe(1);
  const job = await db.syncJob.findFirstOrThrow({ where: { shop } });
  expect(job.inventoryAfter).toMatchObject({
    odoo: { "SKU-1": 8 },
    shopify: { "gid://shopify/ProductVariant/9": 7 },
  });
  await enqueuePaidOrder(shop, "replayed", paid);
  await db.$disconnect();
  await runSyncCycle(new Date());
  expect(state.stock).toBe(8);
  expect(s.available).toBe(8);
  expect(state.creates).toBe(1);
  state.stock += 5;
  await runSyncCycle(new Date());
  expect(s.available).toBe(13);
  expect(
    (await db.syncJob.findUniqueOrThrow({ where: { id: job.id } }))
      .inventoryAfter,
  ).toEqual(job.inventoryAfter);
  s.refunded = true;
  s.committed = 0;
  s.outstanding = false;
  await runSyncCycle(new Date());
  const hold = await db.productReview.findFirstOrThrow({
    where: { shop, clearedAt: null },
  });
  state.stock += 2;
  await runSyncCycle(new Date());
  expect(s.available).toBe(13);
  const form = new FormData();
  form.set("intent", "confirmManualCorrection");
  form.set("id", hold.id);
  form.set("acknowledge", "yes");
  await applySettingsAction(shop, form);
  await runSyncCycle(new Date());
  expect(s.available).toBe(15);
  expect(state.stock).toBe(15);
  expect(state.creates).toBe(1);
  expect(state.validates).toBe(1);
  expect(
    state.calls.some(
      (c) => c.model === "product.product" && c.method === "create",
    ),
  ).toBe(false);
});

test("a failed Shopify balance read preserves the completed delivery and Odoo balance", async () => {
  const shopify = fakeShopify();
  shopify.failPaidAvailability = true;
  const { state } = fakeOdoo();
  await activate();
  await runSyncCycle(new Date());
  const job = await db.syncJob.findFirstOrThrow({ where: { shop } });
  expect(job.status).toBe("synced");
  expect(job.inventoryAfter).toMatchObject({
    odoo: { "SKU-1": 8 },
    shopify: {},
  });
  expect(state.validates).toBe(1);
});

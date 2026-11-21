import { fakeShopify } from "./shopify-fake";
import { expect, test, vi } from "vitest";
import db from "../app/db.server";
import { activate, fakeOdoo, shop } from "./fixtures";
import { processOdooDelivery } from "../app/sync/odoo.server";
import { publishInventory } from "../app/sync/shopify.server";
import { withExecutionDeadline } from "../app/sync/execution.server";
import { unauthenticated } from "../app/shopify.server";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
test("expired invocation preserves untouched paid-job attempts and status", async () => {
  fakeShopify();
  fakeOdoo();
  const job = await activate();
  await expect(
    withExecutionDeadline(Date.now() - 1, () => processOdooDelivery(job.id)),
  ).rejects.toThrow("time limit");
  expect(await db.syncJob.findUnique({ where: { id: job.id } })).toMatchObject({
    status: "queued",
    attempts: 0,
    intent: null,
  });
});
test("deadline during Shopify session lookup records an unsent update without a review hold", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const job = await activate();
  await processOdooDelivery(job.id);
  state.stock = 12;
  let clock = Date.now();
  const end = clock + 1000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  const original = unauthenticated.admin.bind(unauthenticated);
  vi.spyOn(unauthenticated, "admin").mockImplementation(async (store) => {
    const result = await original(store);
    if (await db.inventoryPublish.count({ where: { status: "pending" } }))
      clock = end + 1;
    return result;
  });
  await expect(
    withExecutionDeadline(end, () => publishInventory(shop)),
  ).rejects.toThrow("time limit");
  expect(s.mutations).toHaveLength(0);
  expect(await db.productReview.count()).toBe(0);
  expect(await db.inventoryPublish.findFirst()).toMatchObject({
    status: "not_sent",
  });
});

import { expect, test, vi } from "vitest";
import { fakeShopify } from "./shopify-fake";
import { activate, fakeOdoo, paid, shop } from "./fixtures";
import db from "../app/db.server";
import {
  paidLines,
  recordReview,
  enqueuePaidOrder,
} from "../app/sync/jobs.server";
import {
  processDueDeliveries,
  processOdooDelivery,
} from "../app/sync/odoo.server";
import { recoverSkuOrders } from "../app/sync/sku-recovery.server";
import { applySettingsAction } from "../app/sync/settings.server";

vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));

const variant = (id: number) => "gid://shopify/ProductVariant/" + id;
const item = (id: number, sku: string | null) => ({
  ...paid.lines[0],
  variantId: variant(id),
  sku,
  quantity: 1,
});
async function order(...extra: ReturnType<typeof item>[]) {
  const { id } = await activate();
  const where = { id };
  await db.syncJob.update({
    where,
    data: { lines: [...paid.lines, ...extra] },
  });
  const read = () =>
    db.syncJob.findUniqueOrThrow({
      where,
      include: { progress: true, deliveries: { orderBy: { batch: "asc" } } },
    });
  const run = () => processOdooDelivery(id);
  return { id, run, read };
}
async function confirm(whole = false) {
  const hold = await db.productReview.findFirstOrThrow({
    where: { clearedAt: null },
  });
  const form = new FormData();
  form.set("id", hold.id);
  form.set("intent", "confirmManualCorrection");
  form.set("acknowledge", "yes");
  if (whole) form.set("wholeOrder", "yes");
  await applySettingsAction(shop, form);
}

test.each(["loseCreate", "loseValidate"] as const)(
  "three batches recover %s without replaying earlier deliveries",
  async (fault) => {
    const s = fakeShopify();
    const { state } = fakeOdoo();
    const { read, run } = await order(item(12, null), item(13, null));
    s.extraSkus = [
      { id: variant(12), sku: null },
      { id: variant(13), sku: null },
    ];
    await run();
    const first = await read();
    expect(first.batchCount).toBe(1);
    expect(first.deliveries[0].inventory).toMatchObject({
      odoo: { "SKU-1": 8 },
    });
    s.extraSkus[0].sku = "B";
    state.extraProducts = [
      { id: 11, default_code: "B" },
      { id: 12, default_code: "C" },
    ];
    await recoverSkuOrders(shop, first.nextAttempt);
    state[fault] = true;
    await run();
    await db.$disconnect();
    await run();
    const second = await read();
    expect(second.batchCount).toBe(2);
    expect(second.deliveries[0]).toEqual(first.deliveries[0]);
    expect(paidLines(second)[2].completedDelivery).toBeUndefined();
    s.extraSkus[1].sku = "C";
    await recoverSkuOrders(shop, second.nextAttempt);
    await run();
    await run();
    const result = await read();
    expect(result.status).toBe("synced");
    expect(result.lines).toEqual(first.lines);
    expect(result.deliveries.map((d) => d.deliveryId)).toEqual([42, 43, 44]);
    expect(result.deliveries.map((d) => d.items)).toEqual([
      [{ position: 0, quantity: 2, variantId: variant(9), sku: "SKU-1" }],
      [{ position: 1, quantity: 1, variantId: variant(12), sku: "B" }],
      [{ position: 2, quantity: 1, variantId: variant(13), sku: "C" }],
    ]);
    expect(state.stock).toBe(6);
    expect(state.validates).toBe(3);
  },
);

test("duplicate references, unsupported tracking and shortages hold only the affected items", async () => {
  fakeShopify();
  const { state } = fakeOdoo();
  state.extraProducts = [
    { id: 11, default_code: "LOW", free_qty: 1 },
    { id: 12, default_code: "LOT", tracking: "lot" },
    { id: 13, default_code: "DUPE" },
    { id: 14, default_code: "DUPE" },
  ];
  const { run, read } = await order(
    item(12, "LOW"),
    item(12, "LOW"),
    item(13, "LOT"),
    item(14, "DUPE"),
  );
  await run();
  const job = await read();
  expect(job.status).toBe("blocked");
  expect(state.stock).toBe(8);
  const lines = paidLines(job);
  expect(lines[1].issue).toMatch(/Insufficient/);
  expect(lines[2].issue).toEqual(lines[1].issue);
  expect(lines[3].issue).toMatch(/kits/);
  expect(lines[4].issue).toMatch(/found 2/);
  expect(job.deliveries[0].items).toHaveLength(1);
});

test("two workers reading the same order cannot both create a picking", async () => {
  fakeShopify();
  const { state } = fakeOdoo();
  const { run, read } = await order(item(12, null));
  await Promise.all([run(), run()]);
  expect(state.creates).toBe(1);
  expect((await read()).batchCount).toBe(1);
});

test("refund before validation stops further writes and keeps unresolved delivery on hold", async () => {
  fakeShopify();
  const { state } = fakeOdoo();
  const { run, read } = await order(item(12, null));
  state.beforeRequest = async (model, method) => {
    if (model === "stock.move" && method === "write")
      await recordReview(shop, "refund:1", "101", paid.lines, "Refund");
  };
  await run();
  expect(state.validates).toBe(0);
  expect(await read()).toMatchObject({
    status: "review",
    intent: "quantities",
  });
  await expect(confirm()).rejects.toThrow(/every pending/);
  expect(await db.productReview.count({ where: { clearedAt: null } })).toBe(1);
  await confirm(true);
  expect((await read()).status).toBe("manual");
});

test("refund after validation preserves the delivery and clearing it leaves unrelated lines pending", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const { run, read } = await order(item(12, null));
  state.onStockRead = async () =>
    recordReview(shop, "refund:2", "101", paid.lines, "Refund");
  await run();
  state.onStockRead = undefined;
  expect(await read()).toMatchObject({ status: "review", batchCount: 1 });
  await confirm();
  const job = await read();
  expect(job.status).toBe("blocked");
  expect(paidLines(job)[1].manual).toBeUndefined();
  s.extraSkus = [{ id: variant(12), sku: "B" }];
  state.extraProducts = [{ id: 12, default_code: "B" }];
  const form = new FormData();
  form.set("intent", "retryJob");
  form.set("id", job.id);
  await applySettingsAction(shop, form);
  await run();
  expect((await read()).status).toBe("synced");
  expect(state.stock).toBe(7);
});

test("a duplicate corrected Shopify SKU cannot deduct a second variant", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const { run, read } = await order(item(12, null));
  await run();
  s.extraSkus = [{ id: variant(12), sku: "SKU-1" }];
  await recoverSkuOrders(shop, (await read()).nextAttempt);
  expect((await read()).status).toBe("review");
  await run();
  expect(state.stock).toBe(8);
});

test("repeated blank checks back off to one hour without Odoo writes", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const { run, read } = await order(item(12, null));
  s.extraSkus = [{ id: variant(12), sku: null }];
  await run();
  for (const minutes of [5, 10, 20, 40, 60, 60]) {
    const now = (await read()).nextAttempt;
    await recoverSkuOrders(shop, now);
    expect((await read()).nextAttempt.getTime() - now.getTime()).toBe(
      minutes * 60000,
    );
  }
  expect(state.creates).toBe(1);
});

test("one mapping shares a product lookup across orders without sharing delivery identities", async () => {
  fakeShopify();
  const { state } = fakeOdoo();
  await activate();
  await enqueuePaidOrder(shop, "second", { ...paid, orderId: "102" });
  await processDueDeliveries(shop, new Date(Date.now() + 5000));
  expect(
    state.calls.filter(
      (c) => c.model === "product.product" && c.method === "search_read",
    ),
  ).toHaveLength(1);
  expect(state.stock).toBe(6);
  expect(state.pickings[0].origin).not.toBe(state.pickings[1].origin);
});

test("a changed SKU needs approval while another corrected line can finish", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const { run, read } = await order(item(12, "OLD"), item(13, null));
  await run();
  s.extraSkus = [
    { id: variant(12), sku: "NEW" },
    { id: variant(13), sku: "C" },
  ];
  state.extraProducts = [
    { id: 11, default_code: "NEW" },
    { id: 12, default_code: "C" },
  ];
  await recoverSkuOrders(shop, (await read()).nextAttempt);
  await run();
  const job = await read();
  expect(job.status).toBe("review");
  expect(paidLines(job)[1]).toMatchObject({ sku: "OLD", review: true });
  expect(paidLines(job)[2].completedDelivery).toBe("WH/OUT/43");
  const form = new FormData();
  form.set("intent", "retryJob");
  form.set("id", job.id);
  await expect(applySettingsAction(shop, form)).rejects.toThrow(/changed/);
  form.set("approveSkuChange", "yes");
  await applySettingsAction(shop, form);
  await run();
  expect((await read()).status).toBe("synced");
  expect(state.stock).toBe(6);
});

test("a cancellation invalidates queued corrections and cannot replay undelivered items", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const { run, read } = await order(item(12, null));
  await run();
  s.extraSkus = [{ id: variant(12), sku: "B" }];
  await recoverSkuOrders(shop, (await read()).nextAttempt);
  await recordReview(shop, "cancel:101", "101", paid.lines, "Cancelled");
  await run();
  await confirm();
  await run();
  expect((await read()).status).toBe("manual");
  expect(state.stock).toBe(8);
  expect(state.creates).toBe(1);
});

test("concurrent duplicate receipts and replayed payments only enqueue one order", async () => {
  await activate();
  const payment = { ...paid, orderId: "103" };
  const results = await Promise.all(
    ["one", "two", "one", "three"].map((receipt) =>
      enqueuePaidOrder(shop, receipt, payment),
    ),
  );
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await db.syncJob.count({ where: { orderId: "103" } })).toBe(1);
});

test("a late payment cannot reopen a cancelled order that was reconciled manually", async () => {
  await activate();
  await recordReview(shop, "cancel:104", "104", paid.lines, "Cancelled");
  await expect(confirm()).rejects.toThrow(/unavailable/);
  await confirm(true);
  const job = await enqueuePaidOrder(shop, "late", { ...paid, orderId: "104" });
  expect(job?.status).toBe("manual");
});

import { expect, test } from "vitest";
import db from "../app/db.server";
import { activate, shop } from "./fixtures";
import { handleOrderEvent } from "../app/sync/jobs.server";
const payload = {
  admin_graphql_api_id: "gid://shopify/Order/200",
  updated_at: new Date().toISOString(),
  line_items: [
    {
      variant_id: "9",
      sku: "SKU-1",
      quantity: 2,
      variant_inventory_management: "shopify",
      gift_card: false,
    },
  ],
};
test("verified paid event persists one job before acknowledgement and preserves string IDs", async () => {
  await activate();
  await handleOrderEvent(shop, "receipt-1", "ORDERS_PAID", payload);
  await handleOrderEvent(shop, "receipt-2", "ORDERS_PAID", payload);
  expect(await db.syncJob.count({ where: { orderId: "200" } })).toBe(1);
  expect(await db.webhookReceipt.count({ where: { shop } })).toBe(3);
});
test("cancellation creates persistent review hold without Odoo stock reversal", async () => {
  await activate();
  await handleOrderEvent(shop, "cancel-1", "ORDERS_CANCELLED", payload);
  expect(await db.productReview.count({ where: { clearedAt: null } })).toBe(1);
  expect(await db.syncJob.count()).toBe(1);
});
test("unmatched refund pauses all publishing rather than being ignored", async () => {
  await activate();
  await handleOrderEvent(shop, "refund-1", "REFUNDS_CREATE", {
    id: "7",
    order_id: "101",
    refund_line_items: [],
  });
  expect(await db.productReview.findFirst({ where: { shop } })).toMatchObject({
    sku: null,
    clearedAt: null,
  });
});
test("unsafe numeric IDs are rejected instead of silently rounding", async () => {
  await activate();
  await expect(
    handleOrderEvent(shop, "bad", "ORDERS_PAID", {
      ...payload,
      admin_graphql_api_id: undefined,
      id: 9007199254740992,
    }),
  ).rejects.toThrow();
});

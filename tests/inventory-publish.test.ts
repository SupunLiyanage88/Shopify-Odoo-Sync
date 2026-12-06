import { expect, test, vi } from "vitest";
import { fakeShopify } from "./shopify-fake";
import { activate, fakeOdoo, shop } from "./fixtures";
import db from "../app/db.server";
import { processOdooDelivery } from "../app/sync/odoo.server";
import { publishInventory, reconcileOrders } from "../app/sync/shopify.server";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
test("paid order is deducted once and reverse sync does not deduct Shopify twice", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  await publishInventory(shop);
  expect(state.stock).toBe(8);
  expect(s.available).toBe(8);
  expect(state.creates).toBe(1);
});
test("warehouse free stock is published without double subtracting processed commitments", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  state.stock = 12;
  state.reserved = 3;
  await publishInventory(shop);
  expect(s.available).toBe(9);
  expect(s.mutations[0].input.quantities[0]).toMatchObject({
    quantity: 9,
    changeFromQuantity: 8,
    locationId: "gid://shopify/Location/5",
  });
  expect(
    await db.syncVariant.findFirst({ where: { shop, kind: "inventory" } }),
  ).toMatchObject({
    sku: "SKU-1",
    status: "synced",
    name: "Shopify item",
    odooName: "Item",
    source: "9",
    current: "9",
    target: "9",
    issue: null,
  });
});
test("unpaid commitments remain excluded from sellable Odoo stock", async () => {
  const s = fakeShopify();
  s.paid = false;
  const { state } = fakeOdoo();
  await activate();
  await db.syncJob.deleteMany();
  state.stock = 10;
  await publishInventory(shop);
  expect(s.available).toBe(8);
  expect(
    (await db.syncSettings.findUniqueOrThrow({ where: { shop } })).error,
  ).toBeNull();
});
test("unknown commitments fail closed rather than restoring stock", async () => {
  const s = fakeShopify();
  s.unknown = true;
  fakeOdoo();
  await activate();
  await db.syncJob.deleteMany();
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
  expect(
    (await db.syncSettings.findUniqueOrThrow({ where: { shop } })).error,
  ).toBeTruthy();
});
test("failed deductions and duplicate SKUs block publication", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  state.insufficient = true;
  await processOdooDelivery(j.id);
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
  await db.syncJob.update({ where: { id: j.id }, data: { status: "synced" } });
  s.duplicate = true;
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
});
test("compare-and-set conflict never forces inventory", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  state.stock = 20;
  s.conflict = true;
  await publishInventory(shop);
  expect(s.available).toBe(8);
  expect((await db.inventoryPublish.findFirstOrThrow()).status).toBe(
    "conflict",
  );
});
test("reconciliation failure leaves checkpoint intact and blocks publication", async () => {
  const s = fakeShopify();
  s.failScan = true;
  fakeOdoo();
  await activate();
  await expect(reconcileOrders(shop)).rejects.toThrow();
  expect(
    (await db.syncSettings.findUniqueOrThrow({ where: { shop } })).checkpoint,
  ).toBeNull();
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
});
test("refund pauses publishing until manual Odoo return and review", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  s.refunded = true;
  s.committed = 0;
  s.outstanding = false;
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
  expect(
    await db.productReview.count({ where: { clearedAt: null } }),
  ).toBeGreaterThan(0);
  state.stock = 10;
  await db.productReview.updateMany({ data: { clearedAt: new Date() } });
  await publishInventory(shop);
  expect(s.available).toBe(10);
});
test("negative free stock publishes zero", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  state.stock = -2;
  await publishInventory(shop);
  expect(s.available).toBe(0);
});
test("turning publishing off during a cycle prevents the outgoing Shopify write", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  state.stock = 12;
  state.onStockRead = async () => {
    await db.syncSettings.update({
      where: { shop },
      data: { publishing: false },
    });
  };
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
});
test("changed commitment identity with unchanged quantity blocks stale publication", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  state.stock = 12;
  state.onStockRead = async () => {
    s.orderId = "gid://shopify/Order/102";
  };
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
});
test("a refund hold arriving during stock reads prevents publication", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const j = await activate();
  await processOdooDelivery(j.id);
  state.stock = 12;
  state.onStockRead = async () => {
    await db.productReview.upsert({
      where: { shop_eventKey: { shop, eventKey: "during" } },
      create: {
        shop,
        eventKey: "during",
        orderId: "101",
        sku: "SKU-1",
        reason: "Refund",
      },
      update: {},
    });
  };
  await publishInventory(shop);
  expect(s.mutations).toHaveLength(0);
});

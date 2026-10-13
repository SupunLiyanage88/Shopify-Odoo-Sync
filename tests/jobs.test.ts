import { expect, test } from "vitest";
import db from "../app/db.server";
import { enqueuePaidOrder } from "../app/sync/jobs.server";
const shop = "test.myshopify.com";
const mapping = {
  warehouseId: 1,
  companyId: 1,
  operationId: 2,
  sourceId: 3,
  destinationId: 4,
  locationId: "gid://shopify/Location/5",
};
const order = {
  orderId: "9007199254740993",
  paidAt: new Date("2026-10-13T10:00:00Z"),
  lines: [
    {
      variantId: "gid://shopify/ProductVariant/9",
      sku: "SKU-1",
      quantity: 2,
      inventoryTracked: true,
    },
  ],
};
async function activate() {
  await db.syncSettings.create({
    data: {
      shop,
      enabled: true,
      mapping,
      activatedAt: new Date("2026-10-13T09:00:00Z"),
    },
  });
}
test("same order with different receipts creates one durable job", async () => {
  await activate();
  const first = await enqueuePaidOrder(shop, "a", order);
  await enqueuePaidOrder(shop, "b", order);
  await enqueuePaidOrder(shop, "a", order);
  expect(await db.syncJob.count()).toBe(1);
  expect(first?.orderId).toBe("9007199254740993");
});
test("restart retains delivery reference and original warehouse", async () => {
  await activate();
  const job = await enqueuePaidOrder(shop, "a", order);
  await db.syncJob.update({ where: { id: job!.id }, data: { deliveryId: 42 } });
  await db.syncSettings.update({
    where: { shop },
    data: { mapping: { ...mapping, warehouseId: 99 } },
  });
  await db.$disconnect();
  const saved = await db.syncJob.findUniqueOrThrow({ where: { id: job!.id } });
  expect(saved.deliveryId).toBe(42);
  expect(saved.mapping).toEqual(mapping);
});
test("disabled and pre-activation payments do not queue", async () => {
  await activate();
  expect(
    await enqueuePaidOrder(shop, "old", {
      ...order,
      paidAt: new Date("2026-10-12"),
    }),
  ).toBeNull();
  await db.syncSettings.update({ where: { shop }, data: { enabled: false } });
  expect(await enqueuePaidOrder(shop, "off", order)).toBeNull();
  expect(await db.syncJob.count()).toBe(0);
});

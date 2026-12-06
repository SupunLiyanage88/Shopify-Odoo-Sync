import { expect, test, vi } from "vitest";
import { fakeShopify } from "./shopify-fake";
import { activate, shop, mapping, fakeOdoo } from "./fixtures";
import db from "../app/db.server";
import { applySettingsAction } from "../app/sync/settings.server";
const form = (values: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.set(k, v);
  return f;
};

test("checking stock returns the scanned balances for display without another scan", async () => {
  fakeShopify();
  fakeOdoo();
  await activate();
  const result = await applySettingsAction(shop, form({ intent: "preview" }));
  expect(await db.syncSettings.findUnique({ where: { shop } })).toMatchObject({
    inventoryMatchCount: 1,
  });
  expect(result).toMatchObject({
    preview: [expect.objectContaining({ sku: "SKU-1", odoo: 10, error: null })],
  });
});

test("verifying connections returns the choices for the location form", async () => {
  fakeShopify();
  fakeOdoo();
  await activate();
  const result = await applySettingsAction(shop, form({ intent: "check" }));
  expect(result).toMatchObject({
    warehouses: [expect.objectContaining({ warehouseId: mapping.warehouseId })],
    locations: [expect.objectContaining({ id: mapping.locationId })],
  });
});
test("publishing requires live test acknowledgement and verified preview", async () => {
  await activate();
  vi.stubEnv("LIVE_TEST_CONFIRMED", "false");
  await expect(
    applySettingsAction(
      shop,
      form({ intent: "enable", publish: "yes", acknowledge: "yes" }),
    ),
  ).rejects.toThrow(/test/i);
});
test("another shop job cannot be retried and locations stay pinned", async () => {
  const j = await activate();
  await expect(
    applySettingsAction(
      "other.myshopify.com",
      form({ intent: "retryJob", id: j.id }),
    ),
  ).rejects.toThrow();
  await db.syncJob.update({
    where: { id: j.id },
    data: { status: "blocked", deliveryId: 42 },
  });
  await applySettingsAction(shop, form({ intent: "retryJob", id: j.id }));
  expect(await db.syncJob.findUnique({ where: { id: j.id } })).toMatchObject({
    deliveryId: 42,
    mapping,
  });
});
test("operator only clears the exact reviewed hold and newer refunds remain held", async () => {
  await activate();
  const first = await db.productReview.create({
    data: {
      shop,
      eventKey: "r1",
      orderId: "101",
      sku: "SKU-1",
      reason: "refund",
    },
  });
  await db.productReview.create({
    data: {
      shop,
      eventKey: "r2",
      orderId: "101",
      sku: "SKU-1",
      reason: "refund",
    },
  });
  await applySettingsAction(
    shop,
    form({
      intent: "confirmManualCorrection",
      id: first.id,
      acknowledge: "yes",
    }),
  );
  expect(await db.productReview.count({ where: { clearedAt: null } })).toBe(1);
});
test("retry refreshes a missing SKU before delivery creation without changing paid quantity", async () => {
  fakeShopify();
  const j = await activate();
  await db.syncJob.update({
    where: { id: j.id },
    data: {
      status: "blocked",
      lines: [
        {
          variantId: "gid://shopify/ProductVariant/9",
          sku: null,
          quantity: 2,
          inventoryTracked: true,
        },
      ],
    },
  });
  await applySettingsAction(shop, form({ intent: "retryJob", id: j.id }));
  expect(
    (await db.syncJob.findUniqueOrThrow({ where: { id: j.id } })).lines,
  ).toEqual([
    {
      variantId: "gid://shopify/ProductVariant/9",
      sku: "SKU-1",
      quantity: 2,
      inventoryTracked: true,
    },
  ]);
});

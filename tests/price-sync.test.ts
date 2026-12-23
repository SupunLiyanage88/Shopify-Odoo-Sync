import { expect, test, vi } from "vitest";
import db from "../app/db.server";
import { applySettingsAction } from "../app/sync/settings.server";
import { runSyncCycle } from "../app/sync/worker.server";
import { fakeOdoo, mapping, shop } from "./fixtures";
import { loader as catalog } from "../app/routes/app.sync-products";

const graphql = vi.hoisted(() => vi.fn());
const admin = vi.hoisted(() => vi.fn());
vi.mock("../app/shopify.server", () => ({
  unauthenticated: { admin },
  authenticate: { admin: async () => ({ session: { shop } }) },
}));
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));

const variantId = "gid://shopify/ProductVariant/9";
const productId = "gid://shopify/Product/1";
const settings = () => db.syncSettings.findUniqueOrThrow({ where: { shop } });

function submit(intent: string, acknowledge = "") {
  const form = new FormData();
  form.set("intent", intent);
  form.set("acknowledge", acknowledge);
  return applySettingsAction(shop, form);
}

async function setup() {
  const { state } = fakeOdoo();
  const variant = {
    id: variantId,
    sku: "SKU-1",
    price: "20.00",
    product: { id: productId, isGiftCard: false },
  };
  const shopify = {
    currency: "USD",
    writable: true,
    duplicate: false,
    lost: false,
    rejectPrice: false,
    failOrders: false,
    disableBeforeWrite: false,
  };
  let catalogRead = false;
  const writes = vi.fn();
  const pageInfo = { hasNextPage: false };
  graphql.mockReset();
  admin.mockReset();
  admin.mockImplementation(async () => {
    if (shopify.disableBeforeWrite && catalogRead) {
      shopify.disableBeforeWrite = false;
      await submit("disablePrices");
    }
    return { admin: { graphql } };
  });
  graphql.mockImplementation(async (query: string, { variables }) => {
    if (query.includes("PriceShop")) {
      return Response.json({
        data: {
          shop: { currencyCode: shopify.currency },
          currentAppInstallation: {
            accessScopes: shopify.writable
              ? [{ handle: "write_products" }]
              : [],
          },
        },
      });
    }
    if (query.includes("PriceVariants")) {
      catalogRead = shopify.disableBeforeWrite;
      const duplicatePage = shopify.duplicate && !variables.cursor;
      const node = variables.cursor
        ? { ...variant, id: "gid://shopify/ProductVariant/10" }
        : variant;
      return Response.json({
        data: {
          productVariants: {
            nodes: [node],
            pageInfo: duplicatePage
              ? { hasNextPage: true, endCursor: "next" }
              : pageInfo,
          },
        },
      });
    }
    if (query.includes("productVariantsBulkUpdate")) {
      writes(variables);
      if (shopify.rejectPrice) {
        return Response.json({
          data: {
            productVariantsBulkUpdate: {
              userErrors: [{ code: "INVALID_VALUE" }],
              productVariants: null,
            },
          },
        });
      }
      variant.price = variables.variants[0].price;
      if (shopify.lost) throw new Error("Connection lost after update");
      return Response.json({
        data: {
          productVariantsBulkUpdate: {
            userErrors: [],
            productVariants: [variant],
          },
        },
      });
    }
    if (query.includes("ReconcileOrders")) {
      if (shopify.failOrders) throw new Error("Order scan failed");
      return Response.json({ data: { orders: { nodes: [], pageInfo } } });
    }
    throw new Error("Unexpected Shopify request");
  });
  await db.syncSettings.create({
    data: {
      shop,
      enabled: true,
      mapping,
      checkedAt: new Date(),
      activatedAt: new Date(Date.now() - 60000),
    },
  });
  return { state, shopify, writes };
}

test("preview is read-only and enabled sync publishes only changed variant prices", async () => {
  const { state, writes } = await setup();
  state.tracking = "serial";
  await runSyncCycle(new Date());
  expect(writes).not.toHaveBeenCalled();
  await expect(submit("enablePrices", "yes")).rejects.toThrow(/preview/i);
  expect(await submit("previewPrices")).toMatchObject({
    pricePreview: [
      {
        sku: "SKU-1",
        currentPrice: "20.00",
        targetPrice: "23.00",
        currency: "USD",
        error: null,
      },
    ],
  });
  expect(writes).not.toHaveBeenCalled();
  await expect(submit("enablePrices")).rejects.toThrow(/acknowledge/i);
  await submit("enablePrices", "yes");
  await runSyncCycle(new Date());
  const result = await catalog({
    request: new Request("https://app.example/app/sync-products?kind=price"),
  } as never);
  expect(await result.json()).toMatchObject({
    enabled: true,
    rows: [
      {
        sku: "SKU-1",
        status: "synced",
        current: "23.00",
        source: "23.00",
        lastChange: { previous: "20.00", target: "23.00", currency: "USD" },
      },
    ],
  });
  await runSyncCycle(new Date());
  expect(writes).toHaveBeenCalledExactlyOnceWith({
    productId,
    variants: [{ id: variantId, price: "23.00" }],
  });
  expect(await db.pricePublish.findMany({ where: { shop } })).toMatchObject([
    {
      sku: "SKU-1",
      previous: "20.00",
      target: "23.00",
      currency: "USD",
      status: "synced",
    },
  ]);
  expect((await settings()).priceMatchCount).toBe(1);
  state.salesPrice = 31.125;
  await runSyncCycle(new Date());
  expect(writes).toHaveBeenLastCalledWith({
    productId,
    variants: [{ id: variantId, price: "31.13" }],
  });
  await submit("disablePrices");
  state.salesPrice = 42;
  await runSyncCycle(new Date());
  expect(writes).toHaveBeenCalledTimes(2);
  expect(await settings()).toMatchObject({
    enabled: true,
    pricePublishing: false,
    pricePreviewAt: null,
  });
});

test("duplicate and zero prices are blocked, and currency mismatches prevent activation", async () => {
  const { state, shopify, writes } = await setup();
  shopify.duplicate = true;
  const duplicate = await submit("previewPrices");
  expect(duplicate.pricePreview).toHaveLength(2);
  expect(
    duplicate.pricePreview?.every((row) => /duplicate/i.test(row.error ?? "")),
  ).toBe(true);
  expect((await settings()).pricePreviewAt).toBeNull();
  shopify.duplicate = false;
  state.salesPrice = 0;
  expect((await submit("previewPrices")).pricePreview?.[0].error).toMatch(
    /positive/i,
  );
  expect((await settings()).pricePreviewAt).toBeNull();
  shopify.currency = "EUR";
  await expect(submit("previewPrices")).rejects.toThrow(/currency/i);
  expect(writes).not.toHaveBeenCalled();
});

test("fractional Odoo variant extras round to Shopify currency precision", async () => {
  const { state } = await setup();
  state.salesPrice = 1.2 + 0.005;
  expect((await submit("previewPrices")).pricePreview?.[0].targetPrice).toBe(
    "1.21",
  );
});

test("permission is required and the next cycle checks current prices after a lost response", async () => {
  const { shopify, writes } = await setup();
  await submit("previewPrices");
  shopify.writable = false;
  await expect(submit("enablePrices", "yes")).rejects.toThrow(/write_products/);
  shopify.writable = true;
  await submit("enablePrices", "yes");
  shopify.lost = true;
  await runSyncCycle(new Date());
  expect((await settings()).priceError).toMatch(/Shopify/i);
  expect(await db.pricePublish.findMany({ where: { shop } })).toMatchObject([
    { status: "uncertain" },
  ]);
  await runSyncCycle(new Date());
  expect((await settings()).priceError).toBeNull();
  expect(writes).toHaveBeenCalledTimes(1);
});

test("price publishing handles rejected updates independently of order errors", async () => {
  const { shopify, state, writes } = await setup();
  await submit("previewPrices");
  await submit("enablePrices", "yes");

  shopify.failOrders = true;
  shopify.rejectPrice = true;
  await runSyncCycle(new Date());
  expect(await settings()).toMatchObject({
    error: expect.stringMatching(/Shopify/),
    priceError: expect.stringMatching(/INVALID_VALUE/),
    priceUpdatedAt: null,
  });

  shopify.rejectPrice = false;
  state.salesPrice = 28;
  await runSyncCycle(new Date());
  expect(writes).toHaveBeenLastCalledWith({
    productId,
    variants: [{ id: variantId, price: "28.00" }],
  });
  expect(await settings()).toMatchObject({
    priceError: null,
    priceUpdatedAt: expect.any(Date),
  });

  await submit("disable");
  expect(await settings()).toMatchObject({
    enabled: false,
    pricePublishing: false,
    pricePreviewAt: null,
  });
});

test("disabling prices during Shopify session acquisition cancels the pending write", async () => {
  const { shopify, writes } = await setup();
  await submit("previewPrices");
  await submit("enablePrices", "yes");
  shopify.disableBeforeWrite = true;
  await runSyncCycle(new Date());
  expect(writes).not.toHaveBeenCalled();
  expect((await settings()).pricePublishing).toBe(false);
});

test("a scheduled price-only run does not spend its budget reconciling orders", async () => {
  const { writes } = await setup();
  await submit("previewPrices");
  await submit("enablePrices", "yes");
  graphql.mockClear();

  await runSyncCycle(new Date(), "prices");

  expect(writes).toHaveBeenCalledTimes(1);
  expect(graphql.mock.calls.some(([query]) => query.includes("ReconcileOrders"))).toBe(false);
  expect(await settings()).toMatchObject({
    priceError: null,
    priceUpdatedAt: expect.any(Date),
  });
});

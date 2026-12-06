import { fakeShopify } from "./shopify-fake";
import { expect, test, vi } from "vitest";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../app/shopify.server";
import db from "../app/db.server";
import * as shopifySync from "../app/sync/shopify.server";
import * as odooSync from "../app/sync/odoo.server";
import { action } from "../app/routes/webhooks.orders";
import { action as uninstall } from "../app/routes/webhooks.app.uninstalled";
import { activate, shop, fakeOdoo } from "./fixtures";
import {
  loader as appLoader,
  action as appAction,
} from "../app/routes/app._index";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
test("unverified webhooks cannot persist jobs or holds", async () => {
  vi.mocked(authenticate.webhook).mockRejectedValue(
    new Response("Invalid signature", { status: 401 }),
  );
  await expect(
    action({
      request: new Request("https://app.example.com/webhooks/orders", {
        method: "POST",
        body: "{}",
      }),
      params: {},
      context: {},
    } as ActionFunctionArgs),
  ).rejects.toMatchObject({ status: 401 });
  expect(await db.syncJob.count()).toBe(0);
  expect(await db.productReview.count()).toBe(0);
});
test("setup loader shows safe status without returning credentials", async () => {
  fakeShopify();
  fakeOdoo();
  await activate();
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  vi.stubEnv("ODOO_API_KEY", "private-odoo-key");
  vi.stubEnv("SHOPIFY_API_SECRET", "private-shopify-secret");
  const result = await appLoader({
    request: new Request("https://app.example.com/app"),
    params: {},
    context: {},
  } as LoaderFunctionArgs);
  expect(result).toMatchObject({ settings: { enabled: true } });
  expect(JSON.stringify(result)).not.toContain("private-odoo-key");
  expect(JSON.stringify(result)).not.toContain("private-shopify-secret");
});

test("opening a configured dashboard does not wait for external APIs", async () => {
  fakeShopify();
  fakeOdoo();
  await activate();
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  const preview = vi
    .spyOn(shopifySync, "inventoryPreview")
    .mockResolvedValue([]);
  const warehouses = vi
    .spyOn(odooSync, "checkOdooConnection")
    .mockResolvedValue([]);
  const locations = vi
    .spyOn(shopifySync, "loadLocations")
    .mockResolvedValue([]);
  await appLoader({
    request: new Request("https://app.example.com/app"),
    params: {},
    context: {},
  } as LoaderFunctionArgs);
  expect(preview).not.toHaveBeenCalled();
  expect(warehouses).not.toHaveBeenCalled();
  expect(locations).not.toHaveBeenCalled();
});
test("the dashboard restores match counts and can reach older updates", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  await db.syncSettings.create({
    data: { shop, inventoryMatchCount: 12, priceMatchCount: 0 },
  });
  const createdAt = new Date("2026-11-26T00:00:00.000Z");
  await db.pricePublish.createMany({
    data: Array.from({ length: 26 }, (_, i) => ({
      id: `price-${String(i).padStart(2, "0")}`,
      shop,
      variantId: "gid://shopify/ProductVariant/1",
      previous: "20.00",
      target: "25.00",
      currency: "USD",
      createdAt,
    })),
  });
  const load = (path: string) =>
    appLoader({
      request: new Request(new URL(path, "https://app.example.com/app")),
      params: {},
      context: {},
    } as LoaderFunctionArgs);
  const first = await load("/app?host=shopify");
  expect(first.settings).toMatchObject({
    inventoryMatchCount: 12,
    priceMatchCount: 0,
  });
  expect(first.pricePublishes).toHaveLength(25);
  expect(first.priceHistory.older).toBe(
    "?host=shopify&priceBefore=price-01#price-history",
  );
  const older = await load(first.priceHistory.older!);
  expect(older.pricePublishes.map((entry) => entry.id)).toEqual(["price-00"]);
  expect(older.priceHistory.latest).toBe("?host=shopify#price-history");
});

test("unauthenticated setup mutation cannot enable sync", async () => {
  vi.mocked(authenticate.admin).mockRejectedValue(
    new Response("Unauthorized", { status: 401 }),
  );
  await expect(
    appAction({
      request: new Request("https://app.example.com/app", { method: "POST" }),
      params: {},
      context: {},
    } as ActionFunctionArgs),
  ).rejects.toMatchObject({ status: 401 });
  expect(await db.syncSettings.count()).toBe(0);
});
test("uninstall disables both directions and preserves order deduplication", async () => {
  await activate();
  vi.mocked(authenticate.webhook).mockResolvedValue({
    shop,
    topic: "APP_UNINSTALLED",
  } as never);
  await uninstall({
    request: new Request("https://app.example.com/webhooks/app/uninstalled", {
      method: "POST",
    }),
    params: {},
    context: {},
  } as ActionFunctionArgs);
  expect(await db.syncSettings.findUnique({ where: { shop } })).toMatchObject({
    installed: false,
    enabled: false,
    publishing: false,
  });
  expect(await db.syncJob.count()).toBe(1);
});

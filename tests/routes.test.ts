import { fakeShopify } from "./shopify-fake";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { expect, test, vi } from "vitest";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../app/shopify.server";
import db from "../app/db.server";
import { loader as productLoader } from "../app/routes/app.sync-products";
import { saveCatalog } from "../app/sync/catalog.server";
import { loadOverview } from "../app/sync/dashboard.server";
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

test("overview queries the connector schema through the PostgreSQL driver adapter", async () => {
  const connectionString = process.env.DATABASE_URL!;
  const schema = new URL(connectionString).searchParams.get("schema")!;
  const client = new PrismaClient({
    adapter: new PrismaPg({ connectionString }, { schema }),
  });
  const originalQuery = db.$queryRaw;
  db.$queryRaw = client.$queryRaw.bind(client);
  try {
    await expect(loadOverview(shop, ["failed"], ["queued"])).resolves.toMatchObject({
      orders: 0,
      pending: 0,
      corrections: 0,
    });
  } finally {
    db.$queryRaw = originalQuery;
    await client.$disconnect();
  }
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
  expect(first.pricePublishes).toEqual([]);
  const price = await load("/app?host=shopify&view=activity&activity=prices");
  expect(price.pricePublishes).toHaveLength(25);
  expect(price.priceHistory.older).toBe(
    "?host=shopify&view=activity&activity=prices&before=price-01",
  );
  const older = await load(price.priceHistory.older!);
  expect(older.pricePublishes.map((entry) => entry.id)).toEqual(["price-00"]);
  expect(older.priceHistory.latest).toBe(
    "?host=shopify&view=activity&activity=prices",
  );
});

test("overview counts only current publish failures and activity fetches one order's details", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  const load = (query: string) =>
    appLoader({
      request: new Request(`https://app.example.com/app${query}`),
      params: {},
      context: {},
    } as LoaderFunctionArgs);
  const paidAt = new Date("2026-11-26T00:00:00.000Z");
  const order = await db.syncJob.create({
    data: {
      shop,
      orderId: "42",
      paidAt,
      status: "review",
      lines: [{ sku: "DETAIL-ONLY" }],
      mapping: { warehouseId: 2, locationId: "location-3" },
    },
  });
  const publish = {
    shop,
    previous: "20.00",
    target: "25.00",
    currency: "USD",
    createdAt: paidAt,
  };
  await db.pricePublish.createMany({
    data: [
      {
        ...publish,
        id: "price-01",
        variantId: "variant-1",
        status: "conflict",
      },
      { ...publish, id: "price-02", variantId: "variant-1", status: "synced" },
      {
        ...publish,
        id: "price-03",
        variantId: "variant-2",
        status: "uncertain",
      },
    ],
  });
  const queryRaw = db.$queryRaw.bind(db);
  const readOverview = vi.spyOn(db, "$queryRaw").mockImplementation(queryRaw);
  const overview = await load("");
  expect(readOverview).toHaveBeenCalledTimes(1);
  expect(overview.overview).toMatchObject({ orders: 1, prices: 1 });
  expect(overview.jobs).toEqual([]);
  expect(overview.pricePublishes).toEqual([]);
  const activity = await load("?view=activity&activity=orders&filter=issues");
  expect(activity.jobs[0]).toMatchObject({ id: order.id });
  expect(JSON.stringify(activity)).not.toContain("DETAIL-ONLY");
  const expanded = await load(
    `?view=activity&activity=orders&order=${order.id}`,
  );
  expect(expanded.details?.lines).toEqual([{ sku: "DETAIL-ONLY" }]);
  const issues = await load("?view=activity&activity=prices&filter=issues");
  expect(issues.pricePublishes.map(({ id }) => id)).toEqual(["price-03"]);
});

test("catalog search filters matches and exceptions and supports a legacy scan", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  const load = async (query: string) =>
    (
      await productLoader({
        request: new Request(
          `https://app.example.com/app/sync-products${query}`,
        ),
        params: {},
        context: {},
      } as LoaderFunctionArgs)
    ).json();
  const observedAt = new Date("2026-11-26T00:00:00.000Z");
  await db.syncSettings.create({
    data: { shop, inventoryCatalogAt: observedAt },
  });
  await db.syncVariant.create({
    data: {
      shop,
      kind: "inventory",
      variantId: "legacy",
      sku: "LEGACY",
      status: "aligned",
      observedAt,
    },
  });
  expect(await load("")).toMatchObject({ matched: 1, issueCounts: {} });
  const nextScan = new Date("2026-11-26T00:01:00.000Z");
  await saveCatalog(shop, "inventory", nextScan, {}, {}, [
    { variantId: "variant-1", sku: "100%BLUE", status: "aligned" },
    {
      variantId: "variant-2",
      sku: "100-GREEN",
      odooName: "Green shirt",
      status: "aligned",
    },
    {
      variantId: "variant-3",
      name: "Blue shirt",
      issue: "missing_sku",
      status: "skipped",
    },
  ]);
  const settings = await db.syncSettings.findUniqueOrThrow({ where: { shop } });
  expect(settings.inventoryCatalogCounts).toEqual({
    matched: 2,
    missing_sku: 1,
  });
  expect(await load("")).toMatchObject({
    matched: 2,
    issueCounts: { missing_sku: 1 },
  });
  expect(await load("?q=100%25")).toMatchObject({
    matched: 1,
    rows: [{ variantId: "variant-1" }],
  });
  expect(await load("?q=green+shirt")).toMatchObject({
    matched: 1,
    rows: [{ variantId: "variant-2" }],
  });
  expect(await load("?q=blue&view=exceptions")).toMatchObject({
    matched: 1,
    issueCounts: { missing_sku: 1 },
    rows: [{ variantId: "variant-3" }],
  });
});

test("clearing the last correction on a page preserves the next correction", async () => {
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  const load = (query: string) =>
    appLoader({
      request: new Request(new URL(query, "https://app.example.com/app")),
      params: {},
      context: {},
    } as LoaderFunctionArgs);
  const createdAt = new Date("2026-11-26T00:00:00.000Z");
  await db.productReview.createMany({
    data: Array.from({ length: 26 }, (_, i) => ({
      id: `hold-${String(i).padStart(2, "0")}`,
      shop,
      eventKey: `refund-${i}`,
      orderId: String(i),
      reason: "Review refunded item",
      createdAt,
    })),
  });
  const first = await load("?view=activity&activity=corrections");
  expect(first.holds).toHaveLength(25);
  await db.productReview.update({
    where: { id: "hold-24" },
    data: { clearedAt: new Date() },
  });
  const older = await load(first.correctionHistory.older!);
  expect(older.holds.map(({ id }) => id)).toEqual(["hold-25"]);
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

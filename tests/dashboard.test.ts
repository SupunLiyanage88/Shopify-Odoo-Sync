import { createElement } from "react";
import { StaticRouter } from "react-router";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import Dashboard, { type action, type loader } from "../app/routes/app._index";

const state = vi.hoisted(() => ({
  data: {
    shop: "test.myshopify.com",
    view: "overview",
    activity: "orders",
    query: "host=shopify",
    details: null as Awaited<ReturnType<typeof loader>>["details"],
    overview: {
      orders: 1,
      pending: 2,
      inventory: 0,
      prices: 0,
      corrections: 0,
    },
    orderHistory: {},
    correctionHistory: {},
    settings: {
      enabled: false,
      publishing: false,
      checkedAt: "2026-10-22T00:00:00Z",
      previewAt: undefined as string | undefined,
      heartbeat: undefined as string | undefined,
      error: null,
      mapping: { warehouseId: 1, locationId: "location-1" },
    },
    jobs: [] as Awaited<ReturnType<typeof loader>>["jobs"],
    holds: [],
    publishes: [],
    pricePublishes: [] as Awaited<ReturnType<typeof loader>>["pricePublishes"],
    inventoryHistory: {},
    priceHistory: {},
    liveTestConfirmed: false,
    odooConfigured: true,
  },
  pending: false,
  actionData: undefined as Awaited<ReturnType<typeof action>> | undefined,
}));

vi.mock("../app/shopify.server", () => ({ authenticate: {} }));
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router")>()),
  useLoaderData: () => ({
    ...state.data,
    overview: state.data.view === "overview" ? state.data.overview : null,
  }),
  useFetcher: () => ({
    data: state.actionData,
    state: state.pending ? "submitting" : "idle",
    formData: state.pending ? new Map([["intent", "preview"]]) : undefined,
    Form: "form",
  }),
  useRevalidator: () => ({ state: "idle", revalidate: vi.fn() }),
}));

const render = (location = "/app") =>
  renderToStaticMarkup(
    createElement(StaticRouter, { location }, createElement(Dashboard)),
  );

beforeEach(() => {
  state.data.overview.orders = 1;
  state.data.view = "overview";
  state.data.activity = "orders";
  state.data.details = null;
  state.actionData = undefined;
  state.pending = false;
  state.data.settings.previewAt = undefined;
  state.data.settings.heartbeat = undefined;
  state.data.jobs = [];
  state.data.pricePublishes = [];
});

test("the stock preview displays the balances returned by the check action", () => {
  state.data.view = "settings";
  state.actionData = {
    message: "Stock preview checked.",
    error: false,
    preview: [
      {
        variantId: "variant-1",
        sku: "CHECKED-SKU",
        name: "Shopify variant name",
        odooName: "Odoo product name",
        shopify: 3,
        odoo: 7,
        error: null,
      },
    ],
  };
  const html = render();
  expect(html).toContain("CHECKED-SKU");
  expect(html).toContain('<th scope="col">Shopify product</th>');
  expect(html).toContain('<th scope="col">Odoo product</th>');
  expect(html).toContain("Shopify variant name");
  expect(html).toContain("Odoo product name");
  expect(html).toContain('aria-label="Stock preview"');
});

test("connection results populate the warehouse and Shopify location choices", () => {
  state.data.view = "settings";
  state.actionData = {
    message: "Connections verified.",
    error: false,
    warehouses: [
      {
        warehouseId: 2,
        companyId: 1,
        operationId: 3,
        sourceId: 4,
        destinationId: 5,
        locationId: "gid://shopify/Location/6",
        name: "Verified warehouse",
      },
    ],
    locations: [
      {
        id: "gid://shopify/Location/6",
        name: "Verified location",
        isActive: true,
      },
    ],
  };
  const html = render();
  expect(html).toContain("Verified warehouse");
  expect(html).toContain("Verified location");
});

test("the overview includes an accessible live sync activity indicator", () => {
  const html = render();
  expect(html).toContain('aria-label="Sync activity"');
  expect(html).toContain("Checking worker status");
});

test("the overview links to issues and only renders overview information", () => {
  const html = render();
  expect(html).toContain('aria-label="Dashboard views"');
  expect(html).toContain('heading="Needs attention"');
  expect(html).toContain(
    "host=shopify&amp;view=activity&amp;activity=orders&amp;filter=issues",
  );
  expect(html).not.toContain('id="orders"');
  expect(html).not.toContain('id="products"');
  expect(html).not.toContain('id="setup"');
});

test("the product view restores its price tab and SKU search from the URL", () => {
  state.data.view = "products";
  const html = render("/app?view=products&productKind=price&sku=SKU-123");
  expect(html).toContain(
    '<button type="button" aria-pressed="true">Prices</button>',
  );
  expect(html).toContain('value="SKU-123"');
});

test("price history shows the SKU, previous price, currency and confirmed result", () => {
  state.data.view = "activity";
  state.data.activity = "prices";
  state.data.pricePublishes = [
    {
      id: "price-1",
      sku: "HISTORY-SKU",
      variantId: "gid://shopify/ProductVariant/7",
      previous: "20.00",
      target: "23.00",
      currency: "USD",
      status: "synced",
      error: null,
      createdAt: "2026-11-21T10:00:00Z",
    },
  ];
  const html = render();
  expect(html).toContain("HISTORY-SKU");
  expect(html).toContain("USD 20.00");
  expect(html).toContain("Published price");
  expect(html).toContain("USD 23.00");
});

test("paid order details show captured balances and preserve missing history", () => {
  state.data.view = "activity";
  const order = {
    id: "job-101",
    batchCount: 0,
    autoCheck: false,
    nextAttempt: "2026-11-21T10:05:00Z",
    deliveries: [],
    paidAt: "2026-11-21T10:00:00Z",
    orderId: "101",
    locationId: "gid://shopify/Location/1",
    warehouseId: 1,
    status: "synced",
    deliveryName: "WH/OUT/101",
    error: null,
    lines: [
      {
        name: "Demo product",
        variantId: "gid://shopify/ProductVariant/9",
        sku: "SKU-1",
        quantity: 2,
        inventoryTracked: true,
      },
    ],
    inventoryAfter: {
      capturedAt: "2026-11-21T10:01:00Z",
      shopify: { "gid://shopify/ProductVariant/9": 0 },
      odoo: { "SKU-1": 8 },
    },
  };
  state.data.jobs = [order, { ...order, id: "job-100", orderId: "100" }];
  expect(render()).not.toContain("Demo product");
  state.data.jobs[0] = { ...order, status: "blocked", batchCount: 1 };
  expect(render()).toContain("Partially synced");
  state.data.jobs[0] = order;
  state.data.details = order;
  const html = render();
  expect(html).toContain("Demo product");
  expect(html).toContain("SKU SKU-1");
  expect(html).toContain("Odoo delivery WH/OUT/101");
  expect(html).toContain("<dt>Odoo stock moved</dt><dd>−2</dd>");
  expect(html).toContain("<dt>Shopify available</dt><dd>0</dd>");
  expect(html).toContain("<dt>Odoo free stock</dt><dd>8</dd>");
  state.data.details = { ...order, id: "job-100", inventoryAfter: null };
  const missing = render();
  expect(missing).toContain("No post-delivery stock snapshot available.");
  expect(missing).toContain("<dt>Shopify available</dt><dd>Unavailable</dd>");
});

test("activation remains unavailable until stock has been previewed", () => {
  state.data.view = "settings";
  state.data.settings.previewAt = undefined;
  let html = render();
  expect(html).toMatch(
    /<s-button[^>]*disabled="true"[^>]*>Enable selected sync directions/,
  );
  state.data.settings.previewAt = "2026-10-22T01:00:00Z";
  html = render();
  expect(html).not.toMatch(
    /<s-button[^>]*disabled="true"[^>]*>Enable selected sync directions/,
  );
  expect(html).toMatch(/<input[^>]*name="publish"[^>]*disabled/);
});

test("a pending preview identifies the running action and prevents duplicate submits", () => {
  state.data.view = "settings";
  state.pending = true;
  const html = render();
  expect(html).toMatch(/<s-button[^>]*loading="true"[^>]*>Check SKU matches/);
  expect(html).toMatch(/<s-button[^>]*disabled="true"[^>]*>Save locations/);
  state.pending = false;
});

test("idle Shopify buttons omit false boolean attributes so web components stay interactive", () => {
  state.data.view = "settings";
  state.pending = false;
  const html = render();
  expect(html).not.toContain('loading="false"');
  expect(html).not.toContain('disabled="false"');
});

test("heartbeat renders identically when server and browser use different locale and time zone defaults", () => {
  state.data.settings.heartbeat = "2026-10-13T23:18:50Z";
  const format = Date.prototype.toLocaleString;
  let defaultLocale = "en-GB";
  let defaultTimeZone = "UTC";
  vi.spyOn(Date.prototype, "toLocaleString").mockImplementation(function (
    this: Date,
    locales,
    options,
  ) {
    return format.call(
      this,
      locales ?? defaultLocale,
      options ?? { timeZone: defaultTimeZone },
    );
  });
  const serverHtml = render();
  defaultLocale = "en-US";
  defaultTimeZone = "America/New_York";
  const browserHtml = render();
  expect(browserHtml).toBe(serverHtml);
  expect(serverHtml).toContain("14/10/2026, 04:48:50");
});

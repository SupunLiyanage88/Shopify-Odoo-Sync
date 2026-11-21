import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, test, vi } from "vitest";
import Dashboard from "../app/routes/app._index";

const state = vi.hoisted(() => ({
  data: {
    shop: "test.myshopify.com",
    settings: {
      enabled: false,
      publishing: false,
      checkedAt: "2026-10-22T00:00:00Z",
      previewAt: undefined as string | undefined,
      heartbeat: undefined as string | undefined,
      error: null,
      mapping: { warehouseId: 1, locationId: "location-1" },
    },
    warehouses: [{ warehouseId: 1, name: "Main warehouse" }],
    locations: [{ id: "location-1", name: "Main location" }],
    preview: [],
    jobs: [],
    holds: [],
    publishes: [],
    connectionError: null,
    liveTestConfirmed: false,
    odooConfigured: true,
  },
  pending: false,
}));

vi.mock("../app/shopify.server", () => ({ authenticate: {} }));
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router")>()),
  useLoaderData: () => state.data,
  useFetcher: () => ({
    state: state.pending ? "submitting" : "idle",
    formData: state.pending ? new Map([["intent", "preview"]]) : undefined,
    Form: "form",
  }),
  useRevalidator: () => ({ state: "idle", revalidate: vi.fn() }),
}));

beforeEach(() => {
  state.pending = false;
  state.data.settings.previewAt = undefined;
  state.data.settings.heartbeat = undefined;
});

test("the overview includes an accessible live sync activity indicator", () => {
  const html = renderToStaticMarkup(createElement(Dashboard));
  expect(html).toContain('aria-label="Sync activity"');
  expect(html).toContain("Checking worker status");
});

test("activation remains unavailable until stock has been previewed", () => {
  state.data.settings.previewAt = undefined;
  let html = renderToStaticMarkup(createElement(Dashboard));
  expect(html).toMatch(
    /<s-button[^>]*disabled="true"[^>]*>Enable selected sync directions/,
  );
  state.data.settings.previewAt = "2026-10-22T01:00:00Z";
  html = renderToStaticMarkup(createElement(Dashboard));
  expect(html).not.toMatch(
    /<s-button[^>]*disabled="true"[^>]*>Enable selected sync directions/,
  );
  expect(html).toMatch(/<input[^>]*name="publish"[^>]*disabled/);
});

test("a pending preview identifies the running action and prevents duplicate submits", () => {
  state.pending = true;
  const html = renderToStaticMarkup(createElement(Dashboard));
  expect(html).toMatch(/<s-button[^>]*loading="true"[^>]*>Check SKU matches/);
  expect(html).toMatch(/<s-button[^>]*disabled="true"[^>]*>Save locations/);
  state.pending = false;
});

test("idle Shopify buttons omit false boolean attributes so web components stay interactive", () => {
  state.pending = false;
  const html = renderToStaticMarkup(createElement(Dashboard));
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
  const serverHtml = renderToStaticMarkup(createElement(Dashboard));
  defaultLocale = "en-US";
  defaultTimeZone = "America/New_York";
  const browserHtml = renderToStaticMarkup(createElement(Dashboard));
  expect(browserHtml).toBe(serverHtml);
  expect(serverHtml).toContain("14/10/2026, 04:48:50");
});

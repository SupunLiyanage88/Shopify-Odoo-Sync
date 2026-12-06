import { fakeShopify } from "./shopify-fake";
import { expect, test, vi } from "vitest";
import type { LoaderFunctionArgs } from "react-router";
import { activate, fakeOdoo, shop, mapping } from "./fixtures";
import db from "../app/db.server";
import { processOdooDelivery } from "../app/sync/odoo.server";
import { recordReview } from "../app/sync/jobs.server";
import { applySettingsAction } from "../app/sync/settings.server";
import {
  publishInventory,
  inventoryPreview,
  reconcileOrders,
} from "../app/sync/shopify.server";
import { loader } from "../app/routes/app._index";
import { authenticate } from "../app/shopify.server";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
test("standard Odoo 19 accepts the supported outgoing move payload", async () => {
  const { state } = fakeOdoo();
  const job = await activate();
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(8);
});
test("inventory integration user does not need ERP administrator metadata access", async () => {
  const { state } = fakeOdoo();
  state.denyMetadataRead = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(8);
});
test("partial refund does not subtract remaining processed commitments twice", async () => {
  const s = fakeShopify();
  const { state } = fakeOdoo();
  const job = await activate();
  await processOdooDelivery(job.id);
  s.refunded = true;
  s.financialStatus = "PARTIALLY_REFUNDED";
  s.remaining = 1;
  s.committed = 1;
  await publishInventory(shop);
  state.stock = 9;
  const hold = await db.productReview.findFirstOrThrow({
    where: { shop, clearedAt: null },
  });
  const form = new FormData();
  form.set("intent", "confirmManualCorrection");
  form.set("id", hold.id);
  form.set("acknowledge", "yes");
  await applySettingsAction(shop, form);
  await publishInventory(shop);
  expect(s.available).toBe(9);
});
test("repeated cleared event cannot reopen a manually reconciled job", async () => {
  fakeShopify();
  fakeOdoo();
  const job = await activate();
  await recordReview(shop, "refund:7", "101", [{ sku: "SKU-1" }], "Refund");
  const hold = await db.productReview.findFirstOrThrow({
    where: { shop, clearedAt: null },
  });
  const form = new FormData();
  form.set("intent", "confirmManualCorrection");
  form.set("id", hold.id);
  form.set("acknowledge", "yes");
  await applySettingsAction(shop, form);
  await recordReview(shop, "refund:7", "101", [{ sku: "SKU-1" }], "Refund");
  expect(
    (await db.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status,
  ).toBe("manual");
  expect(await db.productReview.count({ where: { clearedAt: null } })).toBe(0);
});
test("older blocked deductions retain their retry control after newer orders arrive", async () => {
  fakeShopify();
  fakeOdoo();
  const job = await activate();
  await db.syncJob.update({
    where: { id: job.id },
    data: { status: "blocked" },
  });
  await db.syncJob.createMany({
    data: Array.from({ length: 30 }, (_, i) => ({
      shop,
      orderId: String(300 + i),
      paidAt: new Date(),
      lines: [],
      mapping,
      status: "synced",
      createdAt: new Date(Date.now() + i * 1000),
    })),
  });
  vi.mocked(authenticate.admin).mockResolvedValue({
    session: { shop },
  } as never);
  const result = await loader({
    request: new Request(
      "https://app.example.com/app?view=activity&activity=orders&filter=issues",
    ),
    params: {},
    context: {},
  } as LoaderFunctionArgs);
  expect(
    result.jobs.some((j) => j.id === job.id && j.status === "blocked"),
  ).toBe(true);
});
test("recovered delivery move cannot be redirected outside the saved warehouse", async () => {
  const { state } = fakeOdoo();
  state.insufficient = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  state.insufficient = false;
  state.pickings[0].moves[0].location_id = [99, "Other warehouse"];
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(10);
  expect(state.validates).toBe(0);
});
test("executed reservation lines cannot draw from a different warehouse", async () => {
  const { state } = fakeOdoo();
  state.insufficient = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  state.insufficient = false;
  state.lineSource = 99;
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(10);
  expect(state.validates).toBe(0);
});
test("recovered delivery must match every product once, not duplicate one product", async () => {
  const { state } = fakeOdoo();
  state.insufficient = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  const p = state.pickings[0];
  p.moves[0].state = "assigned";
  p.moves[0].quantity = 2;
  p.moves.push({ ...p.moves[0], id: 51, move_line_ids: [101] });
  p.move_ids = [50, 51];
  state.insufficient = false;
  await db.syncJob.update({
    where: { id: job.id },
    data: {
      resolved: [
        { productId: 10, uomId: 1, quantity: 2, sku: "SKU-1" },
        { productId: 11, uomId: 1, quantity: 2, sku: "SKU-2" },
      ],
    },
  });
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(10);
  expect(state.validates).toBe(0);
});
test("legitimate reservation in a source child location is accepted", async () => {
  const { state } = fakeOdoo();
  state.lineSource = 7;
  const job = await activate();
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(8);
});
test("executed line changes must be checked before validation consumes inventory", async () => {
  const { state } = fakeOdoo();
  state.redirectOnPick = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(10);
  expect(state.validates).toBe(0);
});
test("Shopify queries remain usable when excessive requested query cost is rejected", async () => {
  const s = fakeShopify();
  s.enforceCost = true;
  const { state } = fakeOdoo();
  const job = await activate();
  await processOdooDelivery(job.id);
  state.stock = 12;
  await publishInventory(shop);
  expect(s.available).toBe(12);
});
test("preview flags an unmatched SKU while allowing an existing matched test product", async () => {
  const s = fakeShopify();
  s.extraUnmatched = true;
  s.failOutstanding = true;
  fakeOdoo();
  const fetchOdoo = vi.spyOn(globalThis, "fetch");
  await activate();
  const rows = await inventoryPreview(shop);
  expect(rows.find((r) => r.sku === "SKU-1")).toMatchObject({
    odoo: 10,
    error: null,
  });
  expect(rows.find((r) => r.sku === "UNKNOWN")).toMatchObject({
    odoo: null,
    error: expect.any(String),
  });
  expect(
    fetchOdoo.mock.calls.map(([url]) => new URL(String(url)).pathname),
  ).toEqual([
    "/json/2/product.product/fields_get",
    "/json/2/product.product/search_read",
    "/json/2/uom.uom/get_external_id",
  ]);
});

test("reconciliation captures every page of original paid order lines", async () => {
  const s = fakeShopify();
  s.linePagination = true;
  fakeOdoo();
  const existing = await activate();
  await db.syncJob.delete({ where: { id: existing.id } });
  await reconcileOrders(shop);
  const job = await db.syncJob.findFirstOrThrow();
  expect(job.lines).toMatchObject([
    { sku: "SKU-1", quantity: 2, inventoryTracked: true },
    { sku: "GIFT", quantity: 1, inventoryTracked: false },
  ]);
});

test("failed later order page cannot advance reconciliation or queue partial deduction", async () => {
  const s = fakeShopify();
  s.linePagination = true;
  s.failLinePage = true;
  fakeOdoo();
  const existing = await activate();
  await db.syncJob.delete({ where: { id: existing.id } });
  await expect(reconcileOrders(shop)).rejects.toThrow();
  expect(await db.syncJob.count()).toBe(0);
  expect(
    (await db.syncSettings.findUniqueOrThrow({ where: { shop } })).checkpoint,
  ).toBeNull();
});

import { expect, test, vi } from "vitest";
import db from "../app/db.server";
import { activate, fakeOdoo, mapping } from "./fixtures";
import {
  processOdooDelivery,
  checkOdooConnection,
  odooCall,
  resolveProducts,
} from "../app/sync/odoo.server";
vi.mock("node:dns/promises", () => ({
  lookup: async () => [{ address: "8.8.8.8", family: 4 }],
}));
test("paid quantity two creates one proper outgoing delivery and replay stays at eight", async () => {
  const { state } = fakeOdoo();
  const job = await activate();
  await processOdooDelivery(job.id);
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(8);
  expect(state.creates).toBe(1);
  expect(state.validates).toBe(1);
  expect(state.pickings[0]).toMatchObject({
    location_id: [3, "Stock"],
    location_dest_id: [4, "Customer"],
    state: "done",
  });
  expect(await db.syncJob.findUnique({ where: { id: job.id } })).toMatchObject({
    status: "synced",
    deliveryId: 42,
  });
});

test("Odoo Online uom_id is used for creation and validation without repeat deduction", async () => {
  const { state } = fakeOdoo();
  state.onlineUom = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(8);
  expect(state.creates).toBe(1);
  expect(state.validates).toBe(1);
});

test("Odoo Online optional tracking accepts empty By Quantity mode", async () => {
  const { state } = fakeOdoo();
  state.optionalTracking = true;
  state.tracking = false;
  expect((await resolveProducts(["SKU-1"], mapping)).get("SKU-1")?.id).toBe(10);
});

test.each([false, "lot", "serial"] as const)(
  "tracking remains blocked without compatible metadata: %s",
  async (tracking) => {
    const { state } = fakeOdoo();
    state.tracking = tracking;
    await expect(resolveProducts(["SKU-1"], mapping)).rejects.toThrow(
      "only stock-tracked",
    );
  },
);
test.each([
  { matches: 0 },
  { matches: 2 },
  { tracking: "serial" },
  { unit: 2 },
  { kit: true },
])(
  "invalid matching or product blocks before any delivery: %j",
  async (change) => {
    const { state } = fakeOdoo();
    Object.assign(state, change);
    const job = await activate();
    await processOdooDelivery(job.id);
    expect(state.creates).toBe(0);
    expect(
      (await db.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status,
    ).toBe("blocked");
  },
);
test("insufficient reservation does not validate or force negative inventory", async () => {
  const { state } = fakeOdoo();
  state.insufficient = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(10);
  expect(state.validates).toBe(0);
  expect(
    (await db.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status,
  ).toBe("blocked");
});
test.each(["loseCreate", "loseValidate"] as const)(
  "lost %s response is reconciled without duplicate mutation",
  async (key) => {
    const { state } = fakeOdoo();
    state[key] = true;
    const job = await activate();
    await processOdooDelivery(job.id);
    await processOdooDelivery(job.id);
    expect(state.stock).toBe(8);
    expect(state.creates).toBe(1);
    expect(state.validates).toBe(1);
  },
);
test("wizard remains blocked for operator review", async () => {
  const { state } = fakeOdoo();
  state.wizard = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(10);
  expect(
    (await db.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status,
  ).toBe("review");
});
test("connection test reads warehouse metadata without inventory writes", async () => {
  const { state } = fakeOdoo();
  const warehouses = await checkOdooConnection();
  expect(warehouses[0].sourceId).toBe(3);
  expect(state.creates).toBe(0);
  expect(state.validates).toBe(0);
});

test("connection verification batches reads across multiple warehouses", async () => {
  fakeOdoo();
  const company = [1, "Company"];
  const warehouses = [1, 2].map((id) => ({
    id,
    name: `Warehouse ${id}`,
    company_id: company,
    lot_stock_id: [id + 10, "Stock"],
    out_type_id: [id + 20, "Deliveries"],
    delivery_steps: "ship_only",
  }));
  const operations = warehouses.map((warehouse) => ({
    id: warehouse.out_type_id[0],
    code: "outgoing",
    company_id: company,
    warehouse_id: [warehouse.id, warehouse.name],
    default_location_src_id: warehouse.lot_stock_id,
    default_location_dest_id: [30, "Customers"],
  }));
  const locations = [
    { id: 11, usage: "internal", company_id: company },
    { id: 12, usage: "internal", company_id: company },
    { id: 30, usage: "customer", company_id: false },
  ];
  const fetcher = vi.fn(async (url: URL, init: RequestInit) => {
    const { ids } = JSON.parse(String(init.body)) as { ids?: number[] };
    if (url.pathname.includes("stock.warehouse")) return Response.json(warehouses);
    if (url.pathname.includes("stock.picking.type"))
      return Response.json(operations.filter((row) => ids?.includes(Number(row.id))));
    return Response.json(locations.filter((row) => ids?.includes(row.id)));
  });
  vi.stubGlobal("fetch", fetcher);

  const result = await checkOdooConnection();
  expect(result.map((warehouse) => warehouse.warehouseId)).toEqual([1, 2]);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
test("credentials never go to private or non-Odoo destinations", async () => {
  fakeOdoo();
  vi.stubEnv("ODOO_URL", "https://127.0.0.1");
  await expect(
    odooCall("product.product", "read", { ids: [1] }),
  ).rejects.toThrow(/Odoo.*URL/i);
});
test("uncertain validation that is not Done requires review without resending validation", async () => {
  const { state } = fakeOdoo();
  state.rejectValidate = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  state.rejectValidate = false;
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(10);
  expect(state.validates).toBe(0);
  expect(
    (await db.syncJob.findUniqueOrThrow({ where: { id: job.id } })).status,
  ).toBe("review");
});
test("a definitively rejected creation can retry after permission correction", async () => {
  const { state } = fakeOdoo();
  state.createForbidden = true;
  const job = await activate();
  await processOdooDelivery(job.id);
  state.createForbidden = false;
  await processOdooDelivery(job.id);
  expect(state.stock).toBe(8);
  expect(state.creates).toBe(1);
});

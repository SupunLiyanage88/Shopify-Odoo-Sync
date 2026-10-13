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

import { expect, test, vi } from "vitest";
import { loadInventorySnapshot } from "../app/sync/shopify.server";
import { withSyncTransport } from "../app/sync/transport.server";

const { graphql } = vi.hoisted(() => ({ graphql: vi.fn() }));
vi.mock("../app/shopify.server", () => ({
  unauthenticated: { admin: async () => ({ admin: { graphql } }) },
}));
vi.mock("../app/db.server", () => ({
  databaseSchema: "timyinc_connector_test",
  default: { syncSettings: { findUniqueOrThrow: async () => ({ mapping: {
    locationId: "gid://shopify/Location/5", companyId: 1, warehouseId: 1,
    operationId: 2, sourceId: 3, destinationId: 4,
  } }) } },
}));

const complete = { hasNextPage: false };
const orders = Array.from({ length: 24 }, (_, id) => ({
  id: `gid://shopify/Order/${id + 1}`,
  updatedAt: "2026-12-07T08:00:00Z",
  lineItems: { nodes: [], pageInfo: complete },
  fulfillmentOrders: { nodes: [], pageInfo: complete },
}));

test("Cloudflare inventory hydrates 24 open orders in three requests and retains pagination", async () => {
  const moreLines = { hasNextPage: true, endCursor: "remaining-lines" };
  const firstOrder = { ...orders[0], lineItems: { nodes: [{ id: "first" }], pageInfo: moreLines } };
  const respond = (data: unknown) => Response.json({ data });
  graphql.mockImplementation(async (query: string, options: { variables: { ids: string[]; cursor?: string } }) => {
    if (query.includes("InventorySnapshot")) return respond({ productVariants: { nodes: [], pageInfo: complete } });
    if (query.includes("OutstandingOrders")) return respond({ orders: { nodes: orders, pageInfo: complete } });
    if (query.includes("OrderBatch")) {
      return respond({ nodes: options.variables.ids.map((id) =>
        id === firstOrder.id ? firstOrder : orders.find((order) => order.id === id),
      ) });
    }
    if (query.includes("OrderLines") && options.variables.cursor === "remaining-lines")
      return respond({ order: { lineItems: { nodes: [{ id: "last" }], pageInfo: complete } } });
    throw new Error("Unexpected per-order request");
  });
  const snapshot = await withSyncTransport(
    () => { throw new Error("Shopify fetch is mocked"); },
    () => loadInventorySnapshot("test.myshopify.com"),
  );
  expect(snapshot.orders).toHaveLength(24);
  expect(snapshot.orders[0].lineItems.nodes.map(({ id }) => id)).toEqual(["first", "last"]);
  expect(graphql).toHaveBeenCalledTimes(6);
});

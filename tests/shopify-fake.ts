import { vi } from "vitest";
const graphql = vi.hoisted(() => vi.fn());
vi.mock("../app/shopify.server", () => ({
  unauthenticated: { admin: async () => ({ admin: { graphql } }) },
  authenticate: { webhook: vi.fn(), admin: vi.fn() },
}));
export function fakeShopify() {
  const now = new Date().toISOString();
  type MutationVariables = {
    input: {
      quantities: {
        quantity: number;
        changeFromQuantity: number;
        locationId: string;
      }[];
    };
    key: string;
  };
  const state = {
    available: 8,
    currentSku: "SKU-1" as string | null,
    extraSkus: [] as { id: string; sku: string | null }[],
    committed: 2,
    reserved: 0,
    paid: true,
    refunded: false,
    duplicate: false,
    failScan: false,
    failOutstanding: false,
    conflict: false,
    unknown: false,
    mutations: [] as MutationVariables[],
    outstanding: true,
    orderId: "gid://shopify/Order/101",
    financialStatus: null as string | null,
    remaining: 2,
    enforceCost: false,
    extraUnmatched: false,
    linePagination: false,
    failLinePage: false,
    failPaidAvailability: false,
  };
  const line = () => ({
    id: "gid://shopify/LineItem/1",
    sku: "SKU-1",
    quantity: 2,
    currentQuantity: state.remaining,
    unfulfilledQuantity: state.remaining,
    variant: {
      id: "gid://shopify/ProductVariant/9",
      sku: "SKU-1",
      inventoryItem: { tracked: true },
    },
  });
  const order = () => ({
    id: state.orderId,
    updatedAt: now,
    cancelledAt: null,
    displayFinancialStatus:
      state.financialStatus ||
      (state.refunded ? "REFUNDED" : state.paid ? "PAID" : "PENDING"),
    refunds: state.refunded ? [{ id: "gid://shopify/Refund/7" }] : [],
    transactions: [{ status: "SUCCESS", kind: "SALE", processedAt: now }],
    lineItems: { nodes: [line()], pageInfo: { hasNextPage: false } },
    fulfillmentOrders: {
      nodes: [
        {
          id: "gid://shopify/FulfillmentOrder/1",
          status: "OPEN",
          assignedLocation: { location: { id: "gid://shopify/Location/5" } },
          lineItems: {
            nodes: [
              {
                lineItem: { id: "gid://shopify/LineItem/1" },
                remainingQuantity: state.remaining,
              },
            ],
            pageInfo: { hasNextPage: false },
          },
        },
      ],
      pageInfo: { hasNextPage: false },
    },
  });
  graphql.mockImplementation(
    async (
      query: string,
      options?: { variables?: Record<string, unknown> },
    ) => {
      let data: unknown;
      if (
        state.enforceCost &&
        (query.includes("orders(first:100") ||
          query.includes("fulfillmentOrders(first:250"))
      )
        return Response.json({
          errors: [
            {
              message: "Query exceeds maximum cost",
              extensions: { code: "MAX_COST_EXCEEDED" },
            },
          ],
        });
      if (query.includes("InventorySnapshot")) {
        const node = {
          id: "gid://shopify/ProductVariant/9",
          displayName: "Shopify item",
          sku: "SKU-1",
          inventoryItem: {
            id: "gid://shopify/InventoryItem/10",
            tracked: true,
            inventoryLevel: {
              quantities: [
                { name: "available", quantity: state.available },
                { name: "committed", quantity: state.committed },
                { name: "reserved", quantity: state.reserved },
              ],
            },
          },
        };
        data = {
          productVariants: {
            nodes: state.extraUnmatched
              ? [
                  node,
                  {
                    ...node,
                    id: "gid://shopify/ProductVariant/12",
                    sku: "UNKNOWN",
                    inventoryItem: {
                      ...node.inventoryItem,
                      id: "gid://shopify/InventoryItem/12",
                    },
                  },
                ]
              : state.duplicate
                ? [node, { ...node, id: "gid://shopify/ProductVariant/11" }]
                : [node],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        };
      } else if (query.includes("ReconcileOrders")) {
        if (state.failScan) throw new Error("Network failure");
        data = {
          orders: {
            nodes: state.paid ? [order()] : [],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        };
      } else if (query.includes("OutstandingOrders")) {
        if (state.failOutstanding) throw new Error("Order lookup failed");
        data = {
          orders: {
            nodes: state.outstanding && !state.unknown ? [order()] : [],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        };
      } else if (query.includes("OrderLines")) {
        if (state.linePagination && options?.variables?.cursor) {
          if (state.failLinePage) throw new Error("Later page failed");
          data = {
            order: {
              lineItems: {
                nodes: [
                  {
                    ...line(),
                    id: "gid://shopify/LineItem/2",
                    sku: "GIFT",
                    quantity: 1,
                    currentQuantity: 1,
                    unfulfilledQuantity: 0,
                    variant: {
                      id: "gid://shopify/ProductVariant/15",
                      sku: "GIFT",
                      inventoryItem: { tracked: false },
                    },
                  },
                ],
                pageInfo: { hasNextPage: false },
              },
            },
          };
        } else
          data = {
            order: {
              lineItems: {
                ...order().lineItems,
                pageInfo: {
                  hasNextPage: state.linePagination,
                  endCursor: state.linePagination ? "second-lines" : null,
                },
              },
            },
          };
      } else if (query.includes("OrderDetails")) data = { order: order() };
      else if (query.includes("OrderAllocations"))
        data = { order: { fulfillmentOrders: order().fulfillmentOrders } };
      else if (query.includes("AllocationLines"))
        data = {
          fulfillmentOrder: {
            lineItems: order().fulfillmentOrders.nodes[0].lineItems,
          },
        };
      else if (query.includes("inventorySetQuantities")) {
        const variables = options?.variables as MutationVariables;
        state.mutations.push(variables);
        const q = variables.input.quantities[0];
        if (state.conflict || q.changeFromQuantity !== state.available) {
          data = {
            inventorySetQuantities: {
              userErrors: [
                { code: "CHANGE_FROM_QUANTITY_STALE", message: "Changed" },
              ],
            },
          };
        } else {
          state.available = q.quantity;
          data = {
            inventorySetQuantities: {
              userErrors: [],
              inventoryAdjustmentGroup: {
                changes: [{ quantityAfterChange: q.quantity }],
              },
            },
          };
        }
      } else if (query.includes("PaidOrderAvailability")) {
        if (state.failPaidAvailability)
          return Response.json({ errors: [{ message: "Unavailable" }] });
        data = {
          nodes: [
            {
              id: "gid://shopify/ProductVariant/9",
              inventoryItem: {
                tracked: true,
                inventoryLevel: {
                  quantities: [
                    { name: "available", quantity: state.available },
                  ],
                },
              },
            },
          ],
        };
      } else if (query.includes("VerifyCorrections")) {
        const current = {
          id: "gid://shopify/ProductVariant/9",
          sku: state.currentSku,
        };
        data = {
          productVariants: {
            nodes: [
              current,
              ...state.extraSkus,
              ...(state.duplicate ? [{ ...current, id: "other" }] : []),
            ],
            pageInfo: { hasNextPage: false },
          },
        };
      } else if (query.includes("CurrentSkus"))
        data = {
          nodes: [
            { id: "gid://shopify/ProductVariant/9", sku: state.currentSku },
            ...state.extraSkus,
          ],
        };
      else if (query.includes("Locations"))
        data = {
          locations: {
            nodes: [
              { id: "gid://shopify/Location/5", name: "Shop", isActive: true },
            ],
            pageInfo: { hasNextPage: false },
          },
        };
      else throw new Error(`Unexpected Shopify query ${query.slice(0, 60)}`);
      return Response.json({ data });
    },
  );
  return state;
}

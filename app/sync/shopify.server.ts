import { randomUUID } from "node:crypto";
import { GraphqlQueryError, HttpResponseError } from "@shopify/shopify-api";
import { SessionNotFoundError } from "@shopify/shopify-app-react-router/server";
import db from "../db.server";
import {
  deductionBlocks,
  recordInventoryChecks,
  type InventoryCheck,
} from "./inventory-blocks.server";
import {
  saveCatalog,
  type CatalogIssue,
  type CatalogRow,
} from "./catalog.server";
import {
  assertExecutionTime,
  ExecutionDeadlineError,
} from "./execution.server";
import {
  assertShop,
  assertWritable,
  enqueuePaidOrder,
  numericId,
  parseMapping,
  paidLines,
  publicError,
  recordReview,
  SyncError,
  type PaidOrder,
} from "./jobs.server";
import {
  processDueDeliveries,
  readSellableStock,
  resolveProducts,
  type Product,
} from "./odoo.server";
import {
  assertSyncRequestBudget,
  hasScheduledSyncTransport,
} from "./transport.server";

type Page<T> = {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor?: string | null };
};
type Line = {
  id: string;
  name?: string;
  sku: string | null;
  quantity: number;
  currentQuantity: number;
  unfulfilledQuantity: number;
  variant: {
    id: string;
    sku: string | null;
    inventoryItem: { tracked: boolean };
  } | null;
};
type Order = {
  id: string;
  updatedAt: string;
  cancelledAt: string | null;
  displayFinancialStatus: string;
  refunds: { id: string }[];
  transactions: { status: string; kind: string; processedAt: string | null }[];
  lineItems: Page<Line>;
  fulfillmentOrders?: Page<{
    id: string;
    status: string;
    assignedLocation: { location: { id: string } | null };
    lineItems: Page<{ lineItem: { id: string }; remainingQuantity: number }>;
  }>;
};
type InventoryVariant = {
  id: string;
  displayName?: string;
  sku: string | null;
  inventoryItem: {
    id: string;
    tracked: boolean;
    inventoryLevel: { quantities: { name: string; quantity: number }[] } | null;
  };
};
export type InventorySnapshot = {
  variants: InventoryVariant[];
  orders: Order[];
};
const orderFields = `id updatedAt cancelledAt displayFinancialStatus refunds { id }
  transactions(first:250) { status kind processedAt }`;
type OrderHeader = Pick<Order, "id" | "updatedAt">;
type Allocation = NonNullable<Order["fulfillmentOrders"]>["nodes"][number];
const lineFields =
  "id name sku quantity currentQuantity unfulfilledQuantity variant{id sku inventoryItem{tracked}}";
const allocationFields = "id status assignedLocation{location{id}}";
const allocationLineFields = "lineItem{id} remainingQuantity";
const pageFields = "pageInfo{hasNextPage endCursor}";

export async function graphql<T>(
  shop: string,
  query: string,
  variables: Record<string, unknown> = {},
  beforeSend?: () => Promise<void>,
): Promise<T> {
  assertExecutionTime();
  assertSyncRequestBudget();
  assertShop(shop);
  let stage = "load_admin";
  try {
    const { unauthenticated } = await import("../shopify.server");
    const { admin } = await unauthenticated.admin(shop);
    assertSyncRequestBudget();
    stage = "before_send";
    if (beforeSend) await beforeSend();
    assertExecutionTime();
    stage = "request";
    const response = await admin.graphql(query, { variables });
    stage = "read_response";
    const result = (await response.json()) as { data?: T; errors?: unknown[] };
    if (!response.ok || result.errors?.length || !result.data)
      throw new SyncError(
        "Shopify API read/write failed. Check scopes, connectivity and API limits.",
        true,
      );
    return result.data;
  } catch (error) {
    if (error instanceof SyncError) throw error;
    if (error instanceof SessionNotFoundError)
      throw new SyncError(
        "Open the app in Shopify to reauthorize the missing session.",
        true,
      );
    if (error instanceof HttpResponseError && error.response.code === 401)
      throw new SyncError(
        "Shopify authorization failed. Reauthorize the app in Shopify.",
        true,
      );
    if (error instanceof GraphqlQueryError) {
      // Never return raw SDK messages or response bodies to the dashboard.
      const scope = /Required access:\s*`?((?:read|write)_[a-z_]+)\b/i.exec(
        error.message,
      )?.[1];
      if (scope)
        throw new SyncError(
          `Shopify denied access. Required permission: ${scope}.`,
          true,
        );
    }
    const name = error instanceof Error ? error.name : "";
    const message = error instanceof Error ? error.message : "";
    const cause = [
      [/too many subrequests/i, "subrequest_limit"],
      [/different request|different I\/O context/i, "request_context"],
      [/missing worker database context/i, "database_context"],
      [/invalid input syntax for type bigint/i, "invalid_database_id"],
      [/could not find a session|no session found/i, "missing_session"],
      [/invalid_grant|invalid refresh token/i, "refresh_rejected"],
      [/\b401\b|unauthorized/i, "unauthorized"],
      [/\b403\b|access denied/i, "forbidden"],
      [/\b429\b|throttled/i, "throttled"],
    ] as const;
    const operation = /\b(query|mutation)\s+(\w+)/.exec(query)?.[2];
    console.error("[Shopify] GraphQL call failed", {
      operation,
      stage,
      error:
        cause.find(([pattern]) => pattern.test(message))?.[1] ??
        (/^(?:TypeError|Error|PrismaClientKnownRequestError|PrismaClientUnknownRequestError|SessionNotFoundError|MissingSessionTableError|HttpResponseError|HttpThrottlingError|GraphqlQueryError)$/.test(
          name,
        )
          ? name
          : "unknown"),
    });
    throw new SyncError(
      "Shopify API connection failed; retry or review uncertain writes.",
      true,
    );
  }
}
export async function pages<T>(
  shop: string,
  query: string,
  key: string,
  variables: Record<string, unknown>,
  parent?: "order" | "fulfillmentOrder",
  firstPage?: Page<T>,
): Promise<T[]> {
  const result: T[] = [];
  let cursor: string | null = null;
  let initial = firstPage;
  do {
    let page = initial;
    initial = undefined;
    if (!page) {
      const data = await graphql<Record<string, unknown>>(shop, query, {
        ...variables,
        cursor,
      });
      const root = parent
        ? (data[parent] as Record<string, unknown> | null)
        : data;
      page = root?.[key] as Page<T> | undefined;
    }
    if (!page || !Array.isArray(page.nodes))
      throw new SyncError("Incomplete Shopify response. Publication paused.");
    result.push(...page.nodes);
    const next: string | null | undefined = page.pageInfo.hasNextPage
      ? page.pageInfo.endCursor
      : null;
    if (page.pageInfo.hasNextPage && (!next || next === cursor))
      throw new SyncError("Incomplete Shopify pagination. Publication paused.");
    cursor = next || null;
  } while (cursor);
  return result;
}
async function hydrateOrder(
  shop: string,
  header: OrderHeader,
  initial?: Order,
): Promise<Order> {
  const nodes = await pages<Line>(
    shop,
    `query OrderLines($id:ID!,$cursor:String){order(id:$id){lineItems(first:100,after:$cursor){nodes{${lineFields}} ${pageFields}}}}`,
    "lineItems",
    { id: header.id },
    "order",
    initial?.lineItems,
  );
  const details =
    initial ??
    (
      await graphql<{
        order: Omit<Order, "lineItems" | "fulfillmentOrders"> | null;
      }>(shop, `query OrderDetails($id:ID!){order(id:$id){${orderFields}}}`, {
        id: header.id,
      })
    ).order;
  if (!details || details.updatedAt !== header.updatedAt)
    throw new SyncError(
      "Shopify order changed during pagination. Retry reconciliation.",
      true,
    );
  return {
    ...details,
    lineItems: { nodes, pageInfo: { hasNextPage: false } },
  };
}
async function hydrateAllocations(
  shop: string,
  orderId: string,
  initial?: Page<Allocation>,
): Promise<Page<Allocation>> {
  const headers = await pages<
    Omit<Allocation, "lineItems"> & { lineItems?: Allocation["lineItems"] }
  >(
    shop,
    `query OrderAllocations($id:ID!,$cursor:String){order(id:$id){fulfillmentOrders(first:50,after:$cursor){nodes{${allocationFields}} ${pageFields}}}}`,
    "fulfillmentOrders",
    { id: orderId },
    "order",
    initial,
  );
  const nodes: Allocation[] = [];
  for (const header of headers) {
    if (["CLOSED", "CANCELLED"].includes(header.status)) continue;
    const lines = await pages<{
      lineItem: { id: string };
      remainingQuantity: number;
    }>(
      shop,
      `query AllocationLines($id:ID!,$cursor:String){fulfillmentOrder(id:$id){lineItems(first:100,after:$cursor){nodes{${allocationLineFields}} ${pageFields}}}}`,
      "lineItems",
      { id: header.id },
      "fulfillmentOrder",
      header.lineItems,
    );
    nodes.push({
      ...header,
      lineItems: { nodes: lines, pageInfo: { hasNextPage: false } },
    });
  }
  return { nodes, pageInfo: { hasNextPage: false } };
}

async function* hydrateOrders(
  shop: string,
  headers: OrderHeader[],
  includeAllocations = false,
) {
  // Small embedded first pages keep the query cost bounded. Larger orders use
  // the same pagination as the regular per-order requests.
  const batched = hasScheduledSyncTransport();
  const batchSize = batched ? 8 : 1;
  for (let start = 0; start < headers.length; start += batchSize) {
    const batch = headers.slice(start, start + batchSize);
    const orders = batched
      ? (
          await graphql<{ nodes: (Order | null)[] }>(
            shop,
            `query OrderBatch($ids:[ID!]!){nodes(ids:$ids){... on Order{
            ${orderFields}
            lineItems(first:5){nodes{${lineFields}} ${pageFields}}
            ${
              includeAllocations
                ? `fulfillmentOrders(first:2){
              nodes{${allocationFields} lineItems(first:5){nodes{${allocationLineFields}} ${pageFields}}}
              ${pageFields}
            }`
                : ""
            }
          }}}`,
            { ids: batch.map(({ id }) => id) },
          )
        ).nodes
      : undefined;
    for (const [index, header] of batch.entries()) {
      const initial = orders?.[index];
      if (
        batched &&
        (initial?.id !== header.id || initial.updatedAt !== header.updatedAt)
      )
        throw new SyncError(
          "Shopify order changed during pagination. Retry reconciliation.",
          true,
        );
      const order = await hydrateOrder(shop, header, initial ?? undefined);
      if (includeAllocations)
        order.fulfillmentOrders = await hydrateAllocations(
          shop,
          order.id,
          initial?.fulfillmentOrders,
        );
      yield order;
    }
  }
}
function paidTime(order: Order): Date | null {
  if (order.transactions.length >= 250)
    throw new SyncError(
      "Order has too many transactions to verify automatically.",
    );
  const times = order.transactions
    .filter(
      (t) =>
        t.status === "SUCCESS" &&
        ["SALE", "CAPTURE"].includes(t.kind) &&
        t.processedAt,
    )
    .map((t) => new Date(t.processedAt!).getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}
function lines(order: Order): PaidOrder["lines"] {
  if (order.lineItems.pageInfo.hasNextPage)
    throw new SyncError(
      "Shopify order lines are incomplete; retry reconciliation.",
    );
  return order.lineItems.nodes
    .filter((l) => l.quantity > 0)
    .map((l) => ({
      variantId: l.variant?.id || "",
      sku: l.variant?.sku || l.sku,
      ...(l.name ? { name: l.name } : {}),
      quantity: l.quantity,
      inventoryTracked: l.variant?.inventoryItem.tracked !== false,
    }));
}
async function reviewOrder(shop: string, order: Order): Promise<boolean> {
  const existing = await db.syncJob.findUnique({
    where: { shop_orderId: { shop, orderId: numericId(order.id) } },
  });
  const settings = await db.syncSettings.findUniqueOrThrow({ where: { shop } });
  const time = paidTime(order);
  if (
    !existing &&
    (!time || !settings.activatedAt || time < settings.activatedAt)
  )
    return false;
  const affected = lines(order);
  if (order.cancelledAt)
    await recordReview(
      shop,
      `cancel:${numericId(order.id)}`,
      numericId(order.id),
      affected,
      "Correct cancelled order stock manually in Odoo and confirm review.",
    );
  for (const refund of order.refunds) {
    // A webhook has more precise line scope than this order-level reconciliation.
    if (
      await db.productReview.findUnique({
        where: {
          shop_eventKey: {
            shop,
            eventKey: "refund:" + numericId(refund.id) + ":0",
          },
        },
      })
    )
      continue;
    await recordReview(
      shop,
      `refund:${numericId(refund.id)}`,
      numericId(order.id),
      affected,
      "Correct refunded order stock manually in Odoo and confirm review.",
    );
  }
  return Boolean(order.cancelledAt || order.refunds.length);
}

export async function reconcileOrders(shop: string): Promise<void> {
  assertShop(shop);
  const settings = await db.syncSettings.findUniqueOrThrow({ where: { shop } });
  if (!settings.installed || !settings.enabled || !settings.activatedAt) return;
  const start = settings.checkpoint || settings.activatedAt;
  if (start.getTime() < Date.now() - 59 * 86400000)
    throw new SyncError(
      "Order recovery exceeds the Shopify read window. Manual reconciliation required.",
    );
  const scanStarted = new Date();
  const headers = await pages<OrderHeader>(
    shop,
    `query ReconcileOrders($cursor:String,$query:String!){orders(first:50,after:$cursor,query:$query,sortKey:UPDATED_AT){nodes{id updatedAt}pageInfo{hasNextPage endCursor}}}`,
    "orders",
    {
      query: `updated_at:>='${new Date(start.getTime() - 120000).toISOString()}'`,
    },
  );
  for await (const order of hydrateOrders(shop, headers)) {
    if (await reviewOrder(shop, order)) continue;
    if (order.displayFinancialStatus !== "PAID") continue;
    const time = paidTime(order);
    if (!time)
      throw new SyncError("Cannot verify a paid order payment timestamp.");
    if (order.lineItems.nodes.some((l) => l.currentQuantity !== l.quantity)) {
      if (time >= settings.activatedAt)
        await recordReview(
          shop,
          `changed:${order.id}`,
          numericId(order.id),
          lines(order),
          "Order quantities changed after payment. Review original paid quantities manually.",
        );
      continue;
    }
    await enqueuePaidOrder(shop, `reconcile:${order.id}`, {
      orderId: order.id,
      paidAt: time,
      lines: lines(order),
    });
  }
  await db.syncSettings.update({
    where: { shop },
    data: { checkpoint: scanStarted },
  });
}

async function loadInventoryVariants(
  shop: string,
  locationId: string,
): Promise<InventoryVariant[]> {
  const variants = await pages<InventoryVariant>(
    shop,
    `query InventorySnapshot($cursor:String,$location:ID!){productVariants(first:100,after:$cursor){nodes{id displayName sku inventoryItem{id tracked inventoryLevel(locationId:$location){quantities(names:["available","committed","reserved"]){name quantity}}}}pageInfo{hasNextPage endCursor}}}`,
    "productVariants",
    { location: locationId },
  );
  return variants.filter(
    (variant) =>
      variant.inventoryItem.tracked && variant.inventoryItem.inventoryLevel,
  );
}

export async function loadInventorySnapshot(
  shop: string,
): Promise<InventorySnapshot> {
  const settings = await db.syncSettings.findUniqueOrThrow({ where: { shop } });
  const mapping = parseMapping(settings.mapping);
  const variants = await loadInventoryVariants(shop, mapping.locationId);
  const headers = await pages<OrderHeader>(
    shop,
    `query OutstandingOrders($cursor:String){orders(first:50,after:$cursor,query:"status:open"){nodes{id updatedAt}pageInfo{hasNextPage endCursor}}}`,
    "orders",
    {},
  );
  const orders: Order[] = [];
  for await (const order of hydrateOrders(shop, headers, true)) {
    orders.push(order);
  }
  return { variants, orders };
}
export async function loadLocations(
  shop: string,
): Promise<{ id: string; name: string; isActive: boolean }[]> {
  return (
    await pages<{ id: string; name: string; isActive: boolean }>(
      shop,
      `query Locations($cursor:String){locations(first:100,after:$cursor){nodes{id name isActive}pageInfo{hasNextPage endCursor}}}`,
      "locations",
      {},
    )
  ).filter((l) => l.isActive);
}
// Search is only a candidate filter. Verify an exact, unique variant before
// accepting a correction. Never infer uniqueness from a truncated result.
export async function verifyCorrections(
  shop: string,
  corrections: Map<string, string>,
) {
  const invalid = new Set<string>();
  const skus = [...new Set(corrections.values())];
  for (let start = 0; start < skus.length; start += 25) {
    const chunk = skus.slice(start, start + 25);
    const data = await graphql<{
      productVariants: Page<{ id: string; sku: string | null }>;
    }>(
      shop,
      `
        query VerifyCorrections($query: String!) {
          productVariants(first: 100, query: $query) {
            nodes {
              id
              sku
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
      `,
      { query: chunk.map((sku) => "sku:" + JSON.stringify(sku)).join(" OR ") },
    );
    const { nodes, pageInfo } = data.productVariants;
    for (const [id, sku] of corrections) {
      if (!chunk.includes(sku)) continue;
      const matches = nodes.filter((node) => node.sku === sku);
      if (pageInfo.hasNextPage || matches.length !== 1 || matches[0].id !== id)
        invalid.add(id);
    }
  }
  return invalid;
}

export async function readCurrentSkus(
  shop: string,
  ids: string[],
  allowDeleted = false,
): Promise<Map<string, string | null>> {
  if (ids.some((id) => !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(id)))
    throw new SyncError(
      "A line has no Shopify variant ID. Correct the order manually.",
    );
  const skus = new Map<string, string | null>();
  for (let start = 0; start < ids.length; start += 250) {
    const data = await graphql<{
      nodes: ({ id: string; sku: string | null } | null)[];
    }>(
      shop,
      `
        query CurrentSkus($ids: [ID!]!) {
          nodes(ids: $ids) {
            ... on ProductVariant {
              id
              sku
            }
          }
        }
      `,
      { ids: ids.slice(start, start + 250) },
    );
    for (const node of data.nodes) if (node) skus.set(node.id, node.sku);
  }
  if (!allowDeleted && ids.some((id) => !skus.has(id)))
    throw new SyncError(
      "A Shopify variant no longer exists. Manual review required.",
    );
  return skus;
}
export async function readOrderAvailability(
  shop: string,
  locationId: string,
  lines: PaidOrder["lines"],
): Promise<Record<string, number>> {
  const ids = [
    ...new Set(
      lines
        .filter(
          (line) =>
            line.inventoryTracked &&
            /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(line.variantId),
        )
        .map((line) => line.variantId),
    ),
  ];
  const balances: [string, number][] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const { nodes } = await graphql<{ nodes: (InventoryVariant | null)[] }>(
      shop,
      `
        query PaidOrderAvailability($ids: [ID!]!, $location: ID!) {
          nodes(ids: $ids) {
            ... on ProductVariant {
              id
              inventoryItem {
                tracked
                inventoryLevel(locationId: $location) {
                  quantities(names: ["available"]) {
                    name
                    quantity
                  }
                }
              }
            }
          }
        }
      `,
      { ids: ids.slice(start, start + 100), location: locationId },
    );
    for (const node of nodes) {
      if (!node?.inventoryItem?.tracked) continue;
      const available = node.inventoryItem.inventoryLevel?.quantities.find(
        (value) => value.name === "available",
      )?.quantity;
      if (available !== undefined && Number.isSafeInteger(available))
        balances.push([node.id, available]);
    }
  }
  return Object.fromEntries(balances);
}

function quantity(variant: InventoryVariant, name: string): number {
  const value = variant.inventoryItem.inventoryLevel?.quantities.find(
    (q) => q.name === name,
  )?.quantity;
  if (value === undefined || !Number.isSafeInteger(value))
    throw new SyncError("Shopify inventory quantities are incomplete.");
  return value;
}
function commitmentFingerprint(snapshot: InventorySnapshot): string {
  return JSON.stringify({
    inventory: snapshot.variants.map((v) => [
      v.id,
      v.sku,
      quantity(v, "available"),
      quantity(v, "committed"),
      quantity(v, "reserved"),
    ]),
    orders: snapshot.orders.map((o) => [
      o.id,
      o.updatedAt,
      o.displayFinancialStatus,
      o.cancelledAt,
      o.refunds,
      o.lineItems,
      o.fulfillmentOrders,
    ]),
  });
}

function inventorySkus(variants: InventoryVariant[]) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { sku } of variants) {
    if (!sku?.trim()) continue;
    if (seen.has(sku)) duplicates.add(sku);
    seen.add(sku);
  }
  return { duplicates, skus: [...seen].filter((sku) => !duplicates.has(sku)) };
}

export async function inventoryPreview(shop: string): Promise<
  {
    variantId: string;
    sku: string;
    shopify: number;
    odoo: number | null;
    error: string | null;
    name?: string;
    odooName?: string;
    issue?: CatalogIssue;
  }[]
> {
  const settings = await db.syncSettings.findUniqueOrThrow({ where: { shop } });
  const mapping = parseMapping(settings.mapping);
  const variants = await loadInventoryVariants(shop, mapping.locationId);
  const { duplicates, skus } = inventorySkus(variants);
  const matches = new Map<string, { odoo: number | null; odooName: string }>();
  const errors = new Map<string, { error: string; issue: CatalogIssue }>();
  const batchSize = 200;
  for (let start = 0; start < skus.length; start += batchSize) {
    const products = await resolveProducts(
      skus.slice(start, start + batchSize),
      mapping,
      (sku, error, issue) => errors.set(sku, { error: error.message, issue }),
    );
    for (const [sku, product] of products) {
      const odoo = Number.isSafeInteger(product.free_qty)
        ? Math.max(0, product.free_qty)
        : null;
      matches.set(sku, { odoo, odooName: product.name });
      if (odoo === null) {
        errors.set(sku, {
          error: "Fractional or invalid free stock requires manual review.",
          issue: "ineligible",
        });
      }
    }
  }
  return variants.map((variant) => {
    const base = {
      variantId: variant.id,
      name: variant.displayName,
      sku: variant.sku || "(missing SKU)",
      shopify: quantity(variant, "available"),
    };
    if (!variant.sku?.trim() || duplicates.has(variant.sku)) {
      return {
        ...base,
        odoo: null,
        issue: !variant.sku?.trim() ? "missing_sku" : "duplicate_sku",
        error:
          "Missing or duplicate Shopify SKU. Correct the match before syncing this product.",
      };
    }
    return {
      ...base,
      odoo: null,
      error: null,
      ...matches.get(variant.sku),
      ...errors.get(variant.sku),
    };
  });
}

export async function publishInventory(shop: string): Promise<void> {
  const observedAt = new Date();
  try {
    const settings = await db.syncSettings.findUniqueOrThrow({
      where: { shop },
    });
    if (!settings.installed || !settings.enabled || !settings.publishing)
      return;
    if (process.env.LIVE_TEST_CONFIRMED !== "true")
      throw new SyncError(
        "Inventory publishing requires the approved live test acknowledgement.",
      );
    await assertWritable(shop);
    const mapping = parseMapping(settings.mapping);
    const before = await loadInventorySnapshot(shop);
    await reconcileOrders(shop);
    await processDueDeliveries(shop, new Date());
    // Only open commitments need completed jobs. Unfinished deductions can
    // block a SKU even when their order is absent from the Shopify snapshot.
    const jobs = await db.syncJob.findMany({
      where: {
        shop,
        OR: [
          { status: { notIn: ["synced", "manual"] } },
          {
            orderId: { in: before.orders.map((order) => numericId(order.id)) },
          },
        ],
      },
      select: { orderId: true, status: true, lines: true, progress: true },
      orderBy: { orderId: "asc" },
    });
    const completedOrders = new Set<string>();
    const completedVariants = new Set<string>();
    const pendingJobs = [];
    for (const job of jobs) {
      if (job.status === "synced" || job.status === "manual") {
        completedOrders.add(job.orderId);
      } else {
        const lines = paidLines(job);
        pendingJobs.push({ orderId: job.orderId, lines });
        for (const line of lines)
          if (line.completedDelivery || line.manual)
            completedVariants.add(`${job.orderId}:${line.variantId}`);
      }
    }
    const holds = await db.productReview.findMany({
      where: { shop, clearedAt: null },
      select: { sku: true },
    });
    const heldSkus = new Set(holds.map((hold) => hold.sku));
    if (holds.some((h) => !h.sku))
      throw new SyncError(
        "Unmatched refund/cancellation requires manual review before publishing.",
      );
    const snapshot = await loadInventorySnapshot(shop);
    if (commitmentFingerprint(before) !== commitmentFingerprint(snapshot))
      throw new SyncError(
        "Shopify commitments changed during reconciliation. Retry next cycle.",
      );
    const { duplicates: duplicateSkus, skus: eligibleSkus } = inventorySkus(
      snapshot.variants,
    );
    const blockedByOrder = deductionBlocks(pendingJobs);
    const pendingOrderIds = new Set(pendingJobs.map((job) => job.orderId));
    const commitments = new Map<
      string,
      { total: number; unaccounted: number }
    >();
    for (const order of snapshot.orders) {
      lines(order);
      if (
        order.fulfillmentOrders?.pageInfo.hasNextPage ||
        !order.fulfillmentOrders
      )
        throw new SyncError(
          "Cannot verify every Shopify fulfillment allocation.",
        );
      for (const allocation of order.fulfillmentOrders.nodes) {
        if (allocation.lineItems.pageInfo.hasNextPage)
          throw new SyncError(
            "Too many fulfillment lines to verify automatically.",
          );
        if (!allocation.assignedLocation.location)
          throw new SyncError("Unassigned Shopify commitments require review.");
        if (allocation.assignedLocation.location.id !== mapping.locationId)
          continue;
        for (const remaining of allocation.lineItems.nodes) {
          if (
            !Number.isSafeInteger(remaining.remainingQuantity) ||
            remaining.remainingQuantity < 0
          )
            throw new SyncError("Invalid Shopify commitment quantity.");
          if (!remaining.remainingQuantity) continue;
          const line = order.lineItems.nodes.find(
            (l) => l.id === remaining.lineItem.id,
          );
          // Deleted variants cannot be published. Each remaining variant must
          // still reconcile its own committed quantity before any write.
          if (line && !line.variant && pendingOrderIds.has(numericId(order.id)))
            continue;
          if (!line?.variant)
            throw new SyncError(
              "A committed Shopify item has no variant match.",
            );
          const key = line.variant.id,
            old = commitments.get(key) || { total: 0, unaccounted: 0 };
          const paid = order.displayFinancialStatus === "PAID";
          const orderId = numericId(order.id);
          const done =
            completedOrders.has(orderId) ||
            completedVariants.has(`${orderId}:${key}`);
          const time = paidTime(order),
            historical =
              paid &&
              time &&
              settings.activatedAt &&
              time < settings.activatedAt;
          old.total += remaining.remainingQuantity;
          if (!done && !historical)
            old.unaccounted += remaining.remainingQuantity;
          commitments.set(key, old);
        }
      }
    }
    const last = await loadInventorySnapshot(shop);
    if (commitmentFingerprint(last) !== commitmentFingerprint(snapshot))
      throw new SyncError(
        "Shopify commitments changed before publishing. Retry next cycle.",
      );
    let errors = 0;
    let inventoryMatchCount = 0;
    const rows: CatalogRow[] = [];
    const skuIssues = new Map<string, { issue: CatalogIssue; error: string }>();
    const balanceIssues = new Map<number, SyncError>();
    const productsBySku = new Map<string, Product>();
    const balances = new Map<number, number>();
    for (let start = 0; start < eligibleSkus.length; start += 200) {
      const products = await resolveProducts(
        eligibleSkus.slice(start, start + 200),
        mapping,
        (sku, error, issue) =>
          skuIssues.set(sku, { issue, error: error.message }),
      );
      if (!products.size) continue;
      for (const [sku, product] of products) productsBySku.set(sku, product);
      const stock = await readSellableStock(
        [...products.values()].map((product) => product.id),
        settings,
        (id, error) => balanceIssues.set(id, error),
      );
      for (const [id, free] of stock) balances.set(id, free);
    }
    const checks: InventoryCheck[] = [];
    for (const variant of snapshot.variants) {
      if (checks.length >= 500) {
        await recordInventoryChecks(shop, mapping.locationId, checks);
        checks.length = 0;
      }
      assertExecutionTime();
      const expected = quantity(variant, "available");
      const row: CatalogRow = {
        variantId: variant.id,
        name: variant.displayName,
        sku: variant.sku,
        current: String(expected),
        issue: "unchecked",
        status: "blocked",
      };
      rows.push(row);
      try {
        const deductionError = blockedByOrder(variant);
        if (!variant.sku?.trim() || duplicateSkus.has(variant.sku)) {
          row.issue = !variant.sku?.trim() ? "missing_sku" : "duplicate_sku";
          row.status = "skipped";
          row.error = deductionError ?? "Missing or duplicate Shopify SKU.";
          continue;
        }
        const product = productsBySku.get(variant.sku);
        if (!product) {
          Object.assign(row, skuIssues.get(variant.sku));
          if (deductionError) row.error = deductionError;
          row.status = "skipped";
          continue;
        }
        row.issue = null;
        row.odooName = product.name;
        if (Number.isSafeInteger(product.free_qty))
          row.source = String(product.free_qty);
        if (heldSkus.has(variant.sku))
          throw new SyncError(
            `SKU ${variant.sku}: manual Odoo correction awaits review.`,
          );
        if (deductionError) throw new SyncError(deductionError);
        const commitment = commitments.get(variant.id) || {
          total: 0,
          unaccounted: 0,
        };
        if (commitment.total !== quantity(variant, "committed"))
          throw new SyncError(
            `SKU ${variant.sku}: Shopify commitments cannot be reconciled.`,
          );
        const balanceIssue = balanceIssues.get(product.id);
        if (balanceIssue) throw balanceIssue;
        let free = balances.get(product.id)!;
        const reserved = quantity(variant, "reserved");
        let target = Math.max(0, free - commitment.unaccounted - reserved);
        if (target !== expected) {
          const stock = await readSellableStock([product.id], settings);
          free = stock.get(product.id)!;
          target = Math.max(0, free - commitment.unaccounted - reserved);
        }
        row.source = String(free);
        row.target = String(target);
        if (target === expected) {
          row.status = "aligned";
          checks.push({
            inventoryItemId: variant.inventoryItem.id,
            sku: variant.sku,
            expected,
            error: null,
          });
          inventoryMatchCount++;
          continue;
        }
        await assertWritable(shop);
        const current = await db.syncSettings.findUniqueOrThrow({
          where: { shop },
        });
        if (!current.publishing)
          throw new SyncError(
            "Inventory publishing was disabled before this update.",
          );
        const fresh = await loadInventorySnapshot(shop);
        if (commitmentFingerprint(fresh) !== commitmentFingerprint(snapshot))
          throw new SyncError(
            "Shopify commitments changed during stock reads. Retry after reconciliation.",
          );
        const pending = await db.syncJob.findMany({
          where: { shop, status: { notIn: ["synced", "manual"] } },
          select: { lines: true, orderId: true, progress: true },
          orderBy: { orderId: "asc" },
        });
        const newBlock = deductionBlocks(
          pending.map((job) => ({
            orderId: job.orderId,
            lines: paidLines(job),
          })),
        )(variant);
        if (newBlock) throw new SyncError(newBlock);
        if (
          await db.productReview.count({
            where: {
              shop,
              clearedAt: null,
              OR: [{ sku: variant.sku }, { sku: null }],
            },
          })
        )
          throw new SyncError("New manual-review hold blocks publication.");
        const id = randomUUID();
        await db.inventoryPublish.create({
          data: {
            id,
            shop,
            inventoryItemId: variant.inventoryItem.id,
            sku: variant.sku,
            locationId: mapping.locationId,
            expected,
            target,
          },
        });
        try {
          const data = await graphql<{
            inventorySetQuantities: {
              userErrors: { code: string; message: string }[];
            };
          }>(
            shop,
            `
              mutation inventorySetQuantities(
                $input: InventorySetQuantitiesInput!
                $key: String!
              ) {
                inventorySetQuantities(input: $input) @idempotent(key: $key) {
                  userErrors {
                    code
                    message
                  }
                  inventoryAdjustmentGroup {
                    changes {
                      quantityAfterChange
                    }
                  }
                }
              }
            `,
            {
              key: id,
              input: {
                name: "available",
                reason: "correction",
                referenceDocumentUri: `odoo-sync://inventory/${id}`,
                quantities: [
                  {
                    inventoryItemId: variant.inventoryItem.id,
                    locationId: mapping.locationId,
                    quantity: target,
                    changeFromQuantity: expected,
                  },
                ],
              },
            },
          );
          const failed = data.inventorySetQuantities.userErrors.length > 0;
          await db.inventoryPublish.update({
            where: { id },
            data: {
              status: failed ? "conflict" : "synced",
              error: failed
                ? "Shopify rejected the inventory update. Reconcile before retrying."
                : null,
            },
          });
          if (!failed) {
            row.status = "synced";
            row.current = String(target);
            inventoryMatchCount++;
            variant.inventoryItem.inventoryLevel!.quantities.find(
              (q) => q.name === "available",
            )!.quantity = target;
          }
          if (failed) {
            row.status = "conflict";
            row.error = "Shopify rejected the inventory update.";
            errors++;
          }
        } catch (error) {
          if (error instanceof SyncError && error.rejected) {
            await db.inventoryPublish.update({
              where: { id },
              data: { status: "not_sent", error: publicError(error) },
            });
            throw error;
          }
          await db.inventoryPublish.update({
            where: { id },
            data: { status: "uncertain", error: publicError(error) },
          });
          row.status = "uncertain";
          row.error = publicError(error);
          await recordReview(
            shop,
            `publish:${id}`,
            "inventory",
            [{ sku: variant.sku }],
            "Inventory-write response was lost. Verify Shopify and Odoo stock, then confirm review.",
          );
          errors++;
        }
      } catch (error) {
        if (error instanceof ExecutionDeadlineError) throw error;
        errors++;
        row.error = publicError(error);
        checks.push({
          inventoryItemId: variant.inventoryItem.id,
          sku: variant.sku,
          expected,
          error: row.error,
        });
      }
    }
    await recordInventoryChecks(shop, mapping.locationId, checks);
    await saveCatalog(
      shop,
      "inventory",
      observedAt,
      {
        installed: true,
        enabled: true,
        publishing: true,
        checkedAt: settings.checkedAt,
        mapping: { equals: { ...mapping } },
      },
      {
        inventoryMatchCount,
        error: errors
          ? "Some products are blocked. Review the inventory update log."
          : null,
      },
      rows,
    );
  } catch (error) {
    if (error instanceof ExecutionDeadlineError) throw error;
    await db.syncSettings.update({
      where: { shop },
      data: { error: publicError(error) },
    });
  }
}

import { randomUUID } from "node:crypto";
import { Prisma, type SyncJob, type SyncLine } from "@prisma/client";
import db from "../db.server";

export type PaidOrder = {
  orderId: string;
  paidAt: Date;
  lines: {
    variantId: string;
    sku: string | null;
    name?: string;
    quantity: number;
    inventoryTracked: boolean;
    completedDelivery?: string;
    issue?: string;
    manual?: boolean;
    review?: boolean;
  }[];
};
export function pendingLine(line: PaidOrder["lines"][number]) {
  return line.inventoryTracked && !line.completedDelivery && !line.manual;
}

// Positions refer to the immutable paid snapshot, including repeated variants.
export function paidLines(
  job: Pick<SyncJob, "lines"> & { progress: SyncLine[] },
) {
  const lines = [...(job.lines as PaidOrder["lines"])];
  for (const row of job.progress) {
    const line = lines[row.position];
    if (!line?.inventoryTracked)
      throw new SyncError("Invalid saved order line.", false, true);
    lines[row.position] = {
      ...line,
      sku: row.sku,
      ...(row.deliveryName && { completedDelivery: row.deliveryName }),
      ...(row.review && { review: true }),
      ...(row.manual && { manual: true }),
      ...(row.issue && { issue: row.issue }),
    };
  }
  return lines;
}

export function progressUpdates(
  jobId: string,
  lines: PaidOrder["lines"],
  original: PaidOrder["lines"],
) {
  return lines.flatMap((line, position) => {
    const old = original[position];
    if (
      line.sku === old.sku &&
      line.issue === old.issue &&
      line.completedDelivery === old.completedDelivery &&
      line.review === old.review &&
      line.manual === old.manual
    )
      return [];
    const fields = {
      sku: line.sku,
      issue: line.issue ?? null,
      deliveryName: line.completedDelivery ?? null,
      manual: !!line.manual,
      review: !!line.review,
    };
    return [
      {
        where: { jobId_position: { jobId, position } },
        create: { position, ...fields },
        update: fields,
      },
    ];
  });
}

export function nextCheck(now: Date, checks: number) {
  return new Date(
    now.getTime() + skuCheckInterval * Math.min(12, 2 ** Math.min(checks, 4)),
  );
}
export type PaidOrderInventory = {
  capturedAt: string;
  shopify: Record<string, number>;
  odoo: Record<string, number>;
};
export type Mapping = {
  warehouseId: number;
  companyId: number;
  operationId: number;
  sourceId: number;
  destinationId: number;
  locationId: string;
};
let workerOwner: string | undefined;

export function getWorkerOwner(): string {
  return (workerOwner ??= randomUUID());
}
export const missingSkuPrefix = "Missing SKU.";
export const missingReferenceSuffix =
  ": expected one existing Odoo Internal Reference; found 0.";
export const skuCheckInterval = 5 * 60_000;
export function missingSkuMessage(item: string) {
  return `${missingSkuPrefix} Set the Shopify SKU for ${item} to its Odoo Internal Reference. Automatic checks continue.`;
}
export class SyncError extends Error {
  constructor(
    message: string,
    public transient = false,
    public review = false,
    public rejected = false,
  ) {
    super(message);
  }
}
export function publicError(error: unknown): string {
  return error instanceof SyncError
    ? error.message
    : "Unexpected sync error. Check connection and review the job before retrying.";
}
export function assertShop(shop: string): void {
  if (process.env.VERCEL && process.env.VERCEL_ENV !== "production")
    throw new SyncError(
      "Production inventory connections are unavailable in preview deployments.",
    );
  if (!process.env.ALLOWED_SHOP || shop !== process.env.ALLOWED_SHOP)
    throw new SyncError(
      "This app is configured for a different Shopify store.",
    );
}
export function numericId(value: unknown): string {
  if (typeof value === "number" && (!Number.isSafeInteger(value) || value <= 0))
    throw new SyncError("Unsafe Shopify ID; review required.");
  const id = String(value).replace(/^gid:\/\/shopify\/\w+\//, "");
  if (!/^[1-9]\d*$/.test(id))
    throw new SyncError("Missing or invalid Shopify ID.");
  return id;
}
export function parseMapping(value: Prisma.JsonValue | null): Mapping {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new SyncError(
      "Choose and verify a warehouse and Shopify location first.",
    );
  const m = value as unknown as Mapping;
  if (
    ![
      "warehouseId",
      "companyId",
      "operationId",
      "sourceId",
      "destinationId",
    ].every(
      (k) =>
        Number.isSafeInteger(m[k as keyof Mapping]) &&
        Number(m[k as keyof Mapping]) > 0,
    ) ||
    !/^gid:\/\/shopify\/Location\/\d+$/.test(m.locationId)
  )
    throw new SyncError("Invalid warehouse/location mapping.");
  return m;
}
export async function assertWritable(shop: string): Promise<void> {
  assertShop(shop);
  if (
    process.env.CLOUDFLARE_CONNECTOR === "true" &&
    process.env.CLOUDFLARE_ALLOW_WRITES !== "true"
  )
    throw new SyncError("Cloudflare sync writes are disabled.", true);
  const s = await db.syncSettings.findUnique({ where: { shop } });
  const lease = await db.workerLease.findUnique({ where: { id: "sync" } });
  if (!s?.installed || !s.enabled)
    throw new SyncError(
      "Sync is disabled or the app is uninstalled.",
      false,
      true,
    );
  if (
    !lease ||
    lease.owner !== getWorkerOwner() ||
    lease.expiresAt <= new Date()
  )
    throw new SyncError(
      "Worker lease expired; reconciliation is required.",
      true,
    );
}
export async function enqueuePaidOrder(
  shop: string,
  receiptId: string,
  order: PaidOrder,
): Promise<SyncJob | null> {
  assertShop(shop);
  const orderId = numericId(order.orderId);
  if (
    !receiptId ||
    Number.isNaN(order.paidAt.getTime()) ||
    !Array.isArray(order.lines) ||
    order.lines.some(
      (l) => !Number.isSafeInteger(l.quantity) || l.quantity <= 0,
    )
  )
    throw new SyncError("Invalid paid-order snapshot.");
  return db.$transaction(async (tx) => {
    const receipt = await tx.webhookReceipt.createMany({
      data: [{ shop, receiptId }],
      skipDuplicates: true,
    });
    if (!receipt.count) return null;
    const s = await tx.syncSettings.findUnique({ where: { shop } });
    if (
      !s?.installed ||
      !s.enabled ||
      !s.activatedAt ||
      order.paidAt < s.activatedAt
    )
      return null;
    parseMapping(s.mapping);
    const priorReview = await tx.productReview.findFirst({
      where: { shop, orderId },
      orderBy: { clearedAt: { sort: "desc", nulls: "first" } },
      select: { clearedAt: true, reason: true },
    });
    const [created] = await tx.syncJob.createManyAndReturn({
      skipDuplicates: true,
      data: [
        {
          shop,
          orderId,
          paidAt: order.paidAt,
          // Only payment fields can enter the immutable snapshot.
          lines: order.lines.map(
            ({ variantId, sku, name, quantity, inventoryTracked }) => ({
              variantId,
              sku,
              ...(name ? { name } : {}),
              quantity,
              inventoryTracked,
            }),
          ),
          mapping: s.mapping as Prisma.InputJsonValue,
          ...(priorReview
            ? {
                status: priorReview.clearedAt ? "manual" : "review",
                error: priorReview.reason,
              }
            : {}),
        },
      ],
    });
    return created ?? null;
  });
}
type WebhookLine = {
  variant_id?: unknown;
  sku?: unknown;
  name?: unknown;
  quantity?: unknown;
  variant_inventory_management?: unknown;
  gift_card?: unknown;
};
type EventPayload = {
  id?: unknown;
  admin_graphql_api_id?: unknown;
  order_id?: unknown;
  updated_at?: string;
  created_at?: string;
  line_items?: WebhookLine[];
  refund_line_items?: { line_item?: WebhookLine }[];
};
export async function recordReview(
  shop: string,
  eventKey: string,
  orderId: string,
  lines: { sku: string | null; variantId?: string | null }[],
  reason: string,
): Promise<void> {
  const affected = lines.length ? lines : [{ sku: null }];
  await db.$transaction(async (tx) => {
    await tx.productReview.createMany({
      skipDuplicates: true,
      data: affected.map((line, index) => ({
        shop,
        eventKey: eventKey + ":" + index,
        orderId,
        sku: line.sku || null,
        variantId: line.variantId || null,
        reason,
      })),
    });
    if (
      await tx.productReview.count({
        where: { shop, orderId, clearedAt: null },
      })
    )
      await tx.syncJob.updateMany({
        where: { shop, orderId, status: { not: "synced" } },
        data: { status: "review", error: reason, revision: { increment: 1 } },
      });
  });
}
export async function handleOrderEvent(
  shop: string,
  receipt: string,
  topic: string,
  payload: unknown,
): Promise<void> {
  assertShop(shop);
  if (!payload || typeof payload !== "object")
    throw new SyncError("Invalid Shopify event.");
  const p = payload as EventPayload;
  if (topic === "ORDERS_PAID") {
    if (!Array.isArray(p.line_items))
      throw new SyncError("Paid event has no line items.");
    const lines = p.line_items.map((l) => {
      if (
        typeof l.quantity !== "number" ||
        !Number.isSafeInteger(l.quantity) ||
        l.quantity <= 0
      )
        throw new SyncError("Invalid line quantity.");
      const tracked =
        l.gift_card !== true && l.variant_inventory_management !== null;
      if (tracked && l.variant_inventory_management === undefined)
        throw new SyncError(
          "Inventory tracking metadata missing; review the paid order.",
        );
      return {
        variantId: l.variant_id
          ? `gid://shopify/ProductVariant/${numericId(l.variant_id)}`
          : "",
        sku: typeof l.sku === "string" ? l.sku : null,
        ...(typeof l.name === "string" && l.name ? { name: l.name } : {}),
        quantity: l.quantity,
        inventoryTracked: tracked,
      };
    });
    await enqueuePaidOrder(shop, receipt, {
      orderId: numericId(p.admin_graphql_api_id || p.id),
      paidAt: new Date(p.updated_at || p.created_at || ""),
      lines,
    });
  } else if (topic === "ORDERS_CANCELLED" || topic === "REFUNDS_CREATE") {
    const s = await db.syncSettings.findUnique({ where: { shop } });
    if (!s?.installed || !s.enabled) return;
    const lines =
      topic === "REFUNDS_CREATE"
        ? p.refund_line_items?.map((l) => l.line_item || {})
        : p.line_items;
    const orderId = numericId(
      topic === "REFUNDS_CREATE" ? p.order_id : p.admin_graphql_api_id || p.id,
    );
    const eventKey =
      topic === "REFUNDS_CREATE"
        ? `refund:${numericId(p.id)}`
        : `cancel:${orderId}`;
    await recordReview(
      shop,
      eventKey,
      orderId,
      (lines || []).map((l) => ({
        sku: typeof l.sku === "string" ? l.sku : null,
        variantId: l.variant_id
          ? `gid://shopify/ProductVariant/${numericId(l.variant_id)}`
          : null,
      })),
      "Correct this refund/cancellation manually in Odoo, then confirm review.",
    );
    await db.webhookReceipt.upsert({
      where: { shop_receiptId: { shop, receiptId: receipt } },
      create: { shop, receiptId: receipt },
      update: {},
    });
  }
}

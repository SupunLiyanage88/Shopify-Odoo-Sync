import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import db from "../db.server";
import { databaseTable } from "../db-tables.server";
import type { PaidOrder } from "./jobs.server";

type Job = { orderId: string; lines: Prisma.JsonValue };

export function deductionBlocks(jobs: Job[], variants: Set<string>) {
  const bySku = new Map<string, string>();
  const byVariant = new Map<string, string>();
  let unknown: string | undefined;
  // Keep one deterministic example per blocker even when many orders overlap.
  for (const { orderId, lines } of jobs) {
    for (const line of lines as PaidOrder["lines"]) {
      if (line.inventoryTracked === false) continue;
      if (line.sku?.trim() && !bySku.has(line.sku))
        bySku.set(line.sku, orderId);
      if (line.variantId && variants.has(line.variantId)) {
        if (!byVariant.has(line.variantId))
          byVariant.set(line.variantId, orderId);
      } else if (!line.sku?.trim()) {
        unknown ??= orderId;
      }
    }
  }
  return (variant: { id: string; sku: string | null }) => {
    const order =
      unknown ?? byVariant.get(variant.id) ?? bySku.get(variant.sku ?? "");
    if (!order) return;
    const reason = unknown
      ? "A tracked line has no SKU or matching variant. All stock updates are paused."
      : "Review this order in Paid orders.";
    return `Shopify order ${order}: paid-order deduction is incomplete. ${reason}`;
  };
}

export type InventoryCheck = {
  inventoryItemId: string;
  sku: string | null;
  expected: number;
  error: string | null;
};

// Record transitions only. Real Shopify write attempts retain their own audit trail.
export async function recordInventoryChecks(
  shop: string,
  locationId: string,
  checks: InventoryCheck[],
) {
  for (let i = 0; i < checks.length; i += 500) {
    const batch = checks.slice(i, i + 500);
    const latest = await db.$queryRaw<
      (InventoryCheck & { status: string; locationId: string })[]
    >(Prisma.sql`
      SELECT previous.* FROM (VALUES ${Prisma.join(
        batch.map(
          ({ inventoryItemId }) => Prisma.sql`(${inventoryItemId}::text)`,
        ),
      )}) AS items(id)
      CROSS JOIN LATERAL (
        SELECT "inventoryItemId", "locationId", "status", "sku", "expected", "error"
        FROM ${databaseTable("InventoryPublish")}
        WHERE "shop" = ${shop} AND "inventoryItemId" = items.id
        ORDER BY "createdAt" DESC, "id" DESC LIMIT 1
      ) AS previous
    `);
    const prior = new Map(latest.map((row) => [row.inventoryItemId, row]));
    const changed = batch.filter(
      ({ inventoryItemId, sku, expected, error }) => {
        const last = prior.get(inventoryItemId);
        const blocked =
          last?.status === "blocked" && last.locationId === locationId;
        if (!error)
          return (
            blocked &&
            last.error?.includes("paid-order deduction is incomplete")
          );
        return (
          !blocked ||
          last.sku !== sku ||
          last.expected !== expected ||
          last.error !== error
        );
      },
    );
    if (changed.length)
      await db.inventoryPublish.createMany({
        data: changed.map((check) => ({
          ...check,
          id: randomUUID(),
          shop,
          locationId,
          target: check.expected,
          status: check.error ? "blocked" : "aligned",
        })),
      });
  }
}

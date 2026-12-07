import { Prisma } from "@prisma/client";
import db from "../db.server";
import { databaseTable } from "../db-tables.server";

export const publishFailureStatuses = [
  "blocked",
  "conflict",
  "not_sent",
  "uncertain",
];

function publishFailures(shop: string, kind: "inventory" | "price") {
  const [table, item] =
    kind === "inventory"
      ? [databaseTable("InventoryPublish"), Prisma.sql`"inventoryItemId"`]
      : [databaseTable("PricePublish"), Prisma.sql`"variantId"`];
  return {
    table,
    where: Prisma.sql`
      entry."shop" = ${shop}
      AND entry."status" IN (${Prisma.join(publishFailureStatuses)})
      AND NOT EXISTS (
        SELECT 1 FROM ${table} AS newer
        WHERE newer."shop" = entry."shop" AND newer.${item} = entry.${item}
          AND (newer."createdAt", newer."id") > (entry."createdAt", entry."id")
      )
    `,
  };
}

type OverviewRow = {
  orders: bigint;
  pending: bigint;
  corrections: bigint;
  inventory: bigint;
  prices: bigint;
  lastOrder: Date | null;
  lastInventory: Date | null;
  lastPrice: Date | null;
};

export async function loadOverview(
  shop: string,
  orderIssues: string[],
  currentOrders: string[],
) {
  const inventory = publishFailures(shop, "inventory");
  const prices = publishFailures(shop, "price");
  const jobs = databaseTable("SyncJob");
  const [result] = await db.$queryRaw<OverviewRow[]>`
    SELECT
      (SELECT COUNT(*) FROM ${jobs}
        WHERE "shop" = ${shop} AND "status" IN (${Prisma.join(orderIssues)})) AS orders,
      (SELECT COUNT(*) FROM ${jobs}
        WHERE "shop" = ${shop} AND "status" IN (${Prisma.join(currentOrders)})) AS pending,
      (SELECT COUNT(*) FROM ${databaseTable("ProductReview")}
        WHERE "shop" = ${shop} AND "clearedAt" IS NULL) AS corrections,
      (SELECT COUNT(*) FROM ${inventory.table} AS entry WHERE ${inventory.where}) AS inventory,
      (SELECT COUNT(*) FROM ${prices.table} AS entry WHERE ${prices.where}) AS prices,
      (SELECT "updatedAt" FROM ${jobs} WHERE "shop" = ${shop} AND "status" = 'synced'
        ORDER BY "updatedAt" DESC LIMIT 1) AS "lastOrder",
      (SELECT "updatedAt" FROM ${inventory.table} WHERE "shop" = ${shop} AND "status" = 'synced'
        ORDER BY "updatedAt" DESC LIMIT 1) AS "lastInventory",
      (SELECT "updatedAt" FROM ${prices.table} WHERE "shop" = ${shop} AND "status" = 'synced'
        ORDER BY "updatedAt" DESC LIMIT 1) AS "lastPrice"
  `;
  return {
    orders: Number(result.orders),
    pending: Number(result.pending),
    corrections: Number(result.corrections),
    inventory: Number(result.inventory),
    prices: Number(result.prices),
    lastOrder: result.lastOrder?.toISOString(),
    lastInventory: result.lastInventory?.toISOString(),
    lastPrice: result.lastPrice?.toISOString(),
  };
}

export async function publishFailurePage(
  shop: string,
  kind: "inventory" | "price",
  limit: number,
  before: string | null,
) {
  const { table, where } = publishFailures(shop, kind);
  const cursor = before
    ? Prisma.sql`AND (entry."createdAt", entry."id") < (
        SELECT "createdAt", "id" FROM ${table} WHERE "id" = ${before} AND "shop" = ${shop}
      )`
    : Prisma.empty;
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT entry."id" FROM ${table} AS entry WHERE ${where} ${cursor}
    ORDER BY entry."createdAt" DESC, entry."id" DESC LIMIT ${limit}
  `;
  return rows.map((row) => row.id);
}

import { Prisma } from "@prisma/client";
import { databaseSchema } from "./db.server";

// Prisma's driver adapter qualifies model queries, but raw SQL uses PostgreSQL's search_path.
const schema = Prisma.raw(`"${databaseSchema.replaceAll('"', '""')}"`);

export function databaseTable(name: "SyncJob" | "ProductReview" | "InventoryPublish" | "PricePublish") {
  return Prisma.sql`${schema}.${Prisma.raw(`"${name}"`)}`;
}

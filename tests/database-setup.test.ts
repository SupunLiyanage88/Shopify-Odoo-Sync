import { expect, test } from "vitest";
import db from "../app/db.server";

test("connector migrations enable row-level security on the PostgreSQL tables", async () => {
  const tables = await db.$queryRaw<{ tablename: string; rowsecurity: boolean }[]>`
    SELECT tablename, rowsecurity
    FROM pg_tables
    WHERE schemaname = current_schema()
      AND tablename <> '_prisma_migrations'
    ORDER BY tablename
  `;
  expect(tables).toEqual(
    [
      "InventoryPublish",
      "PricePublish",
      "ProductReview",
      "Session",
      "SyncJob",
      "SyncSettings",
      "SyncVariant",
      "WebhookReceipt",
      "WorkerLease",
    ].map((tablename) => ({ tablename, rowsecurity: true })),
  );
});

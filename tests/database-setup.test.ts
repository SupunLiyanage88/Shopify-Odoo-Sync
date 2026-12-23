import { expect, test } from "vitest";
import db, { runtimeDatabaseUrl } from "../app/db.server";

test("only Supabase session URLs without an explicit pool limit get a default cap", () => {
  const session =
    "postgresql://user@host.pooler.supabase.com:5432/db?sslmode=require";
  expect(runtimeDatabaseUrl(session)).toBe(`${session}&connection_limit=2`);
  for (const url of [
    `${session}&connection_limit=4`,
    session.replace(":5432", ":6543"),
    session.replace("host.pooler.supabase.com", "localhost"),
  ]) {
    expect(runtimeDatabaseUrl(url)).toBe(url);
  }
});

test("connector migrations enable row-level security on the PostgreSQL tables", async () => {
  const tables = await db.$queryRaw<
    { tablename: string; rowsecurity: boolean }[]
  >`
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
      "SyncDelivery",
      "SyncJob",
      "SyncLine",
      "SyncSettings",
      "SyncVariant",
      "WebhookReceipt",
      "WorkerLease",
    ].map((tablename) => ({ tablename, rowsecurity: true })),
  );
});

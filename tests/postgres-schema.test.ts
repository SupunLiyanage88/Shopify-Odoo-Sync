import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
test("PostgreSQL deployment models remain identical to local durable job models", () => {
  execFileSync(process.execPath, ["scripts/postgres-schema.mjs"]);
  const local = readFileSync("prisma/schema.prisma", "utf8");
  const postgres = readFileSync("prisma/postgres/schema.prisma", "utf8");
  expect(postgres.slice(postgres.indexOf("model SyncSettings"))).toBe(
    local.slice(local.indexOf("model SyncSettings")),
  );
  expect(postgres).toMatch(/provider\s*=\s*"postgresql"/);
  expect(postgres).toContain('binaryTargets = ["native", "rhel-openssl-3.0.x"]');
  const migration = readFileSync(
    "prisma/postgres/migrations/20261013000000_initial/migration.sql",
    "utf8",
  );
  expect(migration).toContain("SyncJob_shop_orderId_key");
  expect(migration).toContain("WebhookReceipt_shop_receiptId_key");
  expect(migration).toContain('CREATE TABLE "WorkerLease"');
});

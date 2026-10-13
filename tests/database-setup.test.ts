import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
test("database setup creates a missing file and never overwrites an existing database", () => {
  const path = resolve(`.tmp/init-${randomUUID()}.sqlite`);
  const env = { ...process.env, DATABASE_URL: `file:${path}` };
  try {
    execFileSync(process.execPath, ["scripts/init-db.mjs"], { env });
    expect(existsSync(path)).toBe(true);
    writeFileSync(path, "existing-data");
    execFileSync(process.execPath, ["scripts/init-db.mjs"], { env });
    expect(readFileSync(path, "utf8")).toBe("existing-data");
  } finally {
    if (existsSync(path)) unlinkSync(path);
  }
});

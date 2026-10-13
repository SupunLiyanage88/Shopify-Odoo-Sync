import { mkdirSync, openSync, closeSync } from "node:fs";
import { dirname, resolve } from "node:path";
const url = process.env.DATABASE_URL;
if (!url?.startsWith("file:") || url.length <= 5)
  throw new Error("DATABASE_URL must point to a SQLite file.");
const path = resolve("prisma", url.slice(5));
mkdirSync(dirname(path), { recursive: true });
// Prisma on this Windows host requires an existing file before migrate deploy.
try {
  closeSync(openSync(path, "wx"));
} catch (error) {
  if (error.code !== "EEXIST") throw error;
}

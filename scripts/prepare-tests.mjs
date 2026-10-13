import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
const env = {
  ...process.env,
  DATABASE_URL: `file:${resolve(".tmp/test.sqlite").replaceAll("\\", "/")}`,
};
for (const args of [
  ["scripts/init-db.mjs"],
  ["node_modules/prisma/build/index.js", "generate"],
  ["node_modules/prisma/build/index.js", "migrate", "deploy"],
])
  execFileSync(process.execPath, args, { env, stdio: "inherit" });

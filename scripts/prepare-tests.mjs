import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { existsSync, readFileSync } from "node:fs";
const env = {
  ...process.env,
  DATABASE_URL: `file:${resolve(".tmp/test.sqlite").replaceAll("\\", "/")}`,
};
const generated = "node_modules/.prisma/client/schema.prisma";
if (
  !existsSync(generated) ||
  /provider\s*=\s*"postgresql"/.test(readFileSync(generated, "utf8"))
)
  execFileSync(
    process.execPath,
    ["node_modules/prisma/build/index.js", "generate"],
    { env, stdio: "inherit" },
  );
for (const args of [
  ["scripts/init-db.mjs"],
  ["node_modules/prisma/build/index.js", "migrate", "deploy"],
])
  execFileSync(process.execPath, args, { env, stdio: "inherit" });

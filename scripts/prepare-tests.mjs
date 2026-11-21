import { execFileSync } from "node:child_process";
import { testDatabaseUrl } from "./test-database.mjs";

const url = testDatabaseUrl();
execFileSync(
  process.execPath,
  ["node_modules/prisma/build/index.js", "migrate", "deploy"],
  {
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
    stdio: "inherit",
  },
);

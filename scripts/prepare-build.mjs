import { execFileSync } from "node:child_process";

const postgres = process.env.VERCEL === "1" || process.argv.includes("--postgres");
if (postgres)
  execFileSync(process.execPath, ["scripts/postgres-schema.mjs"], { stdio: "inherit" });

execFileSync(
  process.execPath,
  [
    "node_modules/prisma/build/index.js",
    "generate",
    "--schema",
    postgres ? "prisma/postgres/schema.prisma" : "prisma/schema.prisma",
  ],
  { stdio: "inherit" },
);

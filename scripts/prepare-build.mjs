import { execFileSync } from "node:child_process";

const serverless =
  process.env.NETLIFY === "true" ||
  process.env.VERCEL === "1" ||
  process.argv.includes("--postgres");
if (serverless)
  execFileSync(process.execPath, ["scripts/postgres-schema.mjs"], { stdio: "inherit" });

execFileSync(
  process.execPath,
  [
    "node_modules/prisma/build/index.js",
    "generate",
    "--schema",
    serverless ? "prisma/postgres/schema.prisma" : "prisma/schema.prisma",
  ],
  { stdio: "inherit" },
);

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const source = readFileSync("prisma/schema.prisma", "utf8");
if (!/provider\s*=\s*"sqlite"/.test(source))
  throw new Error("Expected the local SQLite schema.");
mkdirSync("prisma/postgres", { recursive: true });
writeFileSync(
  "prisma/postgres/schema.prisma",
  source
    .replace(/provider\s*=\s*"sqlite"/, 'provider = "postgresql"')
    .replace(
      /url\s*=\s*env\("DATABASE_URL"\)/,
      'url      = env("DATABASE_URL")\n  directUrl = env("DIRECT_URL")',
    )
    .replace(
      /provider\s*=\s*"prisma-client-js"/,
      'provider = "prisma-client-js"\n  binaryTargets = ["native", "rhel-openssl-3.0.x"]',
    ),
);

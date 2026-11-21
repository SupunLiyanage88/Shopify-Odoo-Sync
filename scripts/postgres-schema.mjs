import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const source = readFileSync("prisma/schema.prisma", "utf8");
if (!/provider\s*=\s*"postgresql"/.test(source))
  throw new Error("Expected the PostgreSQL schema.");
mkdirSync("prisma/postgres", { recursive: true });
writeFileSync(
  "prisma/postgres/schema.prisma",
  source
    .replace(
      /provider\s*=\s*"prisma-client-js"/,
      'provider = "prisma-client-js"\n  binaryTargets = ["native", "rhel-openssl-3.0.x"]',
    ),
);

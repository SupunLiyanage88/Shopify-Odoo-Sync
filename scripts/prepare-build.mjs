import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const cloudflare = process.argv.includes("--cloudflare") || process.env.WORKERS_CI === "1";
const serverless =
  process.env.NETLIFY === "true" ||
  process.env.VERCEL === "1" ||
  process.argv.includes("--postgres");
if (cloudflare) {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  const generator = /provider\s*=\s*"prisma-client-js"/;
  if (!generator.test(schema)) throw new Error("Expected the Prisma Client generator.");
  mkdirSync(".wrangler/prisma", { recursive: true });
  writeFileSync(
    ".wrangler/prisma/schema.prisma",
    schema.replace(
      generator,
      'provider = "prisma-client-js"\n  engineType = "client"\n  output = "../../node_modules/.prisma/cloudflare"',
    ),
  );
} else if (serverless)
  execFileSync(process.execPath, ["scripts/postgres-schema.mjs"], { stdio: "inherit" });

execFileSync(
  process.execPath,
  [
    "node_modules/prisma/build/index.js",
    "generate",
    "--schema",
    cloudflare
      ? ".wrangler/prisma/schema.prisma"
      : serverless ? "prisma/postgres/schema.prisma" : "prisma/schema.prisma",
  ],
  { stdio: "inherit" },
);

execFileSync(process.execPath, ["node_modules/@react-router/dev/bin.js", "build"], {
  stdio: "inherit",
  env: cloudflare
    ? {
      ...process.env,
      CLOUDFLARE_BUILD: "1",
      CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false",
    }
    : process.env,
});

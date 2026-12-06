import { PrismaClient } from "@prisma/client";

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient;
}

export function runtimeDatabaseUrl(value: string | undefined) {
  const url = value && URL.parse(value);
  if (
    url &&
    (url.protocol === "postgresql:" || url.protocol === "postgres:") &&
    url.hostname.endsWith(".pooler.supabase.com") &&
    (!url.port || url.port === "5432") &&
    !url.searchParams.has("connection_limit")
  ) {
    url.searchParams.set("connection_limit", "2");
    return url.href;
  }
  return value;
}

const prisma =
  global.prismaGlobal ??
  new PrismaClient({
    datasourceUrl: runtimeDatabaseUrl(process.env.DATABASE_URL),
  });
if (process.env.NODE_ENV !== "production") global.prismaGlobal = prisma;

export default prisma;

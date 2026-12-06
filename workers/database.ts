import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

const database = new AsyncLocalStorage<PrismaClient>();
export const databaseSchema = "timyinc_connector";

export function requestDatabase(): PrismaClient {
  const client = database.getStore();
  if (!client) throw new Error("Missing Worker database context.");
  return client;
}

export async function withDatabase<T>(
  connectionString: string,
  work: () => Promise<T>,
): Promise<T> {
  const adapter = new PrismaPg(
    { connectionString, max: 2 },
    { schema: databaseSchema },
  );
  const client = new PrismaClient({ adapter });
  try {
    return await database.run(client, work);
  } finally {
    await client.$disconnect();
  }
}

export default new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = requestDatabase();
    const value = Reflect.get(client, property);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

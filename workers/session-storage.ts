import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import { requestDatabase } from "./database";

type Database = ReturnType<typeof requestDatabase>;
type Sessions = PrismaSessionStorage<Database>;

const storage = new WeakMap<Database, Sessions>();

function requestSessionStorage() {
  const database = requestDatabase();
  let sessions = storage.get(database);
  if (!sessions) {
    sessions = new PrismaSessionStorage(database);
    storage.set(database, sessions);
  }
  return sessions;
}

const sessionStorage: Pick<
  Sessions,
  "storeSession" | "loadSession" | "deleteSession" | "deleteSessions" | "findSessionsByShop"
> = {
  storeSession: (session) => requestSessionStorage().storeSession(session),
  loadSession: (id) => requestSessionStorage().loadSession(id),
  deleteSession: (id) => requestSessionStorage().deleteSession(id),
  deleteSessions: (ids) => requestSessionStorage().deleteSessions(ids),
  findSessionsByShop: (shop) => requestSessionStorage().findSessionsByShop(shop),
};

export default sessionStorage;

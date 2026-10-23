import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { assertShop } from "../sync/jobs.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  assertShop(session.shop);
  const worker = await db.workerLease.findFirst({
    where: { id: { startsWith: "worker:" }, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return Response.json(
    { state: worker ? "running" : "stopped" },
    { headers: { "Cache-Control": "no-store" } },
  );
}

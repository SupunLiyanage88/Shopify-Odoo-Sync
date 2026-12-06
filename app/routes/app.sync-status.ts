import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { assertShop } from "../sync/jobs.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  assertShop(session.shop);
  const now = new Date();
  const [run, worker] = await Promise.all([
    db.workerLease.findFirst({
      where: { id: "sync", expiresAt: { gt: now } },
      select: { deadlineAt: true },
    }),
    db.workerLease.findFirst({
      where: { id: { startsWith: "worker:" }, expiresAt: { gt: now } },
      select: { id: true },
    }),
  ]);
  return Response.json(
    {
      state: run || worker ? "running" : "stopped",
      ...(run && { activeCycle: true }),
      ...(run?.deadlineAt && {
        deadlineAt: run.deadlineAt.toISOString(),
        remainingMs: Math.max(0, run.deadlineAt.getTime() - now.getTime()),
      }),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

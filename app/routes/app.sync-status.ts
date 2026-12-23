import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { assertShop } from "../sync/jobs.server";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  assertShop(session.shop);
  const now = new Date();
  const lease = await db.workerLease.findFirst({
    where: {
      expiresAt: { gt: now },
      OR: [{ id: "sync" }, { id: { startsWith: "worker:" } }],
    },
    // "sync" sorts before "worker:*" and carries the active cycle deadline.
    orderBy: { id: "asc" },
    select: { id: true, deadlineAt: true },
  });
  const run = lease?.id === "sync" ? lease : null;
  return Response.json(
    {
      state: lease ? "running" : "stopped",
      ...(run && { activeCycle: true }),
      ...(run?.deadlineAt && {
        deadlineAt: run.deadlineAt.toISOString(),
        remainingMs: Math.max(0, run.deadlineAt.getTime() - now.getTime()),
      }),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

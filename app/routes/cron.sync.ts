import { timingSafeEqual } from "node:crypto";
import type { LoaderFunctionArgs } from "react-router";
import { runSyncCycle } from "../sync/worker.server";
import { withExecutionDeadline } from "../sync/execution.server";
import { publicError } from "../sync/jobs.server";
export const config = { maxDuration: 800 };
const headers = {
  "Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
};
export async function loader({
  request,
}: LoaderFunctionArgs): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32)
    return Response.json(
      { error: "Configure a strong CRON_SECRET." },
      { status: 503, headers },
    );
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  if (process.env.VERCEL_ENV !== "production")
    return Response.json(
      {
        error:
          "Inventory processing is restricted to the production deployment.",
      },
      { status: 403, headers },
    );
  try {
    await withExecutionDeadline(Date.now() + 600000, () =>
      runSyncCycle(new Date()),
    );
    return Response.json({ ok: true }, { headers });
  } catch (error) {
    return Response.json(
      { error: publicError(error) },
      { status: 503, headers },
    );
  }
}

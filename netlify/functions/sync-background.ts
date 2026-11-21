import { timingSafeEqual } from "node:crypto";
import { withExecutionDeadline } from "../../app/sync/execution.server";
import { publicError } from "../../app/sync/jobs.server";
import { runSyncCycle } from "../../app/sync/worker.server";

export default async function syncBackground(
  request: Request,
  { deploy }: { deploy: { context: string; published: boolean } },
): Promise<void> {
  if (
    deploy.context !== "production" ||
    !deploy.published ||
    request.method !== "POST"
  )
    return;

  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 32) return;
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    return;

  try {
    await withExecutionDeadline(Date.now() + 600_000, () =>
      runSyncCycle(new Date()),
    );
  } catch (error) {
    throw new Error(publicError(error));
  }
}

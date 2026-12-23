import { Prisma } from "@prisma/client";
import db from "../db.server";
import { ExecutionDeadlineError } from "./execution.server";
import {
  missingReferenceSuffix,
  missingSkuMessage,
  missingSkuPrefix,
  pendingLine,
  nextCheck,
  paidLines,
  progressUpdates,
} from "./jobs.server";
import { readCurrentSkus, verifyCorrections } from "./shopify.server";

// Include existing blocked orders without re-opening other validation failures.
export async function recoverSkuOrders(shop: string, now: Date) {
  const eligible = {
    shop,
    status: "blocked",
    deliveryId: null,
    intent: null,
    resolved: { equals: Prisma.DbNull },
    nextAttempt: { lte: now },
    OR: [
      { autoCheck: true },
      { error: { startsWith: missingSkuPrefix } },
      { error: { endsWith: missingReferenceSuffix } },
    ],
  };
  const jobs = await db.syncJob.findMany({
    where: eligible,
    orderBy: [{ nextAttempt: "asc" }, { id: "asc" }],
    take: 20,
    select: {
      id: true,
      orderId: true,
      updatedAt: true,
      lines: true,
      progress: true,
      checks: true,
      revision: true,
    },
  });
  if (!jobs.length) return;
  const ids = new Set<string>();
  for (const job of jobs)
    for (const line of paidLines(job))
      if (
        pendingLine(line) &&
        /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(line.variantId)
      )
        ids.add(line.variantId);

  let skus, invalid;
  try {
    skus = await readCurrentSkus(shop, [...ids], true);
    const corrections = new Map<string, string>();
    for (const job of jobs)
      for (const line of paidLines(job)) {
        const sku = skus.get(line.variantId);
        if (pendingLine(line) && !line.sku?.trim() && sku?.trim())
          corrections.set(line.variantId, sku);
      }
    invalid = await verifyCorrections(shop, corrections);
  } catch (error) {
    if (error instanceof ExecutionDeadlineError) throw error;
    // A failed lookup must not stop normal jobs or inventory publication.
    return;
  }
  for (const job of jobs) {
    const lines = paidLines(job);
    const refreshed = lines.map((line) => {
      if (!pendingLine(line)) return line;
      const sku = skus.get(line.variantId);
      const name = line.name || line.variantId || "Unidentified order item";
      const issue = !skus.has(line.variantId)
        ? name + ": Shopify variant unavailable. Review the order manually."
        : invalid.has(line.variantId)
          ? name + ": Shopify SKU is not unique or could not be verified."
          : line.sku?.trim() && line.sku !== sku
            ? name +
              ": SKU changed since payment. Verify the product before retrying."
            : undefined;
      if (issue) return { ...line, review: true, issue };
      return {
        ...line,
        review: undefined,
        sku: sku ?? null,
        issue: sku?.trim() ? line.issue : missingSkuMessage(name),
      };
    });
    const waiting = refreshed.filter(
      (line) => pendingLine(line) && !line.review,
    );
    const ready = waiting.some((line) => line.sku?.trim());
    const where = {
      ...eligible,
      id: job.id,
      updatedAt: job.updatedAt,
      revision: job.revision,
    };
    // The version predicate also protects against a concurrent refund or retry.
    await db.syncJob
      .update({
        where,
        data: {
          progress: { upsert: progressUpdates(job.id, refreshed, lines) },
          revision: { increment: 1 },
          checks: { increment: 1 },
          status: ready ? "queued" : waiting.length ? "blocked" : "review",
          autoCheck: waiting.length > 0,
          nextAttempt: ready ? now : nextCheck(now, job.checks),
          attempts: 0,
          error: ready
            ? null
            : ((waiting[0] ?? refreshed.find(pendingLine))?.issue ??
              "Review remaining items."),
        },
      })
      .catch((error) => {
        if (!(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2025"
        ))
          throw error;
      });
  }
}

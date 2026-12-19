import { Prisma } from "@prisma/client";
import db from "../db.server";
import { ExecutionDeadlineError } from "./execution.server";
import {
  missingReferenceSuffix,
  missingSkuMessage,
  missingSkuPrefix,
  skuCheckInterval,
  type PaidOrder,
} from "./jobs.server";
import { readCurrentSkus } from "./shopify.server";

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
      { error: { startsWith: missingSkuPrefix } },
      { error: { endsWith: missingReferenceSuffix } },
    ],
  };
  const jobs = await db.syncJob.findMany({
    where: eligible,
    orderBy: [{ nextAttempt: "asc" }, { id: "asc" }],
    take: 20,
    select: { id: true, orderId: true, updatedAt: true, lines: true },
  });
  if (!jobs.length) return;
  const ids = new Set<string>();
  for (const job of jobs)
    for (const line of job.lines as PaidOrder["lines"])
      if (
        line.inventoryTracked &&
        /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(line.variantId)
      )
        ids.add(line.variantId);

  let skus;
  try {
    skus = await readCurrentSkus(shop, [...ids], true);
  } catch (error) {
    if (error instanceof ExecutionDeadlineError) throw error;
    // A failed lookup must not stop normal jobs or inventory publication.
    return;
  }
  for (const job of jobs) {
    const lines = job.lines as PaidOrder["lines"];
    const tracked = lines.filter((line) => line.inventoryTracked);
    const missing = tracked.find((line) => !skus.has(line.variantId));
    const blank = tracked.find((line) => !skus.get(line.variantId)?.trim());
    const changed = tracked.find(
      (line) => line.sku?.trim() && line.sku !== skus.get(line.variantId),
    );
    const problem = missing ?? changed ?? blank;
    const name =
      problem?.name || problem?.variantId || "Unidentified order item";
    const where = { ...eligible, id: job.id, updatedAt: job.updatedAt };
    if (problem) {
      const manual = missing || changed;
      await db.syncJob.updateMany({
        where,
        data: {
          status: manual ? "review" : "blocked",
          error: missing
            ? `${name}: Shopify variant unavailable. Review the order manually.`
            : changed
              ? `${name}: SKU changed since payment. Verify the product before retrying.`
              : missingSkuMessage(name),
          nextAttempt: new Date(now.getTime() + skuCheckInterval),
        },
      });
      continue;
    }
    if (
      !tracked.length ||
      (await db.productReview.count({
        where: { shop, orderId: job.orderId, clearedAt: null },
      }))
    )
      continue;
    // Reuse the original job and delivery safeguards. A concurrent manual
    // retry or refund invalidates the status/version check.
    await db.syncJob.updateMany({
      where,
      data: {
        lines: lines.map((line) =>
          line.inventoryTracked
            ? { ...line, sku: skus.get(line.variantId)! }
            : line,
        ),
        status: "queued",
        nextAttempt: now,
        attempts: 0,
        error: null,
      },
    });
  }
}

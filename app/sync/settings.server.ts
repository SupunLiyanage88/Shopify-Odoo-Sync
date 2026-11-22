import db from "../db.server";
import {
  assertShop,
  parseMapping,
  SyncError,
  type PaidOrder,
} from "./jobs.server";
import { checkOdooConnection } from "./odoo.server";
import {
  inventoryPreview,
  loadLocations,
  readCurrentSkus,
} from "./shopify.server";

export async function applySettingsAction(
  shop: string,
  form: FormData,
): Promise<{
  message: string;
  preview?: Awaited<ReturnType<typeof inventoryPreview>>;
  warehouses?: Awaited<ReturnType<typeof checkOdooConnection>>;
  locations?: Awaited<ReturnType<typeof loadLocations>>;
}> {
  assertShop(shop);
  const settings = await db.syncSettings.upsert({
    where: { shop },
    create: { shop },
    update: {},
  });
  const intent = String(form.get("intent") || "");
  if (intent === "check") {
    const [warehouses, locations] = await Promise.all([
      checkOdooConnection(),
      loadLocations(shop),
    ]);
    await db.syncSettings.update({
      where: { shop },
      data: { checkedAt: new Date(), error: null },
    });
    return {
      message: "Connections verified. Select a warehouse and Shopify location.",
      warehouses,
      locations,
    };
  }
  if (intent === "saveMapping") {
    if (settings.enabled)
      throw new SyncError("Disable sync before changing locations.");
    if (
      await db.syncJob.count({
        where: { shop, status: { notIn: ["synced", "manual"] } },
      })
    )
      throw new SyncError("Resolve unfinished jobs before changing locations.");
    const warehouse = (await checkOdooConnection()).find(
      (w) => w.warehouseId === Number(form.get("warehouseId")),
    );
    const location = (await loadLocations(shop)).find(
      (l) => l.id === form.get("locationId"),
    );
    if (!warehouse || !location)
      throw new SyncError(
        "Selected warehouse or Shopify location is not accessible.",
      );
    const mapping = {
      warehouseId: warehouse.warehouseId,
      companyId: warehouse.companyId,
      operationId: warehouse.operationId,
      sourceId: warehouse.sourceId,
      destinationId: warehouse.destinationId,
    };
    await db.syncSettings.update({
      where: { shop },
      data: {
        mapping: { ...mapping, locationId: location.id },
        checkedAt: new Date(),
        previewAt: null,
        publishing: false,
      },
    });
    return {
      message:
        "Warehouse/location mapping saved. Review the stock preview next.",
    };
  }
  if (intent === "preview") {
    const rows = await inventoryPreview(shop);
    if (!rows.some((row) => row.error === null))
      throw new SyncError(
        "No compatible matched products found. Correct the SKU matches and preview again.",
      );
    await db.syncSettings.update({
      where: { shop },
      data: { previewAt: new Date() },
    });
    return {
      message:
        "Stock preview checked. Products with errors remain blocked; review matches and initial balances before enabling.",
      preview: rows,
    };
  }
  if (intent === "enable") {
    parseMapping(settings.mapping);
    if (!settings.checkedAt || !settings.previewAt)
      throw new SyncError(
        "Verify connections and review the stock preview before enabling.",
      );
    if (form.get("acknowledge") !== "yes")
      throw new SyncError(
        "Acknowledge initial balances and payment-before-shipment behavior.",
      );
    const publishing = form.get("publish") === "yes";
    if (publishing && process.env.LIVE_TEST_CONFIRMED !== "true")
      throw new SyncError(
        "Complete the approved live test and set LIVE_TEST_CONFIRMED before publishing.",
      );
    await db.syncSettings.update({
      where: { shop },
      data: {
        enabled: true,
        publishing,
        activatedAt: settings.activatedAt || new Date(),
        installed: true,
        error: null,
      },
    });
    return {
      message: publishing
        ? "Paid-order sync and inventory publishing enabled."
        : "Paid-order sync enabled. Inventory publishing remains off.",
    };
  }
  if (intent === "disable") {
    await db.syncSettings.update({
      where: { shop },
      data: { enabled: false, publishing: false },
    });
    return { message: "Both sync directions disabled." };
  }
  if (intent === "retryJob") {
    const job = await db.syncJob.findFirst({
      where: { id: String(form.get("id")), shop },
    });
    if (!job || !["blocked", "review", "retry"].includes(job.status))
      throw new SyncError("Job is unavailable for retry.");
    if (
      await db.productReview.count({
        where: { shop, orderId: job.orderId, clearedAt: null },
      })
    )
      throw new SyncError("Review manual order corrections before retrying.");
    let lines = job.lines as PaidOrder["lines"];
    if (!job.deliveryId && !job.intent && !job.resolved) {
      const skus = await readCurrentSkus(
        shop,
        lines.filter((l) => l.inventoryTracked).map((l) => l.variantId),
      );
      lines = lines.map((l) =>
        l.inventoryTracked ? { ...l, sku: skus.get(l.variantId) || null } : l,
      );
    }
    await db.syncJob.update({
      where: { id: job.id },
      data: {
        lines,
        status: "queued",
        attempts: 0,
        nextAttempt: new Date(),
        error: null,
      },
    });
    return {
      message:
        "Queued for reconciliation using the original delivery and location.",
    };
  }
  if (intent === "confirmManualCorrection") {
    if (form.get("acknowledge") !== "yes")
      throw new SyncError("Confirm that you checked and corrected Odoo stock.");
    const hold = await db.productReview.findFirst({
      where: { id: String(form.get("id")), shop, clearedAt: null },
    });
    if (!hold)
      throw new SyncError(
        "This review is no longer pending. Refresh the list.",
      );
    await db.$transaction(async (tx) => {
      await tx.productReview.update({
        where: { id: hold.id },
        data: { clearedAt: new Date() },
      });
      if (
        !(await tx.productReview.count({
          where: { shop, orderId: hold.orderId, clearedAt: null },
        }))
      )
        await tx.syncJob.updateMany({
          where: { shop, orderId: hold.orderId, status: "review" },
          data: {
            status: "manual",
            error: "Manually reconciled in Odoo by the operator.",
          },
        });
    });
    return {
      message:
        "This correction is reviewed. New refund/cancellation holds still require review.",
    };
  }
  throw new SyncError("Unknown setup action.");
}

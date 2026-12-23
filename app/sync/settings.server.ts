import db from "../db.server";
import { saveCatalog } from "./catalog.server";
import { Prisma } from "@prisma/client";
import {
  assertShop,
  parseMapping,
  pendingLine,
  SyncError,
  paidLines,
  progressUpdates,
} from "./jobs.server";
import { checkOdooConnection } from "./odoo.server";
import { priceCatalogRows, pricePreview, readPriceShop } from "./prices.server";
import {
  inventoryPreview,
  loadLocations,
  readCurrentSkus,
  verifyCorrections,
} from "./shopify.server";

export async function applySettingsAction(
  shop: string,
  form: FormData,
): Promise<{
  message: string;
  preview?: Awaited<ReturnType<typeof inventoryPreview>>;
  pricePreview?: Awaited<ReturnType<typeof pricePreview>>;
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
    const checkedMapping = settings.mapping
      ? parseMapping(settings.mapping)
      : null;
    await db.syncSettings.updateMany({
      where: { shop, mapping: { equals: settings.mapping ?? Prisma.DbNull } },
      data: {
        checkedAt: new Date(),
        error: null,
        ...(checkedMapping && {
          warehouseName:
            warehouses.find(
              (item) => item.warehouseId === checkedMapping.warehouseId,
            )?.name ?? null,
          locationName:
            locations.find((item) => item.id === checkedMapping.locationId)
              ?.name ?? null,
        }),
      },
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
    // Existing paid orders retain the mapping captured when they were queued.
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
    await db.$transaction(async (tx) => {
      const saved = await tx.syncSettings.updateMany({
        where: { shop, enabled: false },
        data: {
          mapping: { ...mapping, locationId: location.id },
          warehouseName: warehouse.name,
          locationName: location.name,
          checkedAt: new Date(),
          previewAt: null,
          inventoryMatchCount: null,
          inventoryMatchAt: null,
          inventoryCatalogAt: null,
          publishing: false,
          pricePublishing: false,
          pricePreviewAt: null,
          priceMatchCount: null,
          priceMatchAt: null,
          priceCatalogAt: null,
          priceUpdatedAt: null,
          priceError: null,
        },
      });
      if (!saved.count)
        throw new SyncError("Disable sync before changing locations.");
      await tx.syncVariant.deleteMany({ where: { shop } });
    });
    return {
      message:
        "Warehouse/location mapping saved. Review the stock preview next.",
    };
  }
  if (intent === "preview") {
    if (!settings.mapping)
      throw new SyncError("Save your locations before previewing stock.");
    const observedAt = new Date();
    const rows = await inventoryPreview(shop);
    const inventoryMatchCount = rows.filter(
      (row) => row.error === null && row.odoo !== null,
    ).length;
    const saved = await saveCatalog(
      shop,
      "inventory",
      observedAt,
      { mapping: { equals: settings.mapping }, checkedAt: settings.checkedAt },
      {
        inventoryMatchCount,
        previewAt: inventoryMatchCount > 0 ? new Date() : null,
      },
      rows.map((row) => ({
        variantId: row.variantId,
        sku: row.issue === "missing_sku" ? null : row.sku,
        name: row.name,
        odooName: row.odooName,
        current: String(row.shopify),
        source: row.odoo === null ? null : String(row.odoo),
        issue: row.issue,
        error: row.error,
        status: row.error ? "skipped" : "preview",
      })),
    );
    if (!saved)
      throw new SyncError("Sync settings changed. Preview stock again.");
    if (!inventoryMatchCount)
      throw new SyncError(
        "No compatible matched products found. Correct the SKU matches and preview again.",
      );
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
      data: {
        enabled: false,
        publishing: false,
        pricePublishing: false,
        pricePreviewAt: null,
        priceError: null,
      },
    });
    return {
      message:
        "Paid-order processing, inventory publishing, and price sync disabled.",
    };
  }
  if (intent === "disablePrices") {
    await db.syncSettings.update({
      where: { shop },
      data: { pricePublishing: false, pricePreviewAt: null, priceError: null },
    });
    return { message: "Price sync disabled." };
  }
  if (intent === "previewPrices" || intent === "enablePrices") {
    if (!settings.installed || !settings.enabled || !settings.checkedAt)
      throw new SyncError(
        "Enable sync and verify connections before setting up price sync.",
      );
    const mapping = parseMapping(settings.mapping);
    const reviewedSettings = {
      shop,
      installed: true,
      enabled: true,
      checkedAt: settings.checkedAt,
      pricePreviewAt: settings.pricePreviewAt,
    };
    if (intent === "previewPrices") {
      const observedAt = new Date();
      const currency = await readPriceShop(shop);
      const rows = await pricePreview(shop, mapping, currency);
      const priceMatchCount = rows.filter((row) => row.error === null).length;
      const eligible = priceMatchCount > 0;
      const saved = await saveCatalog(
        shop,
        "price",
        observedAt,
        reviewedSettings,
        {
          pricePreviewAt: eligible ? new Date() : null,
          priceMatchCount,
        },
        priceCatalogRows(rows, true),
      );
      if (!saved)
        throw new SyncError(
          "Sync settings changed. Run the price preview again.",
        );
      return {
        message: eligible
          ? "Review the proposed Shopify prices before enabling price sync."
          : "No eligible Shopify variants found. Review the matching results.",
        pricePreview: rows,
      };
    }
    if (!settings.pricePreviewAt)
      throw new SyncError(
        "Review a price preview with at least one eligible SKU before enabling.",
      );
    if (form.get("acknowledge") !== "yes")
      throw new SyncError(
        "Acknowledge how Odoo Sales Prices will be applied to Shopify.",
      );
    await readPriceShop(shop, true);
    const enabled = await db.syncSettings.updateMany({
      where: reviewedSettings,
      data: { pricePublishing: true, priceError: null },
    });
    if (!enabled.count)
      throw new SyncError(
        "Sync settings changed. Run the price preview again.",
      );
    return { message: "Automatic Odoo → Shopify price sync enabled." };
  }
  if (intent === "retryJob") {
    const job = await db.syncJob.findFirst({
      where: { id: String(form.get("id")), shop },
      include: { progress: true },
    });
    if (!job || !["blocked", "review", "retry"].includes(job.status))
      throw new SyncError("Job is unavailable for retry.");
    if (
      await db.productReview.count({
        where: { shop, orderId: job.orderId, clearedAt: null },
      })
    )
      throw new SyncError("Review manual order corrections before retrying.");
    const original = paidLines(job);
    let lines = original;
    if (!job.deliveryId && !job.intent && !job.resolved) {
      const skus = await readCurrentSkus(
        shop,
        lines.filter(pendingLine).map((l) => l.variantId),
      );
      const corrections = new Map<string, string>();
      for (const line of lines.filter(pendingLine)) {
        const sku = skus.get(line.variantId);
        if (
          line.sku?.trim() &&
          line.sku !== sku &&
          form.get("approveSkuChange") !== "yes"
        )
          throw new SyncError(
            "SKU changed since payment. Check the variant and confirm the new reference before retrying.",
          );
        if (sku?.trim() && sku !== line.sku)
          corrections.set(line.variantId, sku);
      }
      if ((await verifyCorrections(shop, corrections)).size)
        throw new SyncError(
          "A corrected Shopify SKU is not unique or could not be verified.",
        );
      lines = lines.map((l) =>
        pendingLine(l)
          ? {
              ...l,
              review: undefined,
              issue: undefined,
              sku: skus.get(l.variantId) || null,
            }
          : l,
      );
    }
    try {
      await db.syncJob.update({
        where: {
          id: job.id,
          shop,
          status: job.status,
          revision: job.revision,
          updatedAt: job.updatedAt,
        },
        data: {
          revision: { increment: 1 },
          checks: 0,
          progress: { upsert: progressUpdates(job.id, lines, original) },
          status: "queued",
          attempts: 0,
          nextAttempt: new Date(),
          error: null,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      )
        throw new SyncError(
          "The order changed during retry. Refresh Paid orders.",
        );
      throw error;
    }
    return {
      message:
        "Queued pending items for reconciliation at the original location.",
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
      const job = await tx.syncJob.findUnique({
        where: { shop_orderId: { shop, orderId: hold.orderId } },
        include: { progress: true },
      });
      await tx.productReview.update({
        where: { id: hold.id, clearedAt: null },
        data: { clearedAt: new Date() },
      });
      if (!job && form.get("wholeOrder") !== "yes")
        throw new SyncError(
          "The paid order is unavailable. Reconcile the entire order before confirming.",
        );
      if (!job || job.status !== "review") return;
      const lines = paidLines(job);
      const affected = (line: (typeof lines)[number]) =>
        hold.variantId
          ? line.variantId === hold.variantId
          : !!hold.sku && line.sku === hold.sku;
      const uncertain =
        job.intent ||
        job.deliveryId ||
        job.resolved ||
        lines.filter(affected).length !== 1 ||
        hold.eventKey.startsWith("changed:") ||
        hold.reason.startsWith("Correct refunded order stock");
      if (uncertain && form.get("wholeOrder") !== "yes")
        throw new SyncError(
          "Check every pending item and any in-flight Odoo delivery before confirming the entire order.",
        );
      const whole = uncertain || hold.eventKey.startsWith("cancel:");
      const revised = lines.map((line) =>
        pendingLine(line) && (whole || affected(line))
          ? { ...line, manual: true, issue: undefined, review: undefined }
          : line,
      );
      const held = await tx.productReview.count({
        where: { shop, orderId: hold.orderId, clearedAt: null },
      });
      const pending = revised.some(pendingLine);
      await tx.syncJob.update({
        where: { id: job.id, revision: job.revision, status: "review" },
        data: {
          revision: { increment: 1 },
          progress: { upsert: progressUpdates(job.id, revised, lines) },
          ...(held
            ? {}
            : pending
              ? {
                  status: "blocked",
                  autoCheck: false,
                  error:
                    "Correction recorded. Review the remaining items and retry.",
                }
              : {
                  status: "manual",
                  error: "Manually reconciled in Odoo by the operator.",
                }),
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

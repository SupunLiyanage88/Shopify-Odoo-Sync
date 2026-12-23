import { lookup } from "node:dns/promises";
import { Prisma, type SyncSettings } from "@prisma/client";
import db from "../db.server";
import { syncFetch } from "./transport.server";
import {
  assertExecutionTime,
  ExecutionDeadlineError,
} from "./execution.server";
import {
  assertWritable,
  missingReferenceSuffix,
  missingSkuMessage,
  missingSkuPrefix,
  nextCheck,
  paidLines,
  progressUpdates,
  parseMapping,
  pendingLine,
  publicError,
  SyncError,
  type Mapping,
  type PaidOrder,
  type PaidOrderInventory,
} from "./jobs.server";

type Relation = [number, string] | false;
export type Warehouse = Mapping & { name: string };
export type Product = {
  id: number;
  name: string;
  default_code: string;
  active: boolean;
  company_id: Relation;
  is_storable: boolean;
  tracking: string | false;
  uom_id: Relation;
  is_kits?: boolean;
  free_qty: number;
};
type Resolved = {
  productId: number;
  uomId: number;
  quantity: number;
  sku: string;
};
type Picking = {
  id: number;
  name: string;
  origin: string;
  state: string;
  company_id: Relation;
  location_id: Relation;
  location_dest_id: Relation;
  picking_type_id: Relation;
  move_ids: number[];
};
type Move = {
  id: number;
  product_id: Relation;
  product_uom: Relation;
  product_uom_qty: number;
  quantity: number;
  state: string;
  picked: boolean;
  company_id: Relation;
  location_id: Relation;
  location_dest_id: Relation;
  move_line_ids: number[];
};
type MoveLine = {
  id: number;
  move_id: Relation;
  product_id: Relation;
  product_uom_id: Relation;
  quantity: number;
  company_id: Relation;
  location_id: Relation;
  location_dest_id: Relation;
};
const relationId = (r: Relation) => (r ? r[0] : 0);

export async function odooCall<T = unknown>(
  model: string,
  method: string,
  args: Record<string, unknown>,
): Promise<T> {
  assertExecutionTime();
  let base: URL;
  try {
    base = new URL(process.env.ODOO_URL || "");
  } catch {
    throw new SyncError("Configure a valid Odoo HTTPS URL.");
  }
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.port ||
    base.search ||
    base.hash ||
    !/^[a-z0-9-]+\.odoo\.com$/.test(base.hostname) ||
    !["", "/"].includes(base.pathname)
  )
    throw new SyncError(
      "Odoo URL must be the HTTPS database base address on odoo.com.",
    );
  const addresses = await lookup(base.hostname, { all: true }).catch(() => {
    throw new SyncError("Odoo DNS lookup failed.", true);
  });
  if (
    !addresses.length ||
    addresses.some(({ address }) =>
      /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::|fc|fd|fe80)/i.test(
        address,
      ),
    )
  )
    throw new SyncError("Odoo URL resolves to a private or invalid address.");
  const apiKey = process.env.ODOO_API_KEY;
  if (!apiKey)
    throw new SyncError("Set the Odoo API key in the server environment.");
  let response: Response;
  try {
    response = await syncFetch(new URL(`/json/2/${model}/${method}`, base), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
      headers: {
        "Content-Type": "application/json",
        Authorization: `bearer ${apiKey}`,
        ...(process.env.ODOO_DATABASE
          ? { "X-Odoo-Database": process.env.ODOO_DATABASE }
          : {}),
      },
      body: JSON.stringify(args),
    });
  } catch (error) {
    if (error instanceof ExecutionDeadlineError) throw error;
    const message =
      error instanceof Error ? error.message : "Unknown fetch error";
    console.error("[Odoo] Request could not be sent", {
      model,
      method,
      error: message.replaceAll(apiKey, "[redacted]").slice(0, 250),
    });
    throw new SyncError(
      "Odoo connection failed; the result of a stock write may be uncertain.",
      true,
    );
  }
  if (!response.ok)
    throw new SyncError(
      `Odoo request failed (HTTP ${response.status}). Check API permissions and the inventory workflow.`,
      response.status === 429 || response.status >= 500,
      false,
      response.status >= 400 &&
        response.status < 500 &&
        response.status !== 408,
    );
  try {
    return (await response.json()) as T;
  } catch {
    throw new SyncError("Odoo returned an unreadable response.", true);
  }
}

export async function checkOdooConnection(): Promise<Warehouse[]> {
  type RawWarehouse = {
    id: number;
    name: string;
    company_id: Relation;
    lot_stock_id: Relation;
    out_type_id: Relation;
    delivery_steps: string;
  };
  type Operation = {
    id: number;
    code: string;
    company_id: Relation;
    warehouse_id: Relation;
    default_location_src_id: Relation;
    default_location_dest_id: Relation;
  };
  const warehouses = await odooCall<RawWarehouse[]>(
    "stock.warehouse",
    "search_read",
    {
      domain: [],
      fields: [
        "name",
        "company_id",
        "lot_stock_id",
        "out_type_id",
        "delivery_steps",
      ],
    },
  );
  const candidates = warehouses
    .filter((warehouse) => warehouse.delivery_steps === "ship_only")
    .map((warehouse) => ({
      name: warehouse.name,
      warehouseId: warehouse.id,
      companyId: relationId(warehouse.company_id),
      sourceId: relationId(warehouse.lot_stock_id),
      operationId: relationId(warehouse.out_type_id),
      locationId: "",
    }))
    .filter(
      ({ companyId, sourceId, operationId }) =>
        companyId && sourceId && operationId,
    );
  const context = {
    allowed_company_ids: [
      ...new Set(candidates.map(({ companyId }) => companyId)),
    ],
  };
  const operations = candidates.length
    ? await odooCall<Operation[]>("stock.picking.type", "read", {
        ids: [...new Set(candidates.map(({ operationId }) => operationId))],
        fields: [
          "code",
          "company_id",
          "warehouse_id",
          "default_location_src_id",
          "default_location_dest_id",
        ],
        context,
      })
    : [];
  const operationById = new Map(
    operations.map((operation) => [operation.id, operation]),
  );
  const compatible: Warehouse[] = [];
  for (const warehouse of candidates) {
    const { warehouseId, companyId, sourceId, operationId } = warehouse;
    const op = operationById.get(operationId);
    if (
      !op ||
      op.code !== "outgoing" ||
      relationId(op.company_id) !== companyId ||
      relationId(op.warehouse_id) !== warehouseId ||
      relationId(op.default_location_src_id) !== sourceId
    )
      continue;
    const destinationId = relationId(op.default_location_dest_id);
    if (destinationId) compatible.push({ ...warehouse, destinationId });
  }
  const locations = compatible.length
    ? await odooCall<{ id: number; usage: string; company_id: Relation }[]>(
        "stock.location",
        "read",
        {
          ids: [
            ...new Set(
              compatible.flatMap(({ sourceId, destinationId }) => [
                sourceId,
                destinationId,
              ]),
            ),
          ],
          fields: ["usage", "company_id"],
          context,
        },
      )
    : [];
  const locationById = new Map(
    locations.map((location) => [location.id, location]),
  );
  const result = compatible.filter(({ sourceId, destinationId, companyId }) => {
    const source = locationById.get(sourceId);
    const destination = locationById.get(destinationId);
    return (
      source?.usage === "internal" &&
      relationId(source.company_id) === companyId &&
      destination?.usage === "customer" &&
      (!destination.company_id ||
        relationId(destination.company_id) === companyId)
    );
  });
  if (!result.length)
    throw new SyncError(
      "No compatible one-step Odoo delivery warehouse is accessible.",
    );
  return result;
}

export async function readSalesPriceCurrency(mapping: Mapping) {
  const context = { allowed_company_ids: [mapping.companyId] };
  const [company] = await odooCall<{ id: number; currency_id: Relation }[]>(
    "res.company",
    "read",
    { ids: [mapping.companyId], fields: ["currency_id"], context },
  );
  if (company?.id !== mapping.companyId || !company.currency_id)
    throw new SyncError("Could not verify the Odoo company currency.");
  const id = relationId(company.currency_id);
  const [currency] = await odooCall<{ id: number; name: string }[]>(
    "res.currency",
    "read",
    { ids: [id], fields: ["name"], context },
  );
  if (currency?.id !== id || !/^[A-Z]{3}$/.test(currency.name))
    throw new SyncError("Could not verify the Odoo Sales Price currency.");
  return currency;
}

export async function readSalesPrices(skus: string[], mapping: Mapping) {
  return odooCall<
    {
      default_code: string;
      active: boolean;
      company_id: Relation;
      currency_id: Relation;
      lst_price: number;
    }[]
  >("product.product", "search_read", {
    domain: [
      ["default_code", "in", skus],
      ["active", "=", true],
      "|",
      ["company_id", "=", mapping.companyId],
      ["company_id", "=", false],
    ],
    fields: [
      "default_code",
      "active",
      "company_id",
      "currency_id",
      "lst_price",
    ],
    context: { allowed_company_ids: [mapping.companyId] },
  });
}

export async function resolveProducts(
  skus: string[],
  mapping: Mapping,
  onInvalidSku?: (
    sku: string,
    error: SyncError,
    issue: "no_match" | "duplicate_sku" | "ineligible",
  ) => void,
): Promise<Map<string, Product>> {
  if (skus.some((s) => !s.trim()))
    throw new SyncError(
      `${missingSkuPrefix} Update Shopify to match an Odoo Internal Reference.`,
    );
  const metadata = await odooCall<
    Record<
      string,
      { type: string; required?: boolean; selection?: [string, string][] }
    >
  >("product.product", "fields_get", {
    allfields: ["is_kits", "tracking"],
    attributes: ["type", "required", "selection"],
  });
  // Odoo Online may use an empty optional selection for quantity-only tracking.
  const emptyQuantityTracking =
    metadata.tracking?.type === "selection" &&
    metadata.tracking.required === false &&
    metadata.tracking.selection?.length === 2 &&
    metadata.tracking.selection.every(
      ([value]) => value === "lot" || value === "serial",
    ) &&
    new Set(metadata.tracking.selection.map(([value]) => value)).size === 2;
  const fields = [
    "name",
    "default_code",
    "active",
    "company_id",
    "is_storable",
    "tracking",
    "uom_id",
    "free_qty",
    ...(metadata.is_kits ? ["is_kits"] : []),
  ];
  const products = await odooCall<Product[]>("product.product", "search_read", {
    domain: [
      ["default_code", "in", skus],
      ["active", "=", true],
      "|",
      ["company_id", "=", mapping.companyId],
      ["company_id", "=", false],
    ],
    fields,
    context: {
      allowed_company_ids: [mapping.companyId],
      warehouse_id: mapping.warehouseId,
      location: mapping.sourceId,
    },
  });
  const units = await odooCall<Record<string, string>>(
    "uom.uom",
    "get_external_id",
    {
      ids: [...new Set(products.map((p) => relationId(p.uom_id)))].filter(
        Boolean,
      ),
    },
  );
  const result = new Map<string, Product>();
  for (const sku of new Set(skus)) {
    const matches = products.filter(
      (p) =>
        p.default_code === sku &&
        p.active &&
        (!p.company_id || relationId(p.company_id) === mapping.companyId),
    );
    const [p] = matches;
    let error: SyncError | undefined;
    if (matches.length !== 1) {
      error = new SyncError(
        matches.length === 0
          ? `SKU ${sku}${missingReferenceSuffix}`
          : `SKU ${sku}: expected one existing Odoo Internal Reference; found ${matches.length}.`,
      );
    } else if (
      !p.is_storable ||
      (p.tracking !== "none" &&
        !(p.tracking === false && emptyQuantityTracking)) ||
      p.is_kits ||
      units[String(relationId(p.uom_id))] !== "uom.product_uom_unit"
    ) {
      error = new SyncError(
        `SKU ${sku}: only stock-tracked individual units without kits, lots or serials are supported.`,
      );
    }
    if (error) {
      if (!onInvalidSku) throw error;
      onInvalidSku(
        sku,
        error,
        matches.length === 0
          ? "no_match"
          : matches.length > 1
            ? "duplicate_sku"
            : "ineligible",
      );
    } else {
      result.set(sku, p);
    }
  }
  return result;
}

async function readFreeStock(
  productIds: number[],
  m: Mapping,
  onInvalidBalance?: (productId: number, error: SyncError) => void,
): Promise<Map<number, number>> {
  const rows = await odooCall<{ id: number; free_qty: number }[]>(
    "product.product",
    "read",
    {
      ids: productIds,
      fields: ["free_qty"],
      context: {
        allowed_company_ids: [m.companyId],
        warehouse_id: m.warehouseId,
        location: m.sourceId,
      },
    },
  );
  const balances = new Map(rows.map((row) => [row.id, row.free_qty]));
  const result = new Map<number, number>();
  for (const id of new Set(productIds)) {
    const free = balances.get(id);
    if (free === undefined || !Number.isSafeInteger(free)) {
      const error = new SyncError(
        free === undefined
          ? "Odoo did not return every matched product stock balance."
          : "Fractional or invalid free stock requires manual review.",
      );
      if (!onInvalidBalance) throw error;
      onInvalidBalance(id, error);
      continue;
    }
    result.set(id, free);
  }
  return result;
}

export async function readSellableStock(
  productIds: number[],
  settings: SyncSettings,
  onInvalidBalance?: (productId: number, error: SyncError) => void,
): Promise<Map<number, number>> {
  const balances = await readFreeStock(
    productIds,
    parseMapping(settings.mapping),
    onInvalidBalance,
  );
  for (const [id, free] of balances) balances.set(id, Math.max(0, free));
  return balances;
}

type Lookup = {
  products: Map<string, Product>;
  issues: Map<string, string>;
};

async function lookupBatch(skus: string[], mapping: Mapping): Promise<Lookup> {
  const issues = new Map<string, string>();
  const products = skus.length
    ? await resolveProducts([...new Set(skus)], mapping, (sku, error) => {
        issues.set(sku, error.message);
      })
    : new Map<string, Product>();
  return { products, issues };
}

// Share only product reads within one bounded group using the same saved location.
// The Odoo reservation is always checked again before validation.
export async function processDueDeliveries(shop: string, now: Date) {
  const jobs = await db.syncJob.findMany({
    where: {
      shop,
      status: { in: ["queued", "retry", "processing"] },
      nextAttempt: { lte: now },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  for (let start = 0; start < jobs.length; start += 20) {
    assertExecutionTime();
    const ids = jobs.slice(start, start + 20).map((j) => j.id);
    const group = await db.syncJob.findMany({
      where: { id: { in: ids }, shop },
      include: { progress: true },
    });
    const reads = new Map<string, string[]>();
    for (const job of group) {
      if (job.resolved || !job.mapping) continue;
      const key = JSON.stringify(job.mapping);
      const skus = reads.get(key) ?? [];
      for (const line of paidLines(job))
        if (pendingLine(line) && !line.review && line.sku?.trim())
          skus.push(line.sku);
      reads.set(key, skus);
    }
    const cache = new Map<string, Promise<Lookup>>();
    for (const id of ids) {
      const job = group.find((j) => j.id === id);
      if (!job || !["queued", "retry", "processing"].includes(job.status))
        continue;
      await processOdooDelivery(id, job, (mapping, skus) => {
        const key = JSON.stringify(mapping);
        const batch = reads.get(key);
        if (!batch || batch.length > 250) return lookupBatch(skus, mapping);
        if (!cache.has(key)) cache.set(key, lookupBatch(batch, mapping));
        return cache.get(key)!;
      });
    }
  }
}

class StaleJob extends Error {}
const loadJob = (id: string) =>
  db.syncJob.findUniqueOrThrow({ where: { id }, include: { progress: true } });

export async function processOdooDelivery(
  jobId: string,
  loaded?: Awaited<ReturnType<typeof loadJob>>,
  lookup = (mapping: Mapping, skus: string[]) => lookupBatch(skus, mapping),
): Promise<void> {
  assertExecutionTime();
  const job = loaded ?? (await loadJob(jobId));
  if (["synced", "manual", "review"].includes(job.status)) return;
  let revision = job.revision;
  let status = job.status;
  // Every mutation checks the exact state read by this worker, including holds
  // and administrator retries. Never replace a newer decision in an error path.
  async function save(data: Prisma.SyncJobUpdateInput) {
    try {
      const updated = await db.syncJob.update({
        where: { id: jobId, revision, status },
        data: { ...data, revision: { increment: 1 } },
        select: { revision: true, status: true },
      });
      revision = updated.revision;
      status = updated.status;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      )
        throw new StaleJob();
      throw error;
    }
  }
  try {
    await assertWritable(job.shop);
    if (
      await db.productReview.count({
        where: { shop: job.shop, orderId: job.orderId, clearedAt: null },
      })
    )
      throw new SyncError(
        "Outstanding refund or cancellation requires review.",
        false,
        true,
      );
    const mapping = parseMapping(job.mapping),
      context = { allowed_company_ids: [mapping.companyId] };
    const original = paidLines(job);
    let allLines = original;
    const pending = original.filter(pendingLine);
    const origin =
      "shopify:" +
      job.shop +
      ":" +
      job.orderId +
      (job.batchCount ? ":batch:" + (job.batchCount + 1) : "");
    let resolved = job.resolved as Resolved[] | null;
    if (!resolved) {
      if (job.deliveryId || job.intent)
        throw new SyncError(
          "Missing saved delivery contents. Review manually.",
          false,
          true,
        );
      if (!pending.length) {
        await save({ status: "synced", error: null });
        return;
      }
      if (pending.some((l) => !l.variantId && !l.sku?.trim()))
        throw new SyncError(
          "No Shopify variant or SKU. Review the order manually.",
          false,
          true,
        );
      const quantities = new Map<string, number>();
      const variants = new Map<string, Set<string>>();
      for (const line of original) {
        if (!line.inventoryTracked || !line.sku?.trim()) continue;
        const ids = variants.get(line.sku) ?? new Set<string>();
        ids.add(line.variantId);
        variants.set(line.sku, ids);
        if (pendingLine(line) && !line.review)
          quantities.set(
            line.sku,
            (quantities.get(line.sku) ?? 0) + line.quantity,
          );
      }
      const { products, issues } = await lookup(mapping, [
        ...quantities.keys(),
      ]);
      const problems = new Map(issues);
      resolved = [];
      for (const [sku, quantity] of quantities) {
        const p = products.get(sku);
        if (variants.get(sku)!.size > 1)
          problems.set(
            sku,
            "Multiple Shopify variants share SKU " +
              sku +
              ". Review the references.",
          );
        else if (!p) {
          if (!problems.has(sku))
            throw new SyncError("Product lookup incomplete.", true);
        } else if (
          !Number.isSafeInteger(quantity) ||
          !Number.isFinite(p.free_qty) ||
          p.free_qty < quantity
        )
          problems.set(
            sku,
            "Insufficient Odoo stock for " +
              sku +
              ". Replenish stock before retrying.",
          );
        else
          resolved.push({
            productId: p.id,
            uomId: relationId(p.uom_id),
            quantity,
            sku,
          });
      }
      allLines = original.map((line) =>
        pendingLine(line) && !line.review
          ? {
              ...line,
              issue: line.sku?.trim()
                ? problems.get(line.sku)
                : missingSkuMessage(line.name || line.variantId),
            }
          : line,
      );
      const progress = { upsert: progressUpdates(jobId, allLines, original) };
      if (!resolved.length) {
        const waiting = allLines.find((l) => pendingLine(l) && !l.review);
        await save({
          progress,
          status: waiting ? "blocked" : "review",
          autoCheck: !!waiting,
          error: (waiting ?? allLines.find(pendingLine))?.issue,
          nextAttempt: nextCheck(new Date(), job.checks),
        });
        return;
      }
      await save({
        progress,
        resolved: resolved as unknown as Prisma.InputJsonValue,
      });
    }
    const batchSkus = new Set(resolved.map((move) => move.sku));
    const inBatch = (line: PaidOrder["lines"][number]) =>
      pendingLine(line) && !line.review && batchSkus.has(line.sku ?? "");
    const expected = new Map<string, number>();
    for (const line of pending)
      if (inBatch(line) && line.sku)
        expected.set(line.sku, (expected.get(line.sku) ?? 0) + line.quantity);
    if (
      !resolved.length ||
      batchSkus.size !== resolved.length ||
      new Set(resolved.map((move) => move.productId)).size !==
        resolved.length ||
      resolved.some((move) => expected.get(move.sku) !== move.quantity)
    )
      throw new SyncError(
        "Saved batch differs from pending paid quantities. Review manually.",
        false,
        true,
      );
    const [moveMetadata, lineMetadata] = await Promise.all([
      odooCall<Record<string, { type: string }>>("stock.move", "fields_get", {
        allfields: ["product_uom", "uom_id"],
        attributes: ["type"],
      }),
      odooCall<Record<string, { type: string }>>(
        "stock.move.line",
        "fields_get",
        { allfields: ["product_uom_id", "uom_id"], attributes: ["type"] },
      ),
    ]);
    const moveUnit =
      moveMetadata.uom_id?.type === "many2one" ? "uom_id" : "product_uom";
    const lineUnit =
      lineMetadata.uom_id?.type === "many2one" ? "uom_id" : "product_uom_id";
    if (
      moveMetadata[moveUnit]?.type !== "many2one" ||
      lineMetadata[lineUnit]?.type !== "many2one"
    )
      throw new SyncError(
        "Odoo delivery unit fields are unsupported. Review the inventory configuration.",
      );
    const fields = [
      "name",
      "origin",
      "state",
      "company_id",
      "location_id",
      "location_dest_id",
      "picking_type_id",
      "move_ids",
    ];
    const matches = await odooCall<Picking[]>("stock.picking", "search_read", {
      domain: [["origin", "=", origin]],
      fields,
      context,
      limit: 3,
    });
    if (matches.length > 1)
      throw new SyncError(
        "Multiple Odoo deliveries match this order. Review manually.",
        false,
        true,
      );
    let picking = matches[0];
    if (!picking && (job.deliveryId || job.intent))
      throw new SyncError(
        "Previous stock-write result cannot be confirmed. Do not create another delivery.",
        false,
        true,
      );
    const mutate = async <T>(
      intent: string,
      model: string,
      method: string,
      args: Record<string, unknown>,
    ): Promise<T> => {
      await assertWritable(job.shop);
      await save({ intent, status: "processing" });
      let result: T;
      try {
        result = await odooCall<T>(model, method, { ...args, context });
      } catch (error) {
        if (error instanceof SyncError && error.rejected)
          await save({ intent: null });
        throw error;
      }
      // Keep the intent until the response is verified and its result persisted.
      return result;
    };
    if (!picking) {
      const ids = await mutate<number[]>("create", "stock.picking", "create", {
        vals_list: [
          {
            origin,
            company_id: mapping.companyId,
            picking_type_id: mapping.operationId,
            location_id: mapping.sourceId,
            location_dest_id: mapping.destinationId,
            move_ids: resolved.map((l) => [
              0,
              0,
              {
                product_id: l.productId,
                [moveUnit]: l.uomId,
                product_uom_qty: l.quantity,
                location_id: mapping.sourceId,
                location_dest_id: mapping.destinationId,
                company_id: mapping.companyId,
              },
            ]),
          },
        ],
      });
      if (
        !Array.isArray(ids) ||
        ids.length !== 1 ||
        !Number.isSafeInteger(ids[0])
      )
        throw new SyncError(
          "Odoo creation response is ambiguous.",
          false,
          true,
        );
      await save({ deliveryId: ids[0], intent: null });
      [picking] = await odooCall<Picking[]>("stock.picking", "read", {
        ids,
        fields,
        context,
      });
    }
    if (
      !picking ||
      relationId(picking.company_id) !== mapping.companyId ||
      relationId(picking.location_id) !== mapping.sourceId ||
      relationId(picking.location_dest_id) !== mapping.destinationId ||
      relationId(picking.picking_type_id) !== mapping.operationId ||
      picking.origin !== origin ||
      (job.deliveryId && picking.id !== job.deliveryId)
    )
      throw new SyncError(
        "Existing delivery differs from the saved order/location. Review manually.",
        false,
        true,
      );
    if (job.intent === "validate" && picking.state !== "done")
      throw new SyncError(
        "Previous validation is still uncertain. Verify the Odoo delivery manually before retrying.",
        false,
        true,
      );
    await save({
      deliveryId: picking.id,
      deliveryName: picking.name,
      intent: job.intent,
    });
    const sourceLocations = await odooCall<
      { id: number; usage: string; company_id: Relation }[]
    >("stock.location", "search_read", {
      domain: [
        ["id", "child_of", mapping.sourceId],
        ["usage", "=", "internal"],
        ["company_id", "=", mapping.companyId],
      ],
      fields: ["usage", "company_id"],
      context,
    });
    const sources = new Set(
      sourceLocations
        .filter(
          (l) =>
            l.usage === "internal" &&
            relationId(l.company_id) === mapping.companyId,
        )
        .map((l) => l.id),
    );
    if (!sources.has(mapping.sourceId))
      throw new SyncError(
        "Saved warehouse source is no longer accessible.",
        false,
        true,
      );
    const readMoves = () =>
      odooCall<
        (Omit<Move, "product_uom"> &
          Partial<Record<"product_uom" | "uom_id", Relation>>)[]
      >("stock.move", "read", {
        ids: picking.move_ids,
        fields: [
          "product_id",
          moveUnit,
          "product_uom_qty",
          "quantity",
          "state",
          "picked",
          "company_id",
          "location_id",
          "location_dest_id",
          "move_line_ids",
        ],
        context,
      }).then((moves) =>
        moves.map((move) => ({
          ...move,
          product_uom: move[moveUnit] || false,
        })),
      );
    const validateMoves = async (moves: Move[], done = false) => {
      if (
        moves.length !== resolved!.length ||
        new Set(moves.map((m) => relationId(m.product_id))).size !==
          resolved!.length ||
        moves.some((move) => {
          const l = resolved!.find(
            (r) => r.productId === relationId(move.product_id),
          );
          return (
            !l ||
            relationId(move.product_uom) !== l.uomId ||
            move.product_uom_qty !== l.quantity ||
            relationId(move.company_id) !== mapping.companyId ||
            !sources.has(relationId(move.location_id)) ||
            relationId(move.location_dest_id) !== mapping.destinationId ||
            (done && (move.state !== "done" || move.quantity !== l.quantity))
          );
        })
      )
        throw new SyncError(
          "Delivery lines no longer match the original paid quantities.",
          false,
          true,
        );
      const lineIds = moves.flatMap((m) => m.move_line_ids);
      const lines = lineIds.length
        ? await odooCall<
            (Omit<MoveLine, "product_uom_id"> &
              Partial<Record<"product_uom_id" | "uom_id", Relation>>)[]
          >("stock.move.line", "read", {
            ids: lineIds,
            fields: [
              "move_id",
              "product_id",
              lineUnit,
              "quantity",
              "company_id",
              "location_id",
              "location_dest_id",
            ],
            context,
          }).then((lines) =>
            lines.map((line) => ({
              ...line,
              product_uom_id: line[lineUnit] || false,
            })),
          )
        : [];
      if (
        lines.length !== lineIds.length ||
        new Set(lines.map((l) => l.id)).size !== lineIds.length
      )
        throw new SyncError(
          "Delivery reservation lines are incomplete.",
          false,
          true,
        );
      for (const line of lines) {
        const move = moves.find((m) => m.id === relationId(line.move_id));
        if (
          !move ||
          !move.move_line_ids.includes(line.id) ||
          relationId(line.product_id) !== relationId(move.product_id) ||
          relationId(line.product_uom_id) !== relationId(move.product_uom) ||
          relationId(line.company_id) !== mapping.companyId ||
          !sources.has(relationId(line.location_id)) ||
          relationId(line.location_dest_id) !== mapping.destinationId ||
          !Number.isSafeInteger(line.quantity) ||
          line.quantity < 0
        )
          throw new SyncError(
            "Executed delivery lines differ from the saved products or warehouse.",
            false,
            true,
          );
      }
      if (
        moves.some(
          (m) =>
            lines
              .filter((l) => relationId(l.move_id) === m.id)
              .reduce((sum, l) => sum + l.quantity, 0) !== m.quantity,
        )
      )
        throw new SyncError(
          "Executed delivery quantities cannot be reconciled.",
          false,
          true,
        );
    };
    let moves = await readMoves();
    await validateMoves(moves, picking.state === "done");
    if (
      picking.state !== "done" &&
      ((job.intent === "reserve" &&
        moves.some(
          (m) => m.state !== "assigned" || m.quantity !== m.product_uom_qty,
        )) ||
        (job.intent === "quantities" &&
          moves.some((m) => !m.picked || m.quantity !== m.product_uom_qty)) ||
        (job.intent === "confirm" && picking.state === "draft"))
    )
      throw new SyncError(
        "Previous delivery mutation cannot be confirmed. Review manually.",
        false,
        true,
      );
    let inventoryAfter: PaidOrderInventory | undefined;
    if (picking.state !== "done") {
      if (picking.state === "cancel")
        throw new SyncError(
          "The Odoo delivery is cancelled; manual review is required.",
          false,
          true,
        );
      if (picking.state === "draft")
        await mutate("confirm", "stock.picking", "action_confirm", {
          ids: [picking.id],
        });
      await mutate("reserve", "stock.picking", "action_assign", {
        ids: [picking.id],
      });
      moves = await readMoves();
      await validateMoves(moves);
      await save({ intent: null });
      if (
        moves.some(
          (m) => m.state !== "assigned" || m.quantity !== m.product_uom_qty,
        )
      )
        throw new SyncError(
          "Insufficient Odoo stock for full reservation. Replenish stock, then retry.",
        );
      for (const m of moves)
        await mutate("quantities", "stock.move", "write", {
          ids: [m.id],
          vals: { quantity: m.product_uom_qty, picked: true },
        });
      await validateMoves(await readMoves());
      const result = await mutate<unknown>(
        "validate",
        "stock.picking",
        "button_validate",
        { ids: [picking.id] },
      );
      [picking] = await odooCall<Picking[]>("stock.picking", "read", {
        ids: [picking.id],
        fields,
        context,
      });
      if (picking?.state !== "done")
        throw new SyncError(
          result && typeof result === "object"
            ? "Odoo validation needs operator input. Review the delivery."
            : "Odoo delivery is not Done. Review manually.",
          false,
          true,
        );
      await validateMoves(await readMoves(), true);
      const products = resolved;
      const [odoo, shopify] = await Promise.allSettled([
        readFreeStock(
          products.map((line) => line.productId),
          mapping,
        ),
        import("./shopify.server").then(({ readOrderAvailability }) =>
          readOrderAvailability(
            job.shop,
            mapping.locationId,
            pending.filter(inBatch),
          ),
        ),
      ]);
      // Balance reads are report data. A confirmed delivery stays complete if either read fails.
      const odooBalances =
        odoo.status === "fulfilled"
          ? Object.fromEntries(
              products.map((line) => [
                line.sku,
                odoo.value.get(line.productId)!,
              ]),
            )
          : {};
      const shopifyBalances =
        shopify.status === "fulfilled" ? shopify.value : {};
      if (
        Object.keys(odooBalances).length ||
        Object.keys(shopifyBalances).length
      ) {
        inventoryAfter = {
          capturedAt: new Date().toISOString(),
          odoo: odooBalances,
          shopify: shopifyBalances,
        };
      }
    }
    const deliveryName = picking.name || String(picking.id);
    const lines = allLines.map((line) =>
      inBatch(line)
        ? { ...line, completedDelivery: deliveryName, issue: undefined }
        : line,
    );
    const remaining =
      lines.find((l) => pendingLine(l) && !l.review) ?? lines.find(pendingLine);
    const confirmed: Prisma.SyncJobUpdateInput = {
      batchCount: { increment: 1 },
      checks: 0,
      attempts: 0,
      intent: null,
      deliveries: {
        create: {
          batch: job.batchCount + 1,
          origin,
          deliveryId: picking.id,
          deliveryName,
          items: allLines.flatMap((line, position) =>
            inBatch(line)
              ? [
                  {
                    position,
                    sku: line.sku,
                    variantId: line.variantId,
                    quantity: line.quantity,
                  },
                ]
              : [],
          ),
          inventory: inventoryAfter ?? Prisma.DbNull,
        },
      },
      progress: { upsert: progressUpdates(jobId, lines, allLines) },
      inventoryAfter: inventoryAfter ?? Prisma.DbNull,
      ...(remaining
        ? { resolved: Prisma.DbNull, deliveryId: null, deliveryName: null }
        : {}),
    };
    try {
      await save({
        ...confirmed,
        ...(remaining
          ? {
              status: remaining.review ? "review" : "blocked",
              autoCheck: !remaining.review,
              error: remaining.issue ?? "Pending items require another check.",
              nextAttempt: nextCheck(new Date(), 0),
            }
          : { status: "synced", autoCheck: false, error: null }),
      });
    } catch (error) {
      if (!(error instanceof StaleJob)) throw error;
      // A concurrent refund may arrive after Odoo commits. Preserve both the
      // verified delivery and the newer hold, without reopening the order.
      const current = await loadJob(jobId);
      if (
        current.status === "review" &&
        current.batchCount === job.batchCount &&
        current.deliveryId === picking.id &&
        current.intent === "validate"
      ) {
        revision = current.revision;
        status = current.status;
        await save(confirmed);
      }
    }
  } catch (error) {
    if (error instanceof StaleJob) return;
    if (error instanceof ExecutionDeadlineError) throw error;
    const attempts = job.attempts + 1;
    const message = publicError(error);
    const skuCheck =
      message.startsWith(missingSkuPrefix) ||
      message.endsWith(missingReferenceSuffix);
    const transient =
      error instanceof SyncError && error.transient && attempts < 5;
    try {
      await save({
        attempts,
        status: transient
          ? "retry"
          : error instanceof SyncError && error.review
            ? "review"
            : "blocked",
        autoCheck: skuCheck,
        nextAttempt: skuCheck
          ? nextCheck(new Date(), job.checks)
          : new Date(Date.now() + Math.min(600000, 10000 * 2 ** attempts)),
        error: message,
      });
    } catch (failure) {
      if (!(failure instanceof StaleJob)) throw failure;
    }
  }
}

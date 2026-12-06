import { Prisma } from "@prisma/client";
import db from "../db.server";
import {
  saveCatalog,
  type CatalogIssue,
  type CatalogRow,
} from "./catalog.server";
import {
  assertWritable,
  parseMapping,
  publicError,
  SyncError,
  type Mapping,
} from "./jobs.server";
import { readSalesPriceCurrency, readSalesPrices } from "./odoo.server";
import { graphql, pages } from "./shopify.server";

type PriceVariant = {
  id: string;
  displayName?: string;
  sku: string | null;
  price: string;
  product: { id: string; isGiftCard: boolean };
};
type PriceRow = {
  variantId: string;
  productId: string;
  sku: string | null;
  currentPrice: string;
  targetPrice: string | null;
  currency: string;
  error: string | null;
  name?: string;
  issue?: CatalogIssue;
};

export function priceCatalogRows(
  rows: PriceRow[],
  preview: boolean,
): CatalogRow[] {
  return rows.map((row) => ({
    variantId: row.variantId,
    sku: row.sku,
    name: row.name,
    issue: row.issue,
    error: row.error,
    current: row.currentPrice,
    source: row.targetPrice,
    target: row.targetPrice,
    currency: row.currency,
    status: row.issue
      ? "skipped"
      : preview
        ? "preview"
        : row.targetPrice &&
            new Prisma.Decimal(row.currentPrice).equals(row.targetPrice)
          ? "aligned"
          : "pending",
  }));
}

export async function readPriceShop(shop: string, requireWrite = false) {
  const data = await graphql<{
    shop: { currencyCode: string };
    currentAppInstallation: { accessScopes: { handle: string }[] };
  }>(
    shop,
    `
      query PriceShop {
        shop {
          currencyCode
        }
        currentAppInstallation {
          accessScopes {
            handle
          }
        }
      }
    `,
  );
  if (
    requireWrite &&
    !data.currentAppInstallation?.accessScopes.some(
      ({ handle }) => handle === "write_products",
    )
  )
    throw new SyncError(
      "Approve Shopify write_products access to enable price publishing.",
    );
  const currency = data.shop?.currencyCode;
  if (!currency || !/^[A-Z]{3}$/.test(currency))
    throw new SyncError("Could not verify the Shopify store currency.");
  return currency;
}

export async function pricePreview(
  shop: string,
  mapping: Mapping,
  currency: string,
): Promise<PriceRow[]> {
  const odooCurrency = await readSalesPriceCurrency(mapping);
  if (currency !== odooCurrency.name)
    throw new SyncError(
      `Shopify currency (${currency}) must match the Odoo company currency (${odooCurrency.name}).`,
    );
  const precision = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
  }).resolvedOptions().maximumFractionDigits;
  if (precision === undefined)
    throw new SyncError("Could not verify Shopify currency precision.");
  const variants = await pages<PriceVariant>(
    shop,
    `query PriceVariants($cursor: String) {
      productVariants(first: 100, after: $cursor) {
        nodes { id displayName sku price product { id isGiftCard } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    "productVariants",
    {},
  );
  const counts = new Map<string, number>();
  for (const { sku } of variants) {
    if (sku?.trim()) counts.set(sku, (counts.get(sku) ?? 0) + 1);
  }
  const skus = [...counts.keys()].filter((sku) => counts.get(sku) === 1);
  const prices = new Map<string, { amount: number; currencyId: number }[]>();
  for (let i = 0; i < skus.length; i += 200) {
    const products = await readSalesPrices(skus.slice(i, i + 200), mapping);
    for (const product of products) {
      if (
        !product.active ||
        (product.company_id && product.company_id[0] !== mapping.companyId)
      )
        continue;
      const matches = prices.get(product.default_code) ?? [];
      matches.push({
        amount: product.lst_price,
        currencyId: product.currency_id ? product.currency_id[0] : 0,
      });
      prices.set(product.default_code, matches);
    }
  }

  return variants.map(({ id, sku, price, product, displayName }) => {
    const base = {
      variantId: id,
      productId: product.id,
      sku,
      currentPrice: price,
      currency,
      name: displayName,
    };
    const blocked = (error: string, issue: CatalogIssue = "ineligible") => ({
      ...base,
      targetPrice: null,
      error,
      issue,
    });
    if (!sku?.trim()) return blocked("Missing Shopify SKU.", "missing_sku");
    if (counts.get(sku) !== 1)
      return blocked("Duplicate Shopify SKU.", "duplicate_sku");
    if (product.isGiftCard) return blocked("Gift cards are excluded.");
    const matches = prices.get(sku);
    if (matches?.length !== 1)
      return blocked(
        "Expected one active Odoo Internal Reference in the mapped company.",
        matches?.length ? "duplicate_sku" : "no_match",
      );
    const [{ amount, currencyId }] = matches;
    if (currencyId !== odooCurrency.id)
      return blocked("Odoo Sales Price currency does not match Shopify.");
    if (!/^\d+(\.\d+)?$/.test(price)) return blocked("Invalid Shopify price.");
    if (!Number.isFinite(amount) || amount <= 0)
      return blocked("Odoo Sales Price must be positive.");
    // Odoo computes variant extras with binary floats, which can drift at a rounding midpoint.
    const targetPrice = new Prisma.Decimal(amount.toPrecision(15)).toFixed(
      precision,
      Prisma.Decimal.ROUND_HALF_UP,
    );
    if (new Prisma.Decimal(targetPrice).isZero())
      return blocked("Odoo Sales Price rounds to zero.");
    return { ...base, targetPrice, error: null };
  });
}

export async function publishPrices(shop: string): Promise<void> {
  const observedAt = new Date();
  const settings = await db.syncSettings.findUniqueOrThrow({ where: { shop } });
  if (!settings.installed || !settings.enabled || !settings.pricePublishing)
    return;
  const active = {
    shop,
    installed: true,
    enabled: true,
    pricePublishing: true,
    pricePreviewAt: settings.pricePreviewAt,
  };
  try {
    await assertWritable(shop);
    const currency = await readPriceShop(shop, true);
    const rows = await pricePreview(
      shop,
      parseMapping(settings.mapping),
      currency,
    );
    const priceMatchCount = rows.filter((row) => row.error === null).length;
    await saveCatalog(
      shop,
      "price",
      observedAt,
      active,
      { priceMatchCount },
      priceCatalogRows(rows, false),
    );
    const groups = new Map<string, (PriceRow & { targetPrice: string })[]>();
    for (const row of rows) {
      if (
        row.targetPrice === null ||
        new Prisma.Decimal(row.currentPrice).equals(row.targetPrice)
      )
        continue;
      const variants = groups.get(row.productId) ?? [];
      variants.push({ ...row, targetPrice: row.targetPrice });
      groups.set(row.productId, variants);
    }

    let error: string | null = priceMatchCount
      ? null
      : "No eligible SKU matches. Run the price preview for details.";
    for (const [productId, variants] of groups) {
      for (let i = 0; i < variants.length; i += 100) {
        const batch = variants.slice(i, i + 100);
        const history = await db.pricePublish.createManyAndReturn({
          data: batch.map(({ variantId, sku, currentPrice, targetPrice }) => ({
            shop,
            variantId,
            sku,
            previous: currentPrice,
            target: targetPrice,
            currency,
            catalogAt: observedAt,
          })),
          select: { id: true, variantId: true },
        });
        const historyIds = history.map(({ id }) => id);
        let readyToSend = false;
        const result = await graphql<{
          productVariantsBulkUpdate: {
            userErrors: { code: string | null }[];
            productVariants: { id: string; price: string }[] | null;
          } | null;
        }>(
          shop,
          `
            mutation PublishPrices(
              $productId: ID!
              $variants: [ProductVariantsBulkInput!]!
            ) {
              productVariantsBulkUpdate(
                productId: $productId
                variants: $variants
                allowPartialUpdates: false
              ) {
                userErrors {
                  code
                }
                productVariants {
                  id
                  price
                }
              }
            }
          `,
          {
            productId,
            variants: batch.map(({ variantId, targetPrice }) => ({
              id: variantId,
              price: targetPrice,
            })),
          },
          async () => {
            await assertWritable(shop);
            const current = await db.syncSettings.findFirst({
              where: active,
              select: { shop: true },
            });
            if (!current) throw new SyncError("Price sync settings changed.");
            readyToSend = true;
          },
        ).catch(async (error: unknown) => {
          const unsent =
            !readyToSend || (error instanceof SyncError && error.rejected);
          await db.pricePublish.updateMany({
            where: { shop, id: { in: historyIds } },
            data: {
              status: unsent ? "not_sent" : "uncertain",
              error: publicError(error),
            },
          });
          throw error;
        });
        const updated = result.productVariantsBulkUpdate;
        if (updated?.userErrors.length) {
          const codes = [
            ...new Set(
              updated.userErrors.map(({ code }) => code).filter(Boolean),
            ),
          ];
          error = `Shopify rejected price updates for ${productId}${codes.length ? ` (${codes.join(", ")})` : ""}. Review the variants and preview again.`;
          await db.pricePublish.updateMany({
            where: { shop, id: { in: historyIds } },
            data: { status: "conflict", error },
          });
          continue;
        }
        const confirmed = new Map(
          updated?.productVariants?.map(({ id, price }) => [id, price]),
        );
        const confirmedVariants = new Set(
          batch
            .filter(({ variantId, targetPrice }) => {
              const saved = confirmed.get(variantId);
              return (
                saved !== undefined &&
                /^\d+(\.\d+)?$/.test(saved) &&
                new Prisma.Decimal(saved).equals(targetPrice)
              );
            })
            .map(({ variantId }) => variantId),
        );
        const unconfirmed =
          "Shopify did not confirm the price update. The next cycle will check current prices.";
        await db.$transaction([
          db.pricePublish.updateMany({
            where: {
              shop,
              id: { in: historyIds },
              variantId: { in: [...confirmedVariants] },
            },
            data: { status: "synced" },
          }),
          db.pricePublish.updateMany({
            where: {
              shop,
              id: { in: historyIds },
              variantId: { notIn: [...confirmedVariants] },
            },
            data: { status: "uncertain", error: unconfirmed },
          }),
          ...(confirmedVariants.size
            ? [
                db.syncSettings.updateMany({
                  where: active,
                  data: { priceUpdatedAt: new Date() },
                }),
              ]
            : []),
        ]);
        if (confirmedVariants.size !== batch.length)
          throw new SyncError(unconfirmed, true);
      }
    }
    await db.syncSettings.updateMany({
      where: active,
      data: { priceError: error },
    });
  } catch (error) {
    await db.syncSettings.updateMany({
      where: active,
      data: { priceError: publicError(error) },
    });
  }
}

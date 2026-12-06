import type { Prisma } from "@prisma/client";
import db from "../db.server";

export type CatalogKind = "inventory" | "price";
export type CatalogIssue =
  "missing_sku" | "duplicate_sku" | "no_match" | "ineligible" | "unchecked";
export type CatalogRow = Omit<
  Prisma.SyncVariantCreateManyInput,
  "shop" | "kind" | "observedAt"
>;

export async function saveCatalog(
  shop: string,
  kind: CatalogKind,
  observedAt: Date,
  settings: Prisma.SyncSettingsWhereInput,
  data: Prisma.SyncSettingsUpdateManyMutationInput,
  rows: CatalogRow[],
) {
  const dateGuard =
    kind === "inventory"
      ? [
          { inventoryCatalogAt: null },
          { inventoryCatalogAt: { lte: observedAt } },
        ]
      : [{ priceCatalogAt: null }, { priceCatalogAt: { lte: observedAt } }];
  return db.$transaction(async (tx) => {
    const saved = await tx.syncSettings.updateMany({
      where: { shop, AND: [settings, { OR: dateGuard }] },
      data:
        kind === "inventory"
          ? {
              ...data,
              inventoryMatchAt: observedAt,
              inventoryCatalogAt: observedAt,
            }
          : { ...data, priceMatchAt: observedAt, priceCatalogAt: observedAt },
    });
    if (!saved.count) return false;
    await tx.syncVariant.deleteMany({ where: { shop, kind } });
    if (rows.length) {
      await tx.syncVariant.createMany({
        data: rows.map((row) => ({ ...row, shop, kind, observedAt })),
      });
    }
    return true;
  });
}

import { Prisma } from "@prisma/client";
import type { LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { databaseTable } from "../db-tables.server";
import { authenticate } from "../shopify.server";
import { assertShop } from "../sync/jobs.server";

type PriceChange = {
  variantId: string;
  previous: string;
  target: string;
  currency: string;
  status: string;
  error: string | null;
  createdAt: Date;
};

export async function loader({ request }: LoaderFunctionArgs) {
  const {
    session: { shop },
  } = await authenticate.admin(request);
  assertShop(shop);
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind") === "price" ? "price" : "inventory";
  const exceptions = params.get("view") === "exceptions";
  const search = params.get("q")?.trim().slice(0, 100);
  const requestedPage = Number(params.get("page"));
  const pageSize = 25;

  const payload = await db.$transaction(
    async (tx) => {
      const settings = await tx.syncSettings.findUnique({
        where: { shop },
        select: {
          enabled: true,
          publishing: true,
          pricePublishing: true,
          inventoryCatalogAt: true,
          priceCatalogAt: true,
          inventoryCatalogCounts: true,
          priceCatalogCounts: true,
          error: true,
          priceError: true,
        },
      });
      const observedAt =
        kind === "price"
          ? settings?.priceCatalogAt
          : settings?.inventoryCatalogAt;
      const saved =
        kind === "price"
          ? settings?.priceCatalogCounts
          : settings?.inventoryCatalogCounts;
      const contains = search?.replace(/[\\%_]/g, "\\$&");
      const textFilter = { contains, mode: "insensitive" } as const;
      const scope = {
        shop,
        kind,
        ...(contains && {
          OR: [
            { sku: textFilter },
            { name: textFilter },
            { odooName: textFilter },
          ],
        }),
      };
      const counts: Record<string, number> =
        !search &&
        observedAt &&
        saved &&
        typeof saved === "object" &&
        !Array.isArray(saved) &&
        typeof saved.matched === "number"
          ? Object.fromEntries(
              Object.entries(saved).filter(
                (entry): entry is [string, number] =>
                  typeof entry[1] === "number",
              ),
            )
          : Object.fromEntries(
              (
                await tx.syncVariant.groupBy({
                  by: ["issue"],
                  where: scope,
                  _count: { _all: true },
                })
              ).map(({ issue, _count }) => [issue ?? "matched", _count._all]),
            );
      const { matched = 0, ...issueCounts } = counts;
      const total = exceptions
        ? Object.values(issueCounts).reduce((a, b) => a + b, 0)
        : matched;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      const page = Number.isSafeInteger(requestedPage)
        ? Math.max(1, Math.min(pages, requestedPage))
        : 1;
      const rows = await tx.syncVariant.findMany({
        where: { ...scope, issue: exceptions ? { not: null } : null },
        orderBy: { variantId: "asc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          variantId: true,
          sku: true,
          name: true,
          odooName: true,
          issue: true,
          status: true,
          source: true,
          current: true,
          target: true,
          currency: true,
          error: true,
          observedAt: true,
        },
      });
      const changes = new Map<string, PriceChange>();
      const attempts = new Map<string, PriceChange>();
      if (kind === "price" && !exceptions && rows.length) {
        const ids = Prisma.join(
          rows.map(
            (row) =>
              Prisma.sql`(${row.variantId}::text, ${row.observedAt.toISOString()}::text::timestamp)`,
          ),
        );
        const history = await tx.$queryRaw<
          (PriceChange & { confirmed: boolean })[]
        >(Prisma.sql`
        SELECT entry.*, true AS confirmed
        FROM (VALUES ${ids}) AS visible(id, observed_at)
        CROSS JOIN LATERAL (
          SELECT "variantId", "previous", "target", "currency", "status", "error", "createdAt"
          FROM ${databaseTable("PricePublish")}
          WHERE "shop" = ${shop} AND "variantId" = visible.id AND "status" = 'synced'
          ORDER BY "createdAt" DESC, "id" DESC LIMIT 1
        ) AS entry
        UNION ALL
        SELECT entry.*, false AS confirmed
        FROM (VALUES ${ids}) AS visible(id, observed_at)
        CROSS JOIN LATERAL (
          SELECT "variantId", "previous", "target", "currency", "status", "error", "createdAt"
          FROM ${databaseTable("PricePublish")}
          WHERE "shop" = ${shop} AND "variantId" = visible.id AND "catalogAt" = visible.observed_at
          ORDER BY "createdAt" DESC, "id" DESC LIMIT 1
        ) AS entry
      `);
        for (const change of history)
          (change.confirmed ? changes : attempts).set(change.variantId, change);
      }

      return {
        page,
        pages,
        matched,
        issueCounts,
        observedAt,
        enabled: Boolean(
          settings?.enabled &&
          (kind === "price" ? settings.pricePublishing : settings.publishing),
        ),
        error: kind === "price" ? settings?.priceError : settings?.error,
        rows: rows.map((row) => {
          const attempt = attempts.get(row.variantId);
          const currentAttempt =
            row.status === "pending" &&
            attempt?.target === row.target &&
            attempt?.currency === row.currency
              ? attempt
              : undefined;
          return {
            ...row,
            status: currentAttempt?.status ?? row.status,
            current:
              currentAttempt?.status === "synced"
                ? currentAttempt.target
                : row.current,
            error: currentAttempt?.error ?? row.error,
            lastChange: changes.get(row.variantId) ?? null,
          };
        }),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
  return Response.json(payload, { headers: { "Cache-Control": "no-store" } });
}

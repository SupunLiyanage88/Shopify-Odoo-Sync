import { useEffect, useState } from "react";
import styles from "../styles/dashboard.module.css";
import { Link, useSearchParams } from "react-router";
import { pollWhileVisible } from "./visible-poll";

const issueLabels = {
  missing_sku: "Missing Shopify SKU",
  no_match: "No Odoo match",
  duplicate_sku: "Duplicate SKU",
  ineligible: "Other exclusions",
  unchecked: "Match could not be verified",
};

const statusLabels: Record<string, string> = {
  preview: "Matched in preview",
  aligned: "Already matched",
  synced: "Published",
  pending: "Update pending",
  skipped: "Skipped",
  blocked: "Blocked",
  conflict: "Rejected",
  not_sent: "Unsent",
  uncertain: "Needs verification",
};

type Results = {
  page: number;
  pages: number;
  matched: number;
  issueCounts: Partial<Record<keyof typeof issueLabels, number>>;
  observedAt?: string | null;
  enabled: boolean;
  error?: string | null;
  rows: Array<{
    variantId: string;
    name: string | null;
    odooName: string | null;
    sku: string | null;
    status: string;
    source: string | null;
    current: string | null;
    target: string | null;
    currency: string | null;
    error: string | null;
    lastChange: {
      previous: string;
      target: string;
      currency: string;
      createdAt: string;
    } | null;
  }>;
};

export default function SyncProducts({
  revision,
  formatTime,
  inventoryHistoryUrl,
  priceHistoryUrl,
}: {
  revision: string;
  priceHistoryUrl: string;
  formatTime: (value: string) => string;
  inventoryHistoryUrl: string;
}) {
  const [params, setParams] = useSearchParams();
  const kind = params.get("productKind") === "price" ? "price" : "inventory";
  const exceptions = params.get("productFilter") === "exceptions";
  const requestedPage = Number(params.get("productPage"));
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1;
  const search = params.get("sku")?.trim().slice(0, 100) ?? "";
  const [result, setResult] = useState<{ key: string; content: Results }>();

  function updateControls(
    changes: Partial<
      Record<"productKind" | "productFilter" | "productPage" | "sku", string>
    >,
  ) {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    if (next.toString() !== params.toString())
      setParams(next, { preventScrollReset: true });
  }
  const [errorKey, setErrorKey] = useState<string>();
  const key = JSON.stringify([kind, exceptions, page, search, revision]);

  useEffect(
    () =>
      pollWhileVisible({
        timeout: 8000,
        retryAfter: 30000,
        async request(signal) {
          const params = new URLSearchParams(window.location.search);
          params.set("kind", kind);
          params.set("view", exceptions ? "exceptions" : "matched");
          params.set("page", String(page));
          params.set("q", search);
          const response = await fetch(`/app/sync-products?${params}`, {
            signal,
            cache: "no-store",
            headers: { Accept: "application/json" },
          });
          if (!response.ok) throw new Error("Product status unavailable");
          return (await response.json()) as Results;
        },
        onSuccess(content) {
          setResult({ key, content });
          setErrorKey(undefined);
          return 15000;
        },
        onError() {
          setErrorKey(key);
        },
      }),
    [key, kind, exceptions, page, search],
  );

  const error = errorKey === key;
  const data = result?.key === key ? result.content : undefined;
  const isPrice = kind === "price";
  const skipped = Object.values(data?.issueCounts ?? {}).reduce(
    (sum, count) => sum + count,
    0,
  );
  return (
    <s-section id="products" heading="Product sync">
      <div
        className={styles.catalogControls}
        role="group"
        aria-label="Sync type"
      >
        <button
          type="button"
          aria-pressed={!isPrice}
          onClick={() => updateControls({ productKind: "", productPage: "" })}
        >
          Inventory
        </button>
        <button
          type="button"
          aria-pressed={isPrice}
          onClick={() =>
            updateControls({ productKind: "price", productPage: "" })
          }
        >
          Prices
        </button>
      </div>
      <form
        className={styles.productSearch}
        role="search"
        aria-label="Find synced products"
        onSubmit={(event) => {
          event.preventDefault();
          const sku = new FormData(event.currentTarget).get("sku");
          if (typeof sku === "string")
            updateControls({ sku: sku.trim(), productPage: "" });
        }}
      >
        <label htmlFor="product-search">SKU or product name</label>
        <div className={styles.catalogControls}>
          <input
            key={search}
            type="search"
            id="product-search"
            name="sku"
            defaultValue={search}
            maxLength={100}
          />
          <button type="submit">Search</button>
          {search && (
            <button
              type="button"
              onClick={() => {
                updateControls({ sku: "", productPage: "" });
              }}
            >
              Clear search
            </button>
          )}
        </div>
      </form>
      {error && (
        <p role="status">
          Couldn’t refresh product status. Retrying automatically.
        </p>
      )}
      {!data && !error && <p role="status">Loading saved product status…</p>}
      {data && (
        <>
          <p className={styles.sectionNote}>
            {data.enabled ? "Publishing enabled" : "Publishing disabled"}
            {data.observedAt && (
              <>
                {" "}
                · Latest scan{" "}
                <time dateTime={data.observedAt}>
                  {formatTime(data.observedAt)}
                </time>
              </>
            )}
          </p>
          {data.error && <p className={styles.errorText}>{data.error}</p>}
          {!isPrice && (
            <p className={styles.sectionNote}>
              Stock balances and targets reflect the saved scan for the mapped
              Shopify location.
            </p>
          )}
          {!data.observedAt ? (
            <p>
              Run the {isPrice ? "price" : "stock"} preview to see product
              matches here.
            </p>
          ) : (
            <>
              <div
                className={styles.catalogControls}
                role="group"
                aria-label="Product results"
              >
                <button
                  type="button"
                  aria-pressed={!exceptions}
                  onClick={() =>
                    updateControls({ productFilter: "", productPage: "" })
                  }
                >
                  Matches ({data.matched})
                </button>
                <button
                  type="button"
                  aria-pressed={exceptions}
                  onClick={() =>
                    updateControls({
                      productFilter: "exceptions",
                      productPage: "",
                    })
                  }
                >
                  Exceptions ({skipped})
                </button>
              </div>
              {skipped > 0 && (
                <p className={styles.sectionNote}>
                  {Object.entries(issueLabels)
                    .flatMap(([issue, label]) => {
                      const count =
                        data.issueCounts[issue as keyof typeof issueLabels];
                      return count ? [`${label} (${count})`] : [];
                    })
                    .join(" · ")}
                </p>
              )}
              {data.rows.length ? (
                <div
                  className={styles.tableScroll}
                  role="region"
                  aria-label={isPrice ? "Product prices" : "Product inventory"}
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Allow keyboard users to scroll the table.
                  tabIndex={0}
                >
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th scope="col">Shopify product / SKU</th>
                        {!isPrice && <th scope="col">Odoo product</th>}
                        <th scope="col">
                          {isPrice ? "Shopify price" : "Shopify available"}
                        </th>
                        <th scope="col">
                          {isPrice ? "Odoo sales price" : "Odoo free stock"}
                        </th>
                        {!isPrice && <th scope="col">Shopify target</th>}
                        <th scope="col">Status</th>
                        {isPrice && <th scope="col">Last confirmed change</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {data.rows.map((row) => (
                        <tr key={row.variantId}>
                          <th scope="row">
                            {row.name ||
                              row.sku ||
                              row.variantId.split("/").pop()}
                            {row.name && (
                              <small className={styles.catalogDetail}>
                                {row.sku || "Missing SKU"}
                              </small>
                            )}
                          </th>
                          {!isPrice && <td>{row.odooName || "—"}</td>}
                          <td className={styles.number}>
                            {row.current ?? "—"}
                            {row.current !== null &&
                              row.currency &&
                              ` ${row.currency}`}
                          </td>
                          <td className={styles.number}>
                            {row.source ?? "—"}
                            {row.source !== null &&
                              row.currency &&
                              ` ${row.currency}`}
                          </td>
                          {!isPrice && (
                            <td className={styles.number}>
                              {row.target ?? "—"}
                            </td>
                          )}
                          <td>
                            {statusLabels[row.status] ?? row.status}
                            {row.error && (
                              <small className={styles.catalogDetail}>
                                {row.error}
                              </small>
                            )}
                          </td>
                          {isPrice && (
                            <td>
                              {row.lastChange ? (
                                <>
                                  {row.lastChange.previous} →{" "}
                                  {row.lastChange.target}{" "}
                                  {row.lastChange.currency}
                                  <time
                                    className={styles.catalogDetail}
                                    dateTime={row.lastChange.createdAt}
                                  >
                                    {formatTime(row.lastChange.createdAt)}
                                  </time>
                                </>
                              ) : (
                                "—"
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>
                  {search
                    ? "No variants match this search and filter."
                    : exceptions
                      ? "No excluded variants found."
                      : "No eligible variants found."}
                </p>
              )}
              {data.pages > 1 && (
                <div
                  className={styles.catalogControls}
                  aria-label="Product result pages"
                >
                  <button
                    type="button"
                    disabled={data.page <= 1}
                    onClick={() =>
                      updateControls({ productPage: String(data.page - 1) })
                    }
                  >
                    Previous
                  </button>
                  <span>
                    Page {data.page} of {data.pages}
                  </span>
                  <button
                    type="button"
                    disabled={data.page >= data.pages}
                    onClick={() =>
                      updateControls({ productPage: String(data.page + 1) })
                    }
                  >
                    Next
                  </button>
                </div>
              )}
              <Link to={isPrice ? priceHistoryUrl : inventoryHistoryUrl}>
                {isPrice
                  ? "View price update history"
                  : "View latest inventory writes"}
              </Link>
            </>
          )}
        </>
      )}
    </s-section>
  );
}

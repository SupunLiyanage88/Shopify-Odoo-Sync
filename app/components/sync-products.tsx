import { useEffect, useState } from "react";
import styles from "../styles/dashboard.module.css";
import SectionJump from "./section-jump";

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
}: {
  revision: string;
  formatTime: (value: string) => string;
}) {
  const [kind, setKind] = useState<"inventory" | "price">("inventory");
  const [exceptions, setExceptions] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ key: string; content: Results }>();
  const [error, setError] = useState(false);
  const key = `${kind}:${exceptions}:${page}:${revision}`;

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    async function refresh() {
      const params = new URLSearchParams(window.location.search);
      params.set("kind", kind);
      params.set("view", exceptions ? "exceptions" : "matched");
      params.set("page", String(page));
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 8000);
      try {
        const response = await fetch(`/app/sync-products?${params}`, {
          signal: controller.signal,
          cache: "no-store",
          headers: { Accept: "application/json" },
        });
        if (!response.ok) throw new Error("Product status unavailable");
        const content: Results = await response.json();
        if (!disposed) {
          setResult({ key, content });
          setError(false);
        }
      } catch {
        if (!disposed) setError(true);
      } finally {
        clearTimeout(timeout);
        if (!disposed) timer = setTimeout(tick, 15000);
      }
    }
    function tick() {
      if (document.visibilityState === "hidden")
        timer = setTimeout(tick, 15000);
      else void refresh();
    }
    tick();
    return () => {
      disposed = true;
      clearTimeout(timer);
      controller?.abort();
    };
  }, [key, kind, exceptions, page]);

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
          onClick={() => {
            setKind("inventory");
            setPage(1);
          }}
        >
          Inventory
        </button>
        <button
          type="button"
          aria-pressed={isPrice}
          onClick={() => {
            setKind("price");
            setPage(1);
          }}
        >
          Prices
        </button>
      </div>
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
              Inventory covers tracked variants stocked at the saved Shopify
              location. The worker calculates the target after checking
              commitments.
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
                  onClick={() => {
                    setExceptions(false);
                    setPage(1);
                  }}
                >
                  Matches ({data.matched})
                </button>
                <button
                  type="button"
                  aria-pressed={exceptions}
                  onClick={() => {
                    setExceptions(true);
                    setPage(1);
                  }}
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
                  {exceptions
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
                    onClick={() => setPage(data.page - 1)}
                  >
                    Previous
                  </button>
                  <span>
                    Page {data.page} of {data.pages}
                  </span>
                  <button
                    type="button"
                    disabled={data.page >= data.pages}
                    onClick={() => setPage(data.page + 1)}
                  >
                    Next
                  </button>
                </div>
              )}
              {isPrice && (
                <SectionJump
                  target="price-history"
                  className={styles.sectionLink}
                >
                  View price update history
                </SectionJump>
              )}
            </>
          )}
        </>
      )}
    </s-section>
  );
}

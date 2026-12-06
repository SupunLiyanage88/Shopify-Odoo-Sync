import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Link, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  assertShop,
  parseMapping,
  publicError,
  type Mapping,
  type PaidOrder,
  type PaidOrderInventory,
} from "../sync/jobs.server";
import { applySettingsAction } from "../sync/settings.server";
import styles from "../styles/dashboard.module.css";
import SectionJump from "../components/section-jump";
import SyncActivity from "../components/sync-activity";
import SyncProducts from "../components/sync-products";

const jobFields = {
  id: true,
  orderId: true,
  paidAt: true,
  status: true,
  deliveryName: true,
  error: true,
  lines: true,
  mapping: true,
  inventoryAfter: true,
} as const;

const jobLabels: Record<string, string> = {
  synced: "Synced",
  queued: "Queued",
  processing: "Processing",
  blocked: "Blocked",
  review: "Needs review",
  retry: "Retry scheduled",
  manual: "Handled manually",
};
const publishLabels: Record<string, string> = {
  synced: "Published",
  pending: "Pending",
  not_sent: "Unsent",
  uncertain: "Needs verification",
  conflict: "Rejected",
  blocked: "Blocked",
};

const historyPageSize = 25;

function HistoryLinks({
  links,
}: {
  links: { latest?: string; older?: string };
}) {
  return links.latest || links.older ? (
    <div className={styles.quickNav}>
      {links.latest && <Link to={links.latest}>Latest updates</Link>}
      {links.older && <Link to={links.older}>Older updates</Link>}
    </div>
  ) : null;
}

function formatTime(value: string) {
  return new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Colombo" });
}

export async function loader({ request }: LoaderFunctionArgs) {
  const started = performance.now();
  const { session } = await authenticate.admin(request);
  console.info("[dashboard] Authenticated", {
    elapsedMs: Math.round(performance.now() - started),
  });
  const shop = session.shop;
  assertShop(shop);
  const query = new URL(request.url).searchParams;
  const historyCursor = (
    key: string,
  ): { cursor?: { id: string }; skip?: number } => {
    const id = query.get(key);
    return id && /^[a-z0-9-]{1,50}$/i.test(id)
      ? { cursor: { id }, skip: 1 }
      : {};
  };
  const historyLinks = (
    key: string,
    section: string,
    rows: { id: string }[],
  ) => {
    const params = new URLSearchParams(query);
    const hasCursor = params.has(key);
    params.delete(key);
    const latest = hasCursor ? `?${params}#${section}` : undefined;
    if (rows.length > historyPageSize) {
      params.set(key, rows[historyPageSize - 1].id);
      return { latest, older: `?${params}#${section}` };
    }
    return { latest };
  };
  const settings = await db.syncSettings.upsert({
    where: { shop },
    create: { shop },
    update: {},
  });
  console.info("[dashboard] Settings loaded", {
    elapsedMs: Math.round(performance.now() - started),
  });
  console.info("[dashboard] Loading activity", {
    elapsedMs: Math.round(performance.now() - started),
  });
  const [recentJobs, unresolvedJobs, holds, publishes, pricePublishes] =
    await Promise.all([
      db.syncJob.findMany({
        where: { shop },
        orderBy: { paidAt: "desc" },
        take: 25,
        select: jobFields,
      }),
      db.syncJob.findMany({
        where: { shop, status: { notIn: ["synced", "manual"] } },
        orderBy: { paidAt: "desc" },
        select: jobFields,
      }),
      db.productReview.findMany({
        where: { shop, clearedAt: null },
        orderBy: { createdAt: "asc" },
        take: 100,
        select: { id: true, orderId: true, sku: true, reason: true },
      }),
      db.inventoryPublish.findMany({
        where: { shop },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: historyPageSize + 1,
        ...historyCursor("inventoryBefore"),
        select: {
          id: true,
          inventoryItemId: true,
          sku: true,
          locationId: true,
          createdAt: true,
          expected: true,
          target: true,
          status: true,
          error: true,
        },
      }),
      db.pricePublish.findMany({
        where: { shop },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: historyPageSize + 1,
        ...historyCursor("priceBefore"),
        select: {
          id: true,
          variantId: true,
          sku: true,
          previous: true,
          target: true,
          currency: true,
          status: true,
          error: true,
          createdAt: true,
        },
      }),
    ]);
  const unresolvedIds = new Set(unresolvedJobs.map((job) => job.id));
  const jobs = [
    ...unresolvedJobs,
    ...recentJobs.filter((job) => !unresolvedIds.has(job.id)),
  ].map(({ paidAt, lines, inventoryAfter, mapping, ...job }) => ({
    ...job,
    paidAt: paidAt.toISOString(),
    lines: lines as PaidOrder["lines"],
    inventoryAfter: inventoryAfter as PaidOrderInventory | null,
    locationId: (mapping as Mapping).locationId,
    warehouseId: (mapping as Mapping).warehouseId,
  }));
  console.info("[dashboard] Complete", {
    elapsedMs: Math.round(performance.now() - started),
  });
  return {
    shop,
    settings: {
      enabled: settings.enabled,
      publishing: settings.publishing,
      pricePublishing: settings.pricePublishing,
      pricePreviewAt: settings.pricePreviewAt?.toISOString(),
      priceUpdatedAt: settings.priceUpdatedAt?.toISOString(),
      priceError: settings.priceError,
      priceMatchCount: settings.priceMatchCount,
      priceMatchAt: settings.priceMatchAt?.toISOString(),
      checkedAt: settings.checkedAt?.toISOString(),
      previewAt: settings.previewAt?.toISOString(),
      inventoryMatchCount: settings.inventoryMatchCount,
      inventoryMatchAt: settings.inventoryMatchAt?.toISOString(),
      heartbeat: settings.heartbeat?.toISOString(),
      error: settings.error,
      mapping: settings.mapping ? parseMapping(settings.mapping) : null,
      warehouseName: settings.warehouseName,
      locationName: settings.locationName,
    },
    jobs,
    holds,
    inventoryHistory: historyLinks("inventoryBefore", "inventory", publishes),
    priceHistory: historyLinks("priceBefore", "price-history", pricePublishes),
    publishes: publishes.slice(0, historyPageSize).map((publish) => ({
      ...publish,
      createdAt: publish.createdAt.toISOString(),
    })),
    pricePublishes: pricePublishes.slice(0, historyPageSize).map((publish) => ({
      ...publish,
      createdAt: publish.createdAt.toISOString(),
    })),
    liveTestConfirmed: process.env.LIVE_TEST_CONFIRMED === "true",
    odooConfigured: Boolean(process.env.ODOO_URL && process.env.ODOO_API_KEY),
  };
}
export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  try {
    const result = await applySettingsAction(
      session.shop,
      await request.formData(),
    );
    return {
      ...result,
      preview: result.preview
        ?.filter((row) => !row.issue)
        .slice(0, historyPageSize),
      pricePreview: result.pricePreview
        ?.filter((row) => !row.issue)
        .slice(0, historyPageSize),
      error: false,
    };
  } catch (error) {
    return { message: publicError(error), error: true };
  }
}
export default function Index() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const preview =
    fetcher.data && "preview" in fetcher.data
      ? (fetcher.data.preview ?? [])
      : [];
  const pricePreview =
    fetcher.data && "pricePreview" in fetcher.data
      ? (fetcher.data.pricePreview ?? [])
      : [];
  const connections =
    fetcher.data && "warehouses" in fetcher.data ? fetcher.data : undefined;
  const warehouses = connections?.warehouses ?? [];
  const locations = connections?.locations ?? [];
  const revalidator = useRevalidator();
  const busy = fetcher.state !== "idle";
  const mapping = data.settings.mapping;
  const warehouseName = data.settings.warehouseName;
  const locationName = data.settings.locationName;
  const pendingIntent = busy ? fetcher.formData?.get("intent") : null;
  const canEnable = Boolean(
    mapping && data.settings.checkedAt && data.settings.previewAt,
  );
  const canPreviewPrices = Boolean(
    data.settings.enabled && mapping && data.settings.checkedAt,
  );

  // React 18 custom elements treat false boolean attributes as present; omit them.
  return (
    <s-page heading="Inventory sync" inlineSize="large">
      <s-button
        slot="secondary-actions"
        onClick={() => revalidator.revalidate()}
        disabled={busy || revalidator.state !== "idle" || undefined}
        loading={revalidator.state !== "idle" || undefined}
      >
        Refresh dashboard
      </s-button>
      <div className={styles.dashboard}>
        <header className={styles.intro}>
          <div>
            <p className={styles.eyebrow}>{data.shop}</p>
            <h2>Shopify ↔ Odoo</h2>
            <p>Track paid orders, stock, and prices across both systems.</p>
          </div>
          <SyncActivity enabled={data.settings.enabled} />
        </header>
        <nav className={styles.quickNav} aria-label="Sync sections">
          <SectionJump target="orders">Paid orders</SectionJump>
          <SectionJump target="inventory">Inventory updates</SectionJump>
          <SectionJump target="products">Product sync</SectionJump>
          <SectionJump target="prices">Price sync</SectionJump>
          <SectionJump target="price-history">Price history</SectionJump>
          <SectionJump target="corrections">
            Corrections{data.holds.length ? ` (${data.holds.length})` : ""}
          </SectionJump>
          <SectionJump target="setup">Sync settings</SectionJump>
        </nav>

        <s-section heading="Sync overview">
          <dl className={styles.metrics}>
            <div>
              <dt>Paid orders · Shopify → Odoo</dt>
              <dd>
                <span
                  className={
                    data.settings.enabled ? styles.successBadge : styles.badge
                  }
                >
                  {data.settings.enabled ? "Enabled" : "Disabled"}
                </span>
              </dd>
              <dd className={styles.metricDetail}>
                Record outgoing deliveries after payment.
              </dd>
            </div>
            <div>
              <dt>Inventory · Odoo → Shopify</dt>
              <dd>
                <span
                  className={
                    data.settings.publishing
                      ? styles.successBadge
                      : styles.badge
                  }
                >
                  {data.settings.publishing ? "Enabled" : "Disabled"}
                </span>
              </dd>
              <dd className={styles.metricDetail}>
                {data.settings.inventoryMatchCount == null
                  ? "Waiting for the first completed stock check."
                  : `${data.settings.inventoryMatchCount} variants eligible at the last stock check.`}
              </dd>
              {data.settings.inventoryMatchAt && (
                <dd className={styles.metricDetail}>
                  <time dateTime={data.settings.inventoryMatchAt}>
                    {formatTime(data.settings.inventoryMatchAt)}
                  </time>
                </dd>
              )}
            </div>
            <div>
              <dt>Prices · Odoo → Shopify</dt>
              <dd>
                <span
                  className={
                    data.settings.pricePublishing
                      ? styles.successBadge
                      : styles.badge
                  }
                >
                  {data.settings.pricePublishing ? "Enabled" : "Disabled"}
                </span>
              </dd>
              <dd className={styles.metricDetail}>
                {data.settings.priceMatchCount == null
                  ? "Waiting for the first completed price check."
                  : `${data.settings.priceMatchCount} variants eligible at the last price check.`}
              </dd>
              {data.settings.priceMatchAt && (
                <dd className={styles.metricDetail}>
                  <time dateTime={data.settings.priceMatchAt}>
                    {formatTime(data.settings.priceMatchAt)}
                  </time>
                </dd>
              )}
            </div>
            <div>
              <dt>Worker · Last heartbeat (Sri Lanka time)</dt>
              <dd className={styles.heartbeat}>
                {data.settings.heartbeat ? (
                  <time dateTime={data.settings.heartbeat}>
                    {formatTime(data.settings.heartbeat)}
                  </time>
                ) : (
                  "Not started yet"
                )}
              </dd>
              <dd className={styles.metricDetail}>Last recorded sync cycle.</dd>
            </div>
          </dl>
        </s-section>

        <SyncProducts
          revision={JSON.stringify([
            data.settings.inventoryMatchAt,
            data.settings.priceMatchAt,
            mapping,
            data.settings.publishing,
            data.settings.pricePublishing,
          ])}
          formatTime={formatTime}
        />

        {data.settings.error && (
          <p className={styles.error} role="alert">
            {data.settings.error}
          </p>
        )}
        {fetcher.data && (
          <p
            className={fetcher.data.error ? styles.error : styles.notice}
            role={fetcher.data.error ? "alert" : "status"}
          >
            {fetcher.data.message}
          </p>
        )}

        <s-section id="orders" heading="Recent paid orders">
          {!data.jobs.length && (
            <p className={styles.empty}>
              No paid orders processed since activation. New orders will appear
              here.
            </p>
          )}
          {data.jobs.length > 0 && (
            <p className={styles.sectionNote}>
              Open an order to see which products moved and the stock captured
              after delivery. Orders still in progress or needing attention
              appear first.
            </p>
          )}
          <ul className={styles.records}>
            {data.jobs.map((job, index) => (
              <li key={job.id} className={styles.record}>
                <div className={styles.rowHeading}>
                  <a
                    href={`https://${data.shop}/admin/orders/${job.orderId}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Order {job.orderId}
                    <span className={styles.srOnly}> (opens in a new tab)</span>
                  </a>
                  <span
                    className={
                      job.status === "synced"
                        ? styles.successBadge
                        : ["blocked", "review", "retry"].includes(job.status)
                          ? styles.warningBadge
                          : styles.badge
                    }
                  >
                    {jobLabels[job.status] ?? job.status}
                  </span>
                </div>
                <p className={styles.hint}>
                  Paid{" "}
                  <time dateTime={job.paidAt}>{formatTime(job.paidAt)}</time>
                  {job.deliveryName && ` · Odoo delivery ${job.deliveryName}`}
                </p>
                {job.error && <p className={styles.errorText}>{job.error}</p>}
                <details className={styles.orderDetails} open={index === 0}>
                  <summary>
                    {job.lines.length}{" "}
                    {job.lines.length === 1 ? "order line" : "order lines"} ·
                    Inventory details
                  </summary>
                  <div className={styles.detailBody}>
                    {job.inventoryAfter ? (
                      <p className={styles.hint}>
                        Captured{" "}
                        <time dateTime={job.inventoryAfter.capturedAt}>
                          {formatTime(job.inventoryAfter.capturedAt)}
                        </time>{" "}
                        (Sri Lanka time), after Odoo delivery and before any
                        Shopify publishing.
                      </p>
                    ) : (
                      <p className={styles.hint}>
                        No post-delivery stock snapshot available.
                      </p>
                    )}
                    <p className={styles.hint}>
                      Shopify{" "}
                      {locations.find(
                        (location) => location.id === job.locationId,
                      )?.name || `location #${job.locationId.split("/").pop()}`}
                      {" · "}
                      Odoo{" "}
                      {warehouses.find(
                        (warehouse) =>
                          warehouse.warehouseId === job.warehouseId,
                      )?.name || `warehouse #${job.warehouseId}`}
                    </p>
                    <ul className={styles.products}>
                      {job.lines.map((line, lineIndex) => {
                        const available =
                          job.inventoryAfter?.shopify[line.variantId];
                        const free = line.sku
                          ? job.inventoryAfter?.odoo[line.sku]
                          : undefined;
                        return (
                          <li key={lineIndex} className={styles.product}>
                            <div>
                              <strong>
                                {line.name ||
                                  line.sku ||
                                  (line.variantId
                                    ? `Variant #${line.variantId.split("/").pop()}`
                                    : "Order item")}
                              </strong>
                              <p className={styles.hint}>
                                {line.sku
                                  ? `SKU ${line.sku}`
                                  : "SKU unavailable"}
                              </p>
                            </div>
                            <dl className={styles.productBalances}>
                              <div>
                                <dt>Paid quantity</dt>
                                <dd>{line.quantity}</dd>
                              </div>
                              <div>
                                <dt>Odoo stock moved</dt>
                                <dd>
                                  {!line.inventoryTracked
                                    ? "Untracked"
                                    : job.status === "synced" &&
                                        job.deliveryName
                                      ? `−${line.quantity}`
                                      : "Unconfirmed"}
                                </dd>
                              </div>
                              <div>
                                <dt>Shopify available</dt>
                                <dd>
                                  {!line.inventoryTracked
                                    ? "Untracked"
                                    : Number.isSafeInteger(available)
                                      ? available
                                      : "Unavailable"}
                                </dd>
                              </div>
                              <div>
                                <dt>Odoo free stock</dt>
                                <dd>
                                  {!line.inventoryTracked
                                    ? "Untracked"
                                    : Number.isSafeInteger(free)
                                      ? free
                                      : "Unavailable"}
                                </dd>
                              </div>
                            </dl>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </details>
                {["blocked", "review", "retry"].includes(job.status) && (
                  <fetcher.Form method="post">
                    <input type="hidden" name="intent" value="retryJob" />
                    <input type="hidden" name="id" value={job.id} />
                    <s-button
                      type="submit"
                      disabled={busy || undefined}
                      loading={
                        (pendingIntent === "retryJob" &&
                          fetcher.formData?.get("id") === job.id) ||
                        undefined
                      }
                    >
                      Retry after correction
                    </s-button>
                  </fetcher.Form>
                )}
              </li>
            ))}
          </ul>
        </s-section>
        <s-section
          id="inventory"
          heading="Inventory update history · Odoo → Shopify"
        >
          {!data.publishes.length && (
            <p className={styles.empty}>
              No inventory writes yet. Equal balances are left unchanged.
            </p>
          )}
          <ul className={styles.inventoryRecords}>
            {data.publishes.map((p) => (
              <li key={p.id} className={styles.record}>
                <div className={styles.rowHeading}>
                  <strong>
                    {p.sku ||
                      `Shopify item #${p.inventoryItemId.split("/").pop()}`}
                  </strong>
                  <span
                    className={
                      p.status === "synced"
                        ? styles.successBadge
                        : styles.warningBadge
                    }
                  >
                    {publishLabels[p.status] ?? p.status}
                  </span>
                </div>
                <p className={styles.hint}>
                  {p.sku && `Item #${p.inventoryItemId.split("/").pop()} · `}
                  {locations.find((location) => location.id === p.locationId)
                    ?.name || `Location #${p.locationId.split("/").pop()}`}
                  {" · "}
                  <time dateTime={p.createdAt}>{formatTime(p.createdAt)}</time>
                </p>
                <dl className={styles.publishBalances}>
                  <div>
                    <dt>Previous available</dt>
                    <dd>{p.expected}</dd>
                  </div>
                  <div>
                    <dt>
                      {p.status === "synced"
                        ? "Published available"
                        : "Target available"}
                    </dt>
                    <dd>{p.target}</dd>
                  </div>
                </dl>
                {p.error && <p className={styles.errorText}>{p.error}</p>}
              </li>
            ))}
          </ul>
          <HistoryLinks links={data.inventoryHistory} />
        </s-section>

        <s-section
          id="price-history"
          heading="Price update history · Odoo → Shopify"
        >
          {!data.pricePublishes.length && (
            <p className={styles.empty}>No price updates recorded.</p>
          )}
          <ul className={styles.inventoryRecords}>
            {data.pricePublishes.map((p) => (
              <li key={p.id} className={styles.record}>
                <div className={styles.rowHeading}>
                  <strong>
                    {p.sku ||
                      `Shopify variant #${p.variantId.split("/").pop()}`}
                  </strong>
                  <span
                    className={
                      p.status === "synced"
                        ? styles.successBadge
                        : styles.warningBadge
                    }
                  >
                    {publishLabels[p.status] ?? p.status}
                  </span>
                </div>
                <p className={styles.hint}>
                  {p.sku && `Variant #${p.variantId.split("/").pop()} · `}
                  <time dateTime={p.createdAt}>{formatTime(p.createdAt)}</time>
                </p>
                <dl className={styles.publishBalances}>
                  <div>
                    <dt>Previous price</dt>
                    <dd>
                      {p.currency} {p.previous}
                    </dd>
                  </div>
                  <div>
                    <dt>
                      {p.status === "synced"
                        ? "Published price"
                        : "Target price"}
                    </dt>
                    <dd>
                      {p.currency} {p.target}
                    </dd>
                  </div>
                </dl>
                {p.error && <p className={styles.errorText}>{p.error}</p>}
              </li>
            ))}
          </ul>
          <HistoryLinks links={data.priceHistory} />
        </s-section>

        <s-section id="corrections" heading="Manual corrections">
          <div className={styles.stack}>
            <p className={styles.muted}>
              Handle refunds and cancellations in Odoo. Affected inventory
              publishing pauses until each correction is reviewed.
            </p>
            {!data.holds.length && (
              <p className={styles.empty}>No corrections awaiting review.</p>
            )}
            {data.holds.map((hold) => (
              <article key={hold.id} className={styles.review}>
                <div className={styles.rowHeading}>
                  <h3>{hold.sku || "All inventory (unmatched event)"}</h3>
                  <span className={styles.warningBadge}>Needs review</span>
                </div>
                <p className={styles.muted}>Order {hold.orderId}</p>
                <p>{hold.reason}</p>
                <fetcher.Form method="post" className={styles.stack}>
                  <input
                    type="hidden"
                    name="intent"
                    value="confirmManualCorrection"
                  />
                  <input type="hidden" name="id" value={hold.id} />
                  <label className={styles.checkbox}>
                    <input
                      type="checkbox"
                      name="acknowledge"
                      value="yes"
                      required
                      disabled={busy}
                    />
                    <span>
                      I checked and corrected the affected Odoo stock and
                      delivery.
                    </span>
                  </label>
                  <div>
                    <s-button
                      type="submit"
                      disabled={busy || undefined}
                      loading={
                        (pendingIntent === "confirmManualCorrection" &&
                          fetcher.formData?.get("id") === hold.id) ||
                        undefined
                      }
                    >
                      Confirm this correction
                    </s-button>
                  </div>
                </fetcher.Form>
              </article>
            ))}
          </div>
        </s-section>

        <div id="setup" className={styles.setup}>
          <s-section heading="1. Verify connections">
            <div className={styles.stack}>
              <p className={styles.muted}>
                Check access to both systems before choosing locations. Shopify
                SKUs must match Odoo Internal References.
              </p>
              {!data.odooConfigured && (
                <p className={styles.warning}>
                  Odoo is not configured. Ask your administrator to finish the
                  connection setup.
                </p>
              )}
              {data.settings.checkedAt && (
                <p className={styles.hint}>
                  Last verified{" "}
                  <time dateTime={data.settings.checkedAt}>
                    {formatTime(data.settings.checkedAt)}
                  </time>
                  .
                </p>
              )}
              <fetcher.Form method="post">
                <input type="hidden" name="intent" value="check" />
                <s-button
                  type="submit"
                  disabled={busy || !data.odooConfigured || undefined}
                  loading={pendingIntent === "check" || undefined}
                >
                  Test connections
                </s-button>
              </fetcher.Form>
            </div>
          </s-section>

          <s-section heading="2. Match locations">
            <div className={styles.stack}>
              <p className={styles.muted}>
                Choose one Odoo warehouse and one Shopify location.
              </p>
              <fetcher.Form
                method="post"
                className={styles.stack}
                key={`${mapping?.warehouseId || ""}:${mapping?.locationId || ""}`}
              >
                <input type="hidden" name="intent" value="saveMapping" />
                <div className={styles.fields}>
                  <div className={styles.field}>
                    <label htmlFor="warehouse">Odoo warehouse</label>
                    <select
                      id="warehouse"
                      name="warehouseId"
                      defaultValue={mapping?.warehouseId || ""}
                      required
                      disabled={
                        data.settings.enabled || busy || !warehouses.length
                      }
                    >
                      <option value="">Select a warehouse</option>
                      {!warehouses.length && mapping && (
                        <option value={mapping.warehouseId}>
                          {warehouseName ||
                            `Saved warehouse #${mapping.warehouseId}`}
                        </option>
                      )}
                      {warehouses.map((w) => (
                        <option key={w.warehouseId} value={w.warehouseId}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={styles.field}>
                    <label htmlFor="location">Shopify location</label>
                    <select
                      id="location"
                      name="locationId"
                      defaultValue={mapping?.locationId || ""}
                      required
                      disabled={
                        data.settings.enabled || busy || !locations.length
                      }
                    >
                      <option value="">Select a location</option>
                      {!locations.length && mapping && (
                        <option value={mapping.locationId}>
                          {locationName ||
                            `Saved location ${mapping.locationId}`}
                        </option>
                      )}
                      {locations.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <p className={styles.hint}>
                  {data.settings.enabled
                    ? "Disable sync before changing locations."
                    : "Test connections first to load available locations. Saving locations requires a new stock preview."}
                </p>
                <div>
                  <s-button
                    type="submit"
                    disabled={
                      data.settings.enabled ||
                      busy ||
                      !warehouses.length ||
                      !locations.length ||
                      undefined
                    }
                    loading={pendingIntent === "saveMapping" || undefined}
                  >
                    Save locations
                  </s-button>
                </div>
              </fetcher.Form>
            </div>
          </s-section>
        </div>

        <s-section heading="3. Review stock and activate">
          <div className={styles.stack}>
            <p className={styles.muted}>
              Available-to-sell stock is Odoo on-hand minus reservations.
              Outstanding unpaid Shopify commitments stay excluded when
              publishing.
            </p>
            <fetcher.Form method="post">
              <input type="hidden" name="intent" value="preview" />
              <s-button
                type="submit"
                disabled={!mapping || busy || undefined}
                loading={pendingIntent === "preview" || undefined}
              >
                Check SKU matches and preview stock
              </s-button>
            </fetcher.Form>
            {preview.length ? (
              <div
                className={styles.tableScroll}
                role="region"
                aria-label="Stock preview"
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Let keyboard users scroll the stock table.
                tabIndex={0}
              >
                <table className={styles.table}>
                  <caption>
                    Current balances before Shopify commitment adjustments
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">SKU</th>
                      <th scope="col">Shopify product</th>
                      <th scope="col">Odoo product</th>
                      <th scope="col">Shopify available</th>
                      <th scope="col">Odoo free stock</th>
                      <th scope="col">Matching status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview
                      .filter((row) => !row.issue)
                      .map((row) => (
                        <tr key={row.variantId}>
                          <th scope="row">{row.sku || "Missing SKU"}</th>
                          <td>{row.name || "—"}</td>
                          <td>{row.odooName || "—"}</td>
                          <td className={styles.number}>{row.shopify}</td>
                          <td className={styles.number}>{row.odoo ?? "—"}</td>
                          <td>
                            {row.error ? (
                              <span className={styles.errorText}>
                                {row.error}
                              </span>
                            ) : (
                              <span className={styles.successBadge}>Ready</span>
                            )}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className={styles.empty}>
                Save your locations, then preview stock to review SKU matches
                and initial balances.
              </p>
            )}
            <div className={styles.activation}>
              <fetcher.Form method="post" className={styles.stack}>
                <input type="hidden" name="intent" value="enable" />
                <fieldset
                  className={styles.options}
                  disabled={busy || !canEnable}
                >
                  <legend>Confirm your sync settings</legend>
                  <label className={styles.checkbox}>
                    <input
                      type="checkbox"
                      name="acknowledge"
                      value="yes"
                      required
                    />
                    <span>
                      I verified the initial balances, including historical
                      Shopify sales. I understand payment records an outgoing
                      Odoo delivery before shipment.
                    </span>
                  </label>
                  <label className={styles.checkbox}>
                    <input
                      type="checkbox"
                      name="publish"
                      value="yes"
                      disabled={!data.liveTestConfirmed}
                      defaultChecked={data.settings.publishing}
                    />
                    <span>Enable Odoo → Shopify inventory publishing</span>
                  </label>
                </fieldset>
                {!data.liveTestConfirmed && (
                  <p className={styles.hint}>
                    Publishing is locked until the approved live test is
                    confirmed by your administrator.
                  </p>
                )}
                {!canEnable && (
                  <p className={styles.hint}>
                    Verify connections, save locations, and review the stock
                    preview before enabling sync.
                  </p>
                )}
                <div>
                  <s-button
                    type="submit"
                    variant="primary"
                    disabled={!canEnable || busy || undefined}
                    loading={pendingIntent === "enable" || undefined}
                  >
                    Enable selected sync directions
                  </s-button>
                </div>
              </fetcher.Form>
              <div className={styles.pause}>
                <h3>Pause syncing</h3>
                <p className={styles.muted}>
                  Stop paid-order processing, inventory publishing, and price
                  sync.
                </p>
                <fetcher.Form method="post">
                  <input type="hidden" name="intent" value="disable" />
                  <s-button
                    type="submit"
                    tone="critical"
                    disabled={
                      busy ||
                      (!data.settings.enabled && !data.settings.publishing) ||
                      undefined
                    }
                    loading={pendingIntent === "disable" || undefined}
                  >
                    Disable all sync
                  </s-button>
                </fetcher.Form>
              </div>
            </div>
          </div>
        </s-section>

        <div id="prices">
          <s-section heading="Price sync · Odoo → Shopify">
            <div className={styles.stack}>
              <div>
                <span
                  className={
                    data.settings.pricePublishing
                      ? styles.successBadge
                      : styles.badge
                  }
                >
                  {data.settings.pricePublishing ? "Enabled" : "Disabled"}
                </span>
              </div>
              <p className={styles.muted}>
                Copy Odoo Sales Prices to Shopify variants with matching SKUs.
                Once enabled, Odoo prices replace manual Shopify base price
                edits.
              </p>
              {data.settings.priceUpdatedAt && (
                <p className={styles.muted}>
                  Last confirmed update{" "}
                  <time dateTime={data.settings.priceUpdatedAt}>
                    {formatTime(data.settings.priceUpdatedAt)}
                  </time>
                </p>
              )}
              {data.settings.priceError && (
                <p className={styles.errorText} role="alert">
                  {data.settings.priceError}
                </p>
              )}
              {!canPreviewPrices && (
                <p className={styles.hint}>
                  Set up and enable sync to preview prices.
                </p>
              )}
              <fetcher.Form method="post">
                <input type="hidden" name="intent" value="previewPrices" />
                <s-button
                  type="submit"
                  disabled={!canPreviewPrices || busy || undefined}
                  loading={pendingIntent === "previewPrices" || undefined}
                >
                  Preview price changes
                </s-button>
              </fetcher.Form>
              {pricePreview.length > 0 && (
                <div
                  className={styles.tableScroll}
                  role="region"
                  aria-label="Price preview"
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- Let keyboard users scroll the price table.
                  tabIndex={0}
                >
                  <table className={styles.table}>
                    <caption>
                      Shopify base prices in {pricePreview[0].currency}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">SKU</th>
                        <th scope="col">Current Shopify price</th>
                        <th scope="col">Proposed Shopify price</th>
                        <th scope="col">Matching status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pricePreview
                        .filter((row) => !row.issue)
                        .map((row) => (
                          <tr key={row.variantId}>
                            <th scope="row">{row.sku || "Missing SKU"}</th>
                            <td className={styles.number}>
                              {row.currentPrice}
                            </td>
                            <td className={styles.number}>
                              {row.targetPrice ?? "—"}
                            </td>
                            <td>
                              {row.error ? (
                                <span className={styles.errorText}>
                                  {row.error}
                                </span>
                              ) : (
                                "Ready"
                              )}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
              {data.settings.pricePublishing ? (
                <fetcher.Form method="post">
                  <input type="hidden" name="intent" value="disablePrices" />
                  <s-button
                    type="submit"
                    disabled={busy || undefined}
                    loading={pendingIntent === "disablePrices" || undefined}
                  >
                    Disable price sync
                  </s-button>
                </fetcher.Form>
              ) : (
                canPreviewPrices &&
                data.settings.pricePreviewAt && (
                  <fetcher.Form method="post" className={styles.stack}>
                    <input type="hidden" name="intent" value="enablePrices" />
                    <label className={styles.checkbox}>
                      <input
                        type="checkbox"
                        name="acknowledge"
                        value="yes"
                        required
                        disabled={busy}
                      />
                      <span>
                        I reviewed the preview and confirmed Odoo and Shopify
                        use the same tax-inclusive or tax-exclusive pricing.
                      </span>
                    </label>
                    <div>
                      <s-button
                        type="submit"
                        variant="primary"
                        disabled={busy || undefined}
                        loading={pendingIntent === "enablePrices" || undefined}
                      >
                        Enable price sync
                      </s-button>
                    </div>
                  </fetcher.Form>
                )
              )}
            </div>
          </s-section>
        </div>
      </div>
    </s-page>
  );
}
export const headers: HeadersFunction = (args) => boundary.headers(args);

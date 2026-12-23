import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { Link, useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useState } from "react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  assertShop,
  parseMapping,
  paidLines,
  publicError,
  type Mapping,
  type PaidOrderInventory,
} from "../sync/jobs.server";
import { applySettingsAction } from "../sync/settings.server";
import styles from "../styles/dashboard.module.css";
import { loadOverview, publishFailurePage } from "../sync/dashboard.server";
import SyncActivity from "../components/sync-activity";
import SyncProducts from "../components/sync-products";
import { productControls, revalidateDashboard } from "../dashboard-navigation";

export const shouldRevalidate = revalidateDashboard;

const jobFields = {
  id: true,
  orderId: true,
  paidAt: true,
  status: true,
  deliveryName: true,
  batchCount: true,
  autoCheck: true,
  nextAttempt: true,
  error: true,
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
  aligned: "Already aligned",
  synced: "Published",
  pending: "Pending",
  not_sent: "Unsent",
  uncertain: "Needs verification",
  conflict: "Rejected",
  blocked: "Blocked",
};

const historyPageSize = 25;

function InventoryError({ shop, message }: { shop: string; message: string }) {
  const order = /^Shopify order (\d+): paid-order deduction/.exec(message)?.[1];
  return (
    <p className={styles.errorText}>
      {message}
      {order && (
        <>
          {" "}
          <a
            href={`https://${shop}/admin/orders/${order}`}
            target="_blank"
            rel="noreferrer"
          >
            Open order in Shopify
          </a>
        </>
      )}
    </p>
  );
}

function HistoryLinks({
  links,
  label = "updates",
}: {
  links: { latest?: string; older?: string };
  label?: string;
}) {
  return links.latest || links.older ? (
    <div className={styles.quickNav}>
      {links.latest && <Link to={links.latest}>Latest {label}</Link>}
      {links.older && <Link to={links.older}>Older {label}</Link>}
    </div>
  ) : null;
}

function formatTime(value: string) {
  return new Date(value).toLocaleString("en-GB", { timeZone: "Asia/Colombo" });
}

const orderIssues = ["blocked", "review", "retry"];
const currentOrders = ["queued", "processing"];
const viewNames = ["overview", "products", "activity", "settings"] as const;
const activities = ["orders", "inventory", "prices", "corrections"] as const;
type View = (typeof viewNames)[number];
type Activity = (typeof activities)[number];

function dashboardUrl(
  query: URLSearchParams,
  view: View,
  activity?: Activity,
  issuesOnly = false,
  detail?: {
    order?: string;
    before?: string;
    sku?: string;
    productKind?: "inventory" | "price";
  },
) {
  const params = new URLSearchParams(query);
  for (const key of [
    "view",
    "activity",
    "filter",
    "before",
    "order",
    "inventoryBefore",
    "priceBefore",
    ...productControls,
  ])
    params.delete(key);
  if (view !== "overview") params.set("view", view);
  if (activity) params.set("activity", activity);
  if (issuesOnly) params.set("filter", "issues");
  if (detail?.before) params.set("before", detail.before);
  if (detail?.order) params.set("order", detail.order);
  if (detail?.sku) params.set("sku", detail.sku);
  if (detail?.productKind) params.set("productKind", detail.productKind);
  return `?${params}`;
}

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  assertShop(shop);
  const query = new URL(request.url).searchParams;
  const legacyActivity = query.has("inventoryBefore")
    ? "inventory"
    : query.has("priceBefore")
      ? "prices"
      : null;
  const view =
    viewNames.find((name) => name === query.get("view")) ??
    (legacyActivity ? "activity" : "overview");
  const activity =
    activities.find((name) => name === query.get("activity")) ??
    legacyActivity ??
    "orders";
  const issuesOnly = query.get("filter") === "issues";
  const cursor =
    query.get("before") ??
    (legacyActivity === "inventory"
      ? query.get("inventoryBefore")
      : query.get("priceBefore"));
  const before = cursor && /^[a-z0-9-]{1,80}$/i.test(cursor) ? cursor : null;
  const order = query.get("order");
  const orderId = order && /^[a-z0-9-]{1,80}$/i.test(order) ? order : null;
  const active = (name: Activity) => view === "activity" && activity === name;
  const orderBy = [{ createdAt: "desc" }, { id: "desc" }] as const;
  const orderScope = {
    shop,
    ...(issuesOnly && { status: { in: orderIssues } }),
  };
  const orderBoundary =
    active("orders") && before
      ? await db.syncJob.findUnique({
          where: { id: before, shop },
          select: { id: true, paidAt: true },
        })
      : null;
  const correctionBoundary =
    active("corrections") && before
      ? await db.productReview.findUnique({
          where: { id: before, shop },
          select: { id: true, createdAt: true },
        })
      : null;
  const skipBefore: { cursor?: { id: string }; skip?: number } = before
    ? { cursor: { id: before }, skip: 1 }
    : {};
  const historyLinks = (rows: { id: string }[]) => ({
    latest: before
      ? dashboardUrl(query, view, activity, issuesOnly)
      : undefined,
    older:
      rows.length > historyPageSize
        ? dashboardUrl(query, view, activity, issuesOnly, {
            before: rows[historyPageSize - 1].id,
          })
        : undefined,
  });

  const [
    settings,
    overview,
    orderPage,
    selectedOrder,
    holdPage,
    publishes,
    pricePublishes,
  ] = await Promise.all([
    db.syncSettings.upsert({ where: { shop }, create: { shop }, update: {} }),
    view === "overview" ? loadOverview(shop, orderIssues, currentOrders) : null,
    active("orders")
      ? db.syncJob.findMany({
          where: {
            ...orderScope,
            ...(orderBoundary && {
              OR: [
                { paidAt: { lt: orderBoundary.paidAt } },
                { paidAt: orderBoundary.paidAt, id: { lt: orderBoundary.id } },
              ],
            }),
          },
          orderBy: [{ paidAt: "desc" }, { id: "desc" }],
          take: historyPageSize + 1,
          select: jobFields,
        })
      : [],
    active("orders") && orderId
      ? db.syncJob.findFirst({
          where: { shop, id: orderId },
          select: {
            ...jobFields,
            lines: true,
            progress: true,
            deliveries: {
              orderBy: { batch: "asc" },
              select: {
                deliveryName: true,
                inventory: true,
                confirmedAt: true,
              },
            },
            mapping: true,
            inventoryAfter: true,
          },
        })
      : null,
    active("corrections")
      ? db.productReview.findMany({
          where: {
            shop,
            clearedAt: null,
            ...(correctionBoundary && {
              OR: [
                { createdAt: { gt: correctionBoundary.createdAt } },
                {
                  createdAt: correctionBoundary.createdAt,
                  id: { gt: correctionBoundary.id },
                },
              ],
            }),
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: historyPageSize + 1,
          select: { id: true, orderId: true, sku: true, reason: true },
        })
      : [],
    active("inventory")
      ? (async () => {
          const ids = issuesOnly
            ? await publishFailurePage(
                shop,
                "inventory",
                historyPageSize + 1,
                before,
              )
            : undefined;
          return db.inventoryPublish.findMany({
            where: { shop, ...(ids && { id: { in: ids } }) },
            orderBy: [...orderBy],
            ...(ids ? {} : skipBefore),
            take: historyPageSize + 1,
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
          });
        })()
      : [],
    active("prices")
      ? (async () => {
          const ids = issuesOnly
            ? await publishFailurePage(
                shop,
                "price",
                historyPageSize + 1,
                before,
              )
            : undefined;
          return db.pricePublish.findMany({
            where: { shop, ...(ids && { id: { in: ids } }) },
            orderBy: [...orderBy],
            ...(ids ? {} : skipBefore),
            take: historyPageSize + 1,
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
          });
        })()
      : [],
  ]);
  const jobs = orderPage.slice(0, historyPageSize);
  if (selectedOrder && !jobs.some((job) => job.id === selectedOrder.id)) {
    const { id, orderId, paidAt, status, deliveryName, error } = selectedOrder;
    jobs.unshift({
      id,
      orderId,
      paidAt,
      status,
      deliveryName,
      error,
      batchCount: selectedOrder.batchCount,
      autoCheck: selectedOrder.autoCheck,
      nextAttempt: selectedOrder.nextAttempt,
    });
  }
  const details = selectedOrder
    ? {
        id: selectedOrder.id,
        lines: paidLines(selectedOrder),
        deliveries: selectedOrder.deliveries.map((d) => ({
          ...d,
          confirmedAt: d.confirmedAt.toISOString(),
          inventory: d.inventory as PaidOrderInventory | null,
        })),
        inventoryAfter:
          selectedOrder.inventoryAfter as PaidOrderInventory | null,
        locationId: (selectedOrder.mapping as Mapping).locationId,
        warehouseId: (selectedOrder.mapping as Mapping).warehouseId,
      }
    : null;
  return {
    shop,
    view,
    activity,
    issuesOnly,
    before,
    workerDelayed: Boolean(
      settings.enabled &&
      settings.heartbeat &&
      Date.now() - settings.heartbeat.getTime() >
        (process.env.CLOUDFLARE_CONNECTOR === "true" ? 12 : 5) * 60_000,
    ),
    query: query.toString(),
    overview,
    details,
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
    jobs: jobs.map((job) => ({
      ...job,
      paidAt: job.paidAt.toISOString(),
      nextAttempt: job.nextAttempt.toISOString(),
    })),
    holds: holdPage.slice(0, historyPageSize),
    orderHistory: historyLinks(orderPage),
    correctionHistory: historyLinks(holdPage),
    inventoryHistory: historyLinks(publishes),
    priceHistory: historyLinks(pricePublishes),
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
function SyncSummary({
  label,
  enabled,
  issues,
  workerIssue = false,
  delayed,
  checked,
  lastSuccess,
  successLabel,
  detail,
}: {
  label: string;
  enabled: boolean;
  issues: boolean;
  workerIssue?: boolean;
  delayed: boolean;
  checked: boolean;
  lastSuccess?: string;
  successLabel: string;
  detail: string;
}) {
  const status = issues
    ? "Needs review"
    : !enabled
      ? "Off"
      : workerIssue
        ? "Worker issue"
        : delayed
          ? "Delayed"
          : checked
            ? "Healthy"
            : "Waiting";
  const badge =
    issues || (enabled && (delayed || workerIssue))
      ? styles.warningBadge
      : status === "Healthy"
        ? styles.successBadge
        : styles.badge;
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <span className={badge}>{status}</span>
      </dd>
      <dd className={styles.metricDetail}>{detail}</dd>
      <dd className={styles.metricDetail}>
        {successLabel}{" "}
        {lastSuccess ? (
          <time dateTime={lastSuccess}>{formatTime(lastSuccess)}</time>
        ) : (
          "not recorded"
        )}
      </dd>
    </div>
  );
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
  const [refreshVersion, setRefreshVersion] = useState(0);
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

  const query = new URLSearchParams(data.query);
  const href = (view: View, activity?: Activity, issuesOnly = false) =>
    dashboardUrl(query, view, activity, issuesOnly);
  const issueLinks = [
    {
      label: "Paid orders need review",
      count: data.overview?.orders,
      activity: "orders",
    },
    {
      label: "Manual corrections",
      count: data.overview?.corrections,
      activity: "corrections",
    },
    {
      label: "Inventory writes need review",
      count: data.overview?.inventory,
      activity: "inventory",
    },
    {
      label: "Price writes need review",
      count: data.overview?.prices,
      activity: "prices",
    },
  ] as const;

  // React 18 custom elements treat false boolean attributes as present; omit them.
  return (
    <s-page heading="Shopify–Odoo sync" inlineSize="large">
      <s-button
        slot="secondary-actions"
        onClick={() => {
          if (data.view === "products") setRefreshVersion((value) => value + 1);
          revalidator.revalidate();
        }}
        disabled={busy || revalidator.state !== "idle" || undefined}
        loading={revalidator.state !== "idle" || undefined}
      >
        Refresh dashboard
      </s-button>
      <div className={styles.dashboard}>
        <nav className={styles.quickNav} aria-label="Dashboard views">
          {viewNames.map((view) => (
            <Link
              key={view}
              to={href(view)}
              aria-current={data.view === view ? "page" : undefined}
            >
              {
                {
                  overview: "Overview",
                  products: "Products",
                  activity: "Activity",
                  settings: "Settings",
                }[view]
              }
            </Link>
          ))}
        </nav>
        {data.overview && (
          <>
            <header className={styles.intro}>
              <div>
                <h2>Sync overview</h2>
                <p>
                  {data.settings.heartbeat ? (
                    <>
                      Last worker check{" "}
                      <time dateTime={data.settings.heartbeat}>
                        {formatTime(data.settings.heartbeat)}
                      </time>{" "}
                      (Sri Lanka time)
                    </>
                  ) : (
                    "Waiting for the first worker check."
                  )}
                </p>
              </div>
              <SyncActivity enabled={data.settings.enabled} />
            </header>

            <s-section heading="Needs attention">
              <div className={styles.stack}>
                {!data.settings.enabled && (
                  <p>
                    Sync is turned off.{" "}
                    <Link to={href("settings")}>Open sync settings</Link>
                  </p>
                )}
                {data.workerDelayed && (
                  <p className={styles.errorText}>
                    The worker has missed its recent scheduled checks.
                  </p>
                )}
                {data.settings.error && (
                  <p className={styles.errorText}>{data.settings.error}</p>
                )}
                {data.settings.priceError && (
                  <p className={styles.errorText}>{data.settings.priceError}</p>
                )}
                {issueLinks.some(({ count }) => count) ? (
                  <ul className={styles.attentionList}>
                    {issueLinks
                      .filter(({ count }) => count)
                      .map(({ label, count, activity }) => (
                        <li key={activity}>
                          <Link
                            to={href(
                              "activity",
                              activity,
                              activity !== "corrections",
                            )}
                          >
                            <strong>{count}</strong> {label}
                          </Link>
                        </li>
                      ))}
                  </ul>
                ) : (
                  !data.workerDelayed &&
                  !data.settings.error &&
                  !data.settings.priceError && (
                    <p>No sync issues need attention.</p>
                  )
                )}
              </div>
            </s-section>

            <s-section heading="Sync directions">
              <dl className={styles.metrics}>
                <SyncSummary
                  label="Paid orders · Shopify → Odoo"
                  enabled={data.settings.enabled}
                  issues={Boolean(data.overview.orders)}
                  workerIssue={Boolean(data.settings.error)}
                  delayed={data.workerDelayed}
                  checked={Boolean(data.settings.heartbeat)}
                  lastSuccess={data.overview.lastOrder}
                  successLabel="Last order synced"
                  detail={`${data.overview.pending} pending`}
                />
                <SyncSummary
                  label="Inventory · Odoo → Shopify"
                  enabled={data.settings.enabled && data.settings.publishing}
                  issues={Boolean(
                    data.overview.inventory || data.overview.corrections,
                  )}
                  workerIssue={Boolean(data.settings.error)}
                  delayed={data.workerDelayed}
                  checked={Boolean(data.settings.inventoryMatchAt)}
                  lastSuccess={data.overview.lastInventory}
                  successLabel="Last stock update"
                  detail={
                    data.settings.inventoryMatchCount == null
                      ? "No stock scan yet"
                      : `${data.settings.inventoryMatchCount} matched variants`
                  }
                />
                <SyncSummary
                  label="Prices · Odoo → Shopify"
                  enabled={
                    data.settings.enabled && data.settings.pricePublishing
                  }
                  issues={Boolean(
                    data.overview.prices || data.settings.priceError,
                  )}
                  delayed={data.workerDelayed}
                  checked={Boolean(data.settings.priceMatchAt)}
                  lastSuccess={data.overview.lastPrice}
                  successLabel="Last price update"
                  detail={
                    data.settings.priceMatchCount == null
                      ? "No price scan yet"
                      : `${data.settings.priceMatchCount} matched variants`
                  }
                />
              </dl>
            </s-section>
          </>
        )}

        {data.view === "products" && (
          <SyncProducts
            revision={JSON.stringify([
              data.settings.inventoryMatchAt,
              data.settings.priceMatchAt,
              mapping,
              data.settings.publishing,
              data.settings.pricePublishing,
              refreshVersion,
            ])}
            formatTime={formatTime}
            inventoryHistoryUrl={href("activity", "inventory")}
            priceHistoryUrl={href("activity", "prices")}
          />
        )}

        {data.view === "activity" && (
          <div className={styles.stack}>
            <nav className={styles.quickNav} aria-label="Activity types">
              {activities.map((activity) => (
                <Link
                  key={activity}
                  to={href("activity", activity)}
                  aria-current={data.activity === activity ? "page" : undefined}
                >
                  {
                    {
                      orders: "Paid orders",
                      inventory: "Inventory updates",
                      prices: "Price updates",
                      corrections: "Corrections",
                    }[activity]
                  }
                </Link>
              ))}
            </nav>
            {data.activity !== "corrections" && (
              <nav className={styles.quickNav} aria-label="Activity filter">
                <Link
                  to={href("activity", data.activity)}
                  aria-current={!data.issuesOnly ? "page" : undefined}
                >
                  All activity
                </Link>
                <Link
                  to={href("activity", data.activity, true)}
                  aria-current={data.issuesOnly ? "page" : undefined}
                >
                  Needs review
                </Link>
              </nav>
            )}
          </div>
        )}

        {fetcher.data && (
          <p
            className={fetcher.data.error ? styles.error : styles.notice}
            role={fetcher.data.error ? "alert" : "status"}
          >
            {fetcher.data.message}
          </p>
        )}

        {data.view === "activity" && data.activity === "orders" && (
          <s-section id="orders" heading="Paid order activity">
            {!data.jobs.length && (
              <p className={styles.empty}>
                {data.issuesOnly
                  ? "No paid orders need review."
                  : "No paid orders recorded yet."}
              </p>
            )}
            {data.jobs.length > 0 && (
              <p className={styles.sectionNote}>
                Open inventory details to see which products moved and the stock
                captured after delivery.
              </p>
            )}
            <ul className={styles.records}>
              {data.jobs.map((job) => {
                const details =
                  data.details?.id === job.id ? data.details : null;
                return (
                  <li key={job.id} className={styles.record}>
                    <div className={styles.rowHeading}>
                      <a
                        href={`https://${data.shop}/admin/orders/${job.orderId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Order {job.orderId}
                        <span className={styles.srOnly}>
                          {" "}
                          (opens in a new tab)
                        </span>
                      </a>
                      <span
                        className={
                          job.status === "synced"
                            ? styles.successBadge
                            : orderIssues.includes(job.status)
                              ? styles.warningBadge
                              : styles.badge
                        }
                      >
                        {job.status === "blocked" && job.batchCount > 0
                          ? "Partially synced"
                          : (jobLabels[job.status] ?? job.status)}
                      </span>
                    </div>
                    <p className={styles.hint}>
                      Paid{" "}
                      <time dateTime={job.paidAt}>
                        {formatTime(job.paidAt)}
                      </time>
                      {job.batchCount > 0 &&
                        ` · ${job.batchCount} confirmed Odoo ${job.batchCount === 1 ? "delivery" : "deliveries"}`}
                      {job.deliveryName &&
                        ` · Odoo delivery ${job.deliveryName}`}
                    </p>
                    {job.autoCheck && job.status === "blocked" && (
                      <p className={styles.hint}>
                        Next automatic check from {formatTime(job.nextAttempt)}
                      </p>
                    )}
                    {job.error && (
                      <p className={styles.errorText}>{job.error}</p>
                    )}
                    <Link
                      to={dashboardUrl(
                        query,
                        "activity",
                        "orders",
                        data.issuesOnly,
                        {
                          before: data.before ?? undefined,
                          order: details ? undefined : job.id,
                        },
                      )}
                      preventScrollReset
                      aria-expanded={Boolean(details)}
                    >
                      {details
                        ? "Hide inventory details"
                        : "View inventory details"}
                    </Link>
                    {details && (
                      <div className={styles.detailBody}>
                        {details.deliveries.length ? (
                          details.deliveries.map((delivery) => (
                            <p
                              key={delivery.deliveryName}
                              className={styles.hint}
                            >
                              {delivery.deliveryName} ·{" "}
                              {delivery.inventory
                                ? "Stock captured " +
                                  formatTime(delivery.inventory.capturedAt)
                                : "Confirmed " +
                                  formatTime(delivery.confirmedAt) +
                                  " · No snapshot"}{" "}
                              (Sri Lanka time)
                            </p>
                          ))
                        ) : details.inventoryAfter ? (
                          <p className={styles.hint}>
                            Captured{" "}
                            <time dateTime={details.inventoryAfter.capturedAt}>
                              {formatTime(details.inventoryAfter.capturedAt)}
                            </time>{" "}
                            (Sri Lanka time), after the latest Odoo delivery and
                            before any Shopify publishing.
                          </p>
                        ) : (
                          <p className={styles.hint}>
                            No post-delivery stock snapshot available.
                          </p>
                        )}
                        <p className={styles.hint}>
                          Shopify{" "}
                          {locations.find(
                            (location) => location.id === details.locationId,
                          )?.name ||
                            `location #${details.locationId.split("/").pop()}`}
                          {" · "}
                          Odoo{" "}
                          {warehouses.find(
                            (warehouse) =>
                              warehouse.warehouseId === details.warehouseId,
                          )?.name || `warehouse #${details.warehouseId}`}
                        </p>
                        <ul className={styles.products}>
                          {details.lines.map((line, lineIndex) => {
                            const snapshot = details.deliveries.length
                              ? details.deliveries.find(
                                  (d) =>
                                    d.deliveryName === line.completedDelivery,
                                )?.inventory
                              : details.inventoryAfter;
                            const available = snapshot?.shopify[line.variantId];
                            const free = line.sku
                              ? snapshot?.odoo[line.sku]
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
                                    {line.completedDelivery &&
                                      ` · ${line.completedDelivery}`}
                                  </p>
                                  {line.issue && (
                                    <p className={styles.errorText}>
                                      {line.issue}
                                    </p>
                                  )}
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
                                        : line.manual
                                          ? "Handled manually"
                                          : line.completedDelivery ||
                                              (job.status === "synced" &&
                                                job.deliveryName)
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
                    )}
                    {orderIssues.includes(job.status) && (
                      <fetcher.Form method="post">
                        <input type="hidden" name="intent" value="retryJob" />
                        <input type="hidden" name="id" value={job.id} />
                        {job.status !== "retry" && (
                          <label className={styles.checkbox}>
                            <input
                              type="checkbox"
                              name="approveSkuChange"
                              value="yes"
                            />
                            I verified any changed Shopify SKUs against Odoo.
                          </label>
                        )}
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
                );
              })}
            </ul>
            <HistoryLinks links={data.orderHistory} label="orders" />
          </s-section>
        )}
        {data.view === "activity" && data.activity === "inventory" && (
          <s-section
            id="inventory"
            heading="Inventory update history · Odoo → Shopify"
          >
            {!data.publishes.length && (
              <p className={styles.empty}>
                {data.issuesOnly
                  ? "No latest inventory writes need review."
                  : "No inventory updates recorded."}
              </p>
            )}
            <ul className={styles.inventoryRecords}>
              {data.publishes.map((p) => (
                <li key={p.id} className={styles.record}>
                  <div className={styles.rowHeading}>
                    <strong>
                      {p.sku ? (
                        <Link
                          to={dashboardUrl(
                            query,
                            "products",
                            undefined,
                            false,
                            { sku: p.sku },
                          )}
                        >
                          {p.sku}
                        </Link>
                      ) : (
                        `Shopify item #${p.inventoryItemId.split("/").pop()}`
                      )}
                    </strong>
                    <span
                      className={
                        p.status === "synced" || p.status === "aligned"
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
                    <time dateTime={p.createdAt}>
                      {formatTime(p.createdAt)}
                    </time>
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
                      <dd>
                        {p.status === "blocked" ? "Not published" : p.target}
                      </dd>
                    </div>
                  </dl>
                  {p.error && (
                    <InventoryError shop={data.shop} message={p.error} />
                  )}
                </li>
              ))}
            </ul>
            <HistoryLinks links={data.inventoryHistory} />
          </s-section>
        )}

        {data.view === "activity" && data.activity === "prices" && (
          <s-section
            id="price-history"
            heading="Price update history · Odoo → Shopify"
          >
            {!data.pricePublishes.length && (
              <p className={styles.empty}>
                {data.issuesOnly
                  ? "No latest price writes need review."
                  : "No price updates recorded."}
              </p>
            )}
            <ul className={styles.inventoryRecords}>
              {data.pricePublishes.map((p) => (
                <li key={p.id} className={styles.record}>
                  <div className={styles.rowHeading}>
                    <strong>
                      {p.sku ? (
                        <Link
                          to={dashboardUrl(
                            query,
                            "products",
                            undefined,
                            false,
                            { sku: p.sku, productKind: "price" },
                          )}
                        >
                          {p.sku}
                        </Link>
                      ) : (
                        `Shopify variant #${p.variantId.split("/").pop()}`
                      )}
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
                    <time dateTime={p.createdAt}>
                      {formatTime(p.createdAt)}
                    </time>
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
        )}

        {data.view === "activity" && data.activity === "corrections" && (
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
                      <input type="checkbox" name="wholeOrder" value="yes" />
                      For an uncertain delivery or order-wide correction, I
                      reconciled every remaining item in Odoo.
                    </label>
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
            <HistoryLinks links={data.correctionHistory} label="corrections" />
          </s-section>
        )}

        {data.view === "settings" && (
          <>
            <div id="setup" className={styles.setup}>
              <s-section heading="1. Verify connections">
                <div className={styles.stack}>
                  <p className={styles.muted}>
                    Check access to both systems before choosing locations.
                    Shopify SKUs must match Odoo Internal References.
                  </p>
                  {!data.odooConfigured && (
                    <p className={styles.warning}>
                      Odoo is not configured. Ask your administrator to finish
                      the connection setup.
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
                        : "Test connections to load locations. Existing orders in the queue keep their original warehouse and Shopify location. Preview stock again after saving."}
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
                              <td className={styles.number}>
                                {row.odoo ?? "—"}
                              </td>
                              <td>
                                {row.error ? (
                                  <span className={styles.errorText}>
                                    {row.error}
                                  </span>
                                ) : (
                                  <span className={styles.successBadge}>
                                    Ready
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className={styles.empty}>
                    Save your locations, then preview stock to review SKU
                    matches and initial balances.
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
                          Shopify sales. I understand payment records an
                          outgoing Odoo delivery before shipment.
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
                      Stop paid-order processing, inventory publishing, and
                      price sync.
                    </p>
                    <fetcher.Form method="post">
                      <input type="hidden" name="intent" value="disable" />
                      <s-button
                        type="submit"
                        tone="critical"
                        disabled={
                          busy ||
                          (!data.settings.enabled &&
                            !data.settings.publishing) ||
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
                    Copy Odoo Sales Prices to Shopify variants with matching
                    SKUs. Once enabled, Odoo prices replace manual Shopify base
                    price edits.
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
                      <input
                        type="hidden"
                        name="intent"
                        value="disablePrices"
                      />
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
                        <input
                          type="hidden"
                          name="intent"
                          value="enablePrices"
                        />
                        <label className={styles.checkbox}>
                          <input
                            type="checkbox"
                            name="acknowledge"
                            value="yes"
                            required
                            disabled={busy}
                          />
                          <span>
                            I reviewed the preview and confirmed Odoo and
                            Shopify use the same tax-inclusive or tax-exclusive
                            pricing.
                          </span>
                        </label>
                        <div>
                          <s-button
                            type="submit"
                            variant="primary"
                            disabled={busy || undefined}
                            loading={
                              pendingIntent === "enablePrices" || undefined
                            }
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
          </>
        )}
      </div>
    </s-page>
  );
}
export const headers: HeadersFunction = (args) => boundary.headers(args);

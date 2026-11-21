import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { assertShop, parseMapping, publicError } from "../sync/jobs.server";
import { checkOdooConnection, type Warehouse } from "../sync/odoo.server";
import { inventoryPreview, loadLocations } from "../sync/shopify.server";
import { applySettingsAction } from "../sync/settings.server";
import styles from "../styles/dashboard.module.css";
import SyncActivity from "../components/sync-activity";

export async function loader({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  assertShop(shop);
  const settings = await db.syncSettings.upsert({
    where: { shop },
    create: { shop },
    update: {},
  });
  let warehouses: Warehouse[] = [],
    locations: { id: string; name: string; isActive: boolean }[] = [],
    preview: Awaited<ReturnType<typeof inventoryPreview>> = [],
    connectionError: string | null = null;
  try {
    if (settings.checkedAt) {
      warehouses = await checkOdooConnection();
      locations = await loadLocations(shop);
    }
    if (settings.previewAt && settings.mapping)
      preview = await inventoryPreview(shop);
  } catch (error) {
    connectionError = publicError(error);
  }
  const recentJobs = await db.syncJob.findMany({
    where: { shop },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: {
      id: true,
      orderId: true,
      status: true,
      deliveryName: true,
      error: true,
    },
  });
  const unresolvedJobs = await db.syncJob.findMany({
    where: { shop, status: { notIn: ["synced", "manual"] } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      orderId: true,
      status: true,
      deliveryName: true,
      error: true,
    },
  });
  const jobs = [
    ...unresolvedJobs,
    ...recentJobs.filter((j) => !unresolvedJobs.some((u) => u.id === j.id)),
  ];
  const holds = await db.productReview.findMany({
    where: { shop, clearedAt: null },
    orderBy: { createdAt: "asc" },
    take: 100,
    select: { id: true, orderId: true, sku: true, reason: true },
  });
  const publishes = await db.inventoryPublish.findMany({
    where: { shop },
    orderBy: { createdAt: "desc" },
    take: 25,
    select: {
      id: true,
      inventoryItemId: true,
      expected: true,
      target: true,
      status: true,
      error: true,
    },
  });
  return {
    shop,
    settings: {
      enabled: settings.enabled,
      publishing: settings.publishing,
      checkedAt: settings.checkedAt?.toISOString(),
      previewAt: settings.previewAt?.toISOString(),
      heartbeat: settings.heartbeat?.toISOString(),
      error: settings.error,
      mapping: settings.mapping ? parseMapping(settings.mapping) : null,
    },
    warehouses,
    locations,
    preview,
    connectionError,
    jobs,
    holds,
    publishes,
    liveTestConfirmed: process.env.LIVE_TEST_CONFIRMED === "true",
    odooConfigured: Boolean(process.env.ODOO_URL && process.env.ODOO_API_KEY),
  };
}
export async function action({ request }: ActionFunctionArgs) {
  const { session } = await authenticate.admin(request);
  try {
    return {
      ...(await applySettingsAction(session.shop, await request.formData())),
      error: false,
    };
  } catch (error) {
    return { message: publicError(error), error: true };
  }
}
export default function Index() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const revalidator = useRevalidator();
  const busy = fetcher.state !== "idle";
  const mapping = data.settings.mapping;
  const pendingIntent = busy ? fetcher.formData?.get("intent") : null;
  const canEnable = Boolean(
    mapping && data.settings.checkedAt && data.settings.previewAt,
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
        Refresh status
      </s-button>
      <div className={styles.dashboard}>
        <header className={styles.intro}>
          <div>
            <p className={styles.eyebrow}>Shopify ↔ Odoo</p>
            <h2>Your inventory, connected.</h2>
            <p className={styles.muted}>
              {data.shop} · Odoo 19 Online · One warehouse
            </p>
          </div>
          <a className={styles.jumpLink} href="#activity">
            View recent activity ↓
          </a>
        </header>

        <s-section heading="Sync overview">
          <SyncActivity />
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
                Publish available-to-sell stock.
              </dd>
            </div>
            <div>
              <dt>Worker · Last heartbeat (Sri Lanka time)</dt>
              <dd className={styles.heartbeat}>
                {data.settings.heartbeat ? (
                  <time dateTime={data.settings.heartbeat}>
                    {new Date(data.settings.heartbeat).toLocaleString("en-GB", {
                      timeZone: "Asia/Colombo",
                    })}
                  </time>
                ) : (
                  "Not started yet"
                )}
              </dd>
              <dd className={styles.metricDetail}>
                Refresh status to see the latest heartbeat.
              </dd>
            </div>
          </dl>
        </s-section>

        {data.settings.error && (
          <p className={styles.error} role="alert">
            {data.settings.error}
          </p>
        )}
        {data.connectionError && (
          <p className={styles.error} role="alert">
            {data.connectionError}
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

        <div className={styles.setup}>
          <s-section heading="1. Verify connections">
            <div className={styles.stack}>
              <p className={styles.muted}>
                Connect your store and Odoo, then choose where inventory should
                sync. Match Shopify SKUs to existing Odoo Internal References;
                products are never created.
              </p>
              {!data.odooConfigured && (
                <p className={styles.warning}>
                  Odoo is not configured. Ask your administrator to finish the
                  connection setup.
                </p>
              )}
              {data.settings.checkedAt && (
                <p className={styles.hint}>
                  Connections were verified. Test again to check current access.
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
                        data.settings.enabled || busy || !data.warehouses.length
                      }
                    >
                      <option value="">Select a warehouse</option>
                      {data.warehouses.map((w) => (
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
                        data.settings.enabled || busy || !data.locations.length
                      }
                    >
                      <option value="">Select a location</option>
                      {data.locations.map((l) => (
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
                      !data.warehouses.length ||
                      !data.locations.length ||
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
            {data.preview.length ? (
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
                      <th scope="col">Shopify available</th>
                      <th scope="col">Odoo free stock</th>
                      <th scope="col">Matching status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.preview.map((row) => (
                      <tr key={row.variantId}>
                        <th scope="row">{row.sku || "Missing SKU"}</th>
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
                  Stop paid-order processing and inventory publishing in both
                  directions.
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
                    Disable both directions
                  </s-button>
                </fetcher.Form>
              </div>
            </div>
          </div>
        </s-section>

        <s-section heading="Manual corrections">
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

        <div id="activity" className={styles.activity}>
          <s-section heading="Recent paid orders">
            {!data.jobs.length && (
              <p className={styles.empty}>
                No paid orders processed since activation. New orders will
                appear here.
              </p>
            )}
            <ul className={styles.records}>
              {data.jobs.map((job) => (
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
                          : styles.badge
                      }
                    >
                      {job.status}
                    </span>
                  </div>
                  {job.deliveryName && (
                    <p className={styles.muted}>Delivery {job.deliveryName}</p>
                  )}
                  {job.error && <p className={styles.errorText}>{job.error}</p>}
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
          <s-section heading="Recent inventory updates">
            {!data.publishes.length && (
              <p className={styles.empty}>
                No inventory writes yet. Equal balances are left unchanged.
              </p>
            )}
            <ul className={styles.records}>
              {data.publishes.map((p) => (
                <li key={p.id} className={styles.record}>
                  <div className={styles.rowHeading}>
                    <strong>Item {p.inventoryItemId.split("/").pop()}</strong>
                    <span className={styles.badge}>{p.status}</span>
                  </div>
                  <p className={styles.balance}>
                    {p.expected} <span aria-label="changed to">→</span>{" "}
                    {p.target}
                  </p>
                  {p.error && <p className={styles.errorText}>{p.error}</p>}
                </li>
              ))}
            </ul>
          </s-section>
        </div>
        <p className={styles.footer}>
          Only existing products are synced. Review stock changes in both
          systems before activation.
        </p>
      </div>
    </s-page>
  );
}
export const headers: HeadersFunction = (args) => boundary.headers(args);

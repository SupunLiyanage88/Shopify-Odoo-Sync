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
      deliveryId: true,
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
      deliveryId: true,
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
  const busy = fetcher.state !== "idle",
    mapping = data.settings.mapping;
  return (
    <s-page heading="Inventory sync">
      <s-button
        slot="primary-action"
        onClick={() => revalidator.revalidate()}
        disabled={revalidator.state !== "idle"}
      >
        Refresh status
      </s-button>
      <s-section heading="Shopify ↔ Odoo">
        <s-paragraph>{data.shop} · Odoo 19 Online · one warehouse</s-paragraph>
        <s-paragraph>
          Paid orders:{" "}
          <strong>{data.settings.enabled ? "Enabled" : "Disabled"}</strong> ·
          Inventory publishing:{" "}
          <strong>{data.settings.publishing ? "Enabled" : "Disabled"}</strong>
        </s-paragraph>
        <s-paragraph>
          Worker:{" "}
          {data.settings.heartbeat
            ? `last seen ${new Date(data.settings.heartbeat).toLocaleString()}`
            : "not started yet"}
        </s-paragraph>
        {data.settings.error && <p role="alert">{data.settings.error}</p>}
        {fetcher.data && (
          <p role={fetcher.data.error ? "alert" : "status"}>
            {fetcher.data.message}
          </p>
        )}
      </s-section>
      <s-section heading="Connection and locations">
        <s-paragraph>
          Match Shopify SKUs to existing Odoo Internal References. This app
          never creates products.
        </s-paragraph>
        {!data.odooConfigured && (
          <s-paragraph>
            Enter Odoo credentials in the server .env file, then restart the app
            and worker.
          </s-paragraph>
        )}
        {data.connectionError && <p role="alert">{data.connectionError}</p>}
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="check" />
          <s-button type="submit" disabled={busy}>
            Test connections
          </s-button>
        </fetcher.Form>
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="saveMapping" />
          <p>
            <label htmlFor="warehouse">Odoo warehouse</label>
            <br />
            <select
              id="warehouse"
              name="warehouseId"
              defaultValue={mapping?.warehouseId || ""}
              required
              disabled={data.settings.enabled || busy}
            >
              <option value="">Select a warehouse</option>
              {data.warehouses.map((w) => (
                <option key={w.warehouseId} value={w.warehouseId}>
                  {w.name}
                </option>
              ))}
            </select>
          </p>
          <p>
            <label htmlFor="location">Shopify location</label>
            <br />
            <select
              id="location"
              name="locationId"
              defaultValue={mapping?.locationId || ""}
              required
              disabled={data.settings.enabled || busy}
            >
              <option value="">Select a location</option>
              {data.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </p>
          <s-button type="submit" disabled={data.settings.enabled || busy}>
            Save locations
          </s-button>
        </fetcher.Form>
      </s-section>
      <s-section heading="Stock preview and activation">
        <s-paragraph>
          Publish available-to-sell stock: Odoo on-hand minus reservations.
          Outstanding unpaid Shopify commitments stay excluded.
        </s-paragraph>
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="preview" />
          <s-button type="submit" disabled={!mapping || busy}>
            Check SKU matches and preview stock
          </s-button>
        </fetcher.Form>
        {data.preview.length > 0 && (
          <table style={{ width: "100%", textAlign: "left", margin: "16px 0" }}>
            <caption>
              Current stock balances before Shopify commitment adjustments
            </caption>
            <thead>
              <tr>
                <th>SKU</th>
                <th>Shopify available</th>
                <th>Odoo free stock</th>
                <th>Matching status</th>
              </tr>
            </thead>
            <tbody>
              {data.preview.map((row) => (
                <tr key={row.variantId}>
                  <td>{row.sku}</td>
                  <td>{row.shopify}</td>
                  <td>{row.odoo ?? "—"}</td>
                  <td>{row.error || "Ready"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="enable" />
          <p>
            <label>
              <input type="checkbox" name="acknowledge" value="yes" required />{" "}
              I verified the initial balances, including historical Shopify
              sales. I understand payment records an outgoing Odoo delivery
              before shipment.
            </label>
          </p>
          <p>
            <label>
              <input
                type="checkbox"
                name="publish"
                value="yes"
                disabled={!data.liveTestConfirmed}
              />{" "}
              Enable Odoo → Shopify inventory publishing
            </label>
          </p>
          {!data.liveTestConfirmed && (
            <s-paragraph>
              Publishing is locked until the approved live test is confirmed in
              the server configuration.
            </s-paragraph>
          )}
          <s-button type="submit" disabled={!mapping || busy}>
            Enable selected sync directions
          </s-button>
        </fetcher.Form>
        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="disable" />
          <s-button type="submit" disabled={busy}>
            Disable both directions
          </s-button>
        </fetcher.Form>
      </s-section>
      <s-section heading="Manual corrections">
        <s-paragraph>
          Handle refunds and cancellations in Odoo. Affected inventory
          publishing pauses until each correction is reviewed.
        </s-paragraph>
        {!data.holds.length && (
          <s-paragraph>No corrections awaiting review.</s-paragraph>
        )}
        {data.holds.map((hold) => (
          <div
            key={hold.id}
            style={{ borderBottom: "1px solid #ddd", padding: "12px 0" }}
          >
            <p>
              <strong>{hold.sku || "All inventory (unmatched event)"}</strong> ·
              Order {hold.orderId}
            </p>
            <p>{hold.reason}</p>
            <fetcher.Form method="post">
              <input
                type="hidden"
                name="intent"
                value="confirmManualCorrection"
              />
              <input type="hidden" name="id" value={hold.id} />
              <label>
                <input
                  type="checkbox"
                  name="acknowledge"
                  value="yes"
                  required
                />{" "}
                I checked and corrected the affected Odoo stock and delivery.
              </label>{" "}
              <s-button type="submit" disabled={busy}>
                Confirm this correction
              </s-button>
            </fetcher.Form>
          </div>
        ))}
      </s-section>
      <s-section heading="Recent paid orders">
        {!data.jobs.length && (
          <s-paragraph>No paid orders processed since activation.</s-paragraph>
        )}
        {data.jobs.map((job) => (
          <div
            key={job.id}
            style={{ borderBottom: "1px solid #ddd", padding: "12px 0" }}
          >
            <p>
              <a
                href={`https://${data.shop}/admin/orders/${job.orderId}`}
                target="_blank"
                rel="noreferrer"
              >
                Order {job.orderId}
              </a>{" "}
              · <strong>{job.status}</strong>
              {job.deliveryName ? ` · ${job.deliveryName}` : ""}
            </p>
            {job.error && <p>{job.error}</p>}
            {["blocked", "review", "retry"].includes(job.status) && (
              <fetcher.Form method="post">
                <input type="hidden" name="intent" value="retryJob" />
                <input type="hidden" name="id" value={job.id} />
                <s-button type="submit" disabled={busy}>
                  Retry after correction
                </s-button>
              </fetcher.Form>
            )}
          </div>
        ))}
      </s-section>
      <s-section heading="Recent inventory updates">
        {!data.publishes.length && (
          <s-paragraph>
            No inventory writes yet. Equal balances are left unchanged.
          </s-paragraph>
        )}
        {data.publishes.map((p) => (
          <p key={p.id}>
            Item {p.inventoryItemId.split("/").pop()} · {p.expected} →{" "}
            {p.target} · <strong>{p.status}</strong>
            {p.error ? ` · ${p.error}` : ""}
          </p>
        ))}
      </s-section>
    </s-page>
  );
}
export const headers: HeadersFunction = (args) => boundary.headers(args);

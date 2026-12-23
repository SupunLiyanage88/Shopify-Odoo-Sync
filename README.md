# Shopify → Odoo → Shopify inventory

Single-store embedded app for `aea082-3.myshopify.com` and Odoo 19 Online at `https://timyinc.odoo.com`.

- Match existing Shopify variant SKUs to existing Odoo Internal References; no product creation.
- Paid orders group eligible items into an outgoing Odoo delivery. Later corrections create separate deliveries for the same Shopify order. The first origin remains `shopify:<shop>:<order>`. Later origins append `:batch:2`, `:batch:3` and so on.
- Publish Odoo available-to-sell stock to one Shopify location, retaining unpaid Shopify commitments.
- Automatically publish Odoo variant Sales Price to matched Shopify variants after an operator previews and enables price sync.
- Pending deductions hold only the unfinished tracked variants and matching SKUs. Confirmed lines retain their Odoo delivery reference and are skipped on automatic and manual retries. An unidentified line goes to manual review without pausing unrelated products.
- The worker rechecks up to 20 due orders per cycle, oldest first. The first automatic check is due in five minutes. Repeated checks back off to at most one hour. Larger queues may take additional cycles. **Activity → Paid orders → Retry after correction** queues an earlier check.
- Missing references, duplicate Odoo matches, unsupported products and insufficient free stock hold the affected SKUs before creation. Once a delivery exists, its exact quantities remain pinned. If Odoo cannot reserve them all, review that delivery before retrying.
- A newly filled SKU must identify the same Shopify variant uniquely. A changed nonblank SKU requires manual verification. Check the actual product in both systems because a unique reference alone cannot prove the operator chose the intended product.
- Refunds and cancellations require operator review. There are no automatic returns. Confirm only items reconciled in Odoo. For an uncertain delivery, check the origin, reserved moves and actual quantities for the whole order before acknowledging it. Unrelated pending lines remain available for retry after a line-specific correction.

## Partial delivery rollout

Pause existing workers and back up the connector database before applying migration `20261223000000_partial_deliveries`. Update the dashboard and workers together. An older worker cannot interpret partial progress. If rollback is needed, pause writes and reconcile partially delivered orders against Odoo before restarting an older version. Keep delivery history intact.

Before enabling writes, review previously blocked orders for manual deductions. The new worker can process their eligible items on the next due check. In an isolated test store and warehouse, verify a paid order with two missing SKUs, correct them separately, and check all three origins and each line's balance. Repeat a webhook and restart the worker between corrections. Confirm that a refund pauses further work and that only the intended items resume after review.

## Local setup

Use Node 22.18 or newer supported by the template. Copy `.env.example` to `.env`, then enter secrets locally. Do not share keys in chat or commit `.env`.

1. Supply the existing Shopify application's secret, Odoo API key, and a public HTTPS app URL (Shopify CLI provides a development tunnel).
2. In Odoo, create a dedicated integration user with inventory permissions and a JSON-2 API key. Use `https://timyinc.odoo.com`, without the browser `/odoo` suffix. Add `ODOO_DATABASE` if your deployment requires the database header.
3. Set `DATABASE_URL` and `DIRECT_URL` in `.env` using the connection details from **Connect** in your Supabase project. Keep `?schema=timyinc_connector&sslmode=require` on both URLs and URL-encode special characters in the password. Use the direct connection for both when your host supports IPv6. On an IPv4-only host, use the Supabase **Session pooler** connection on port 5432 for both.
4. Run `npm install`, then `npm run setup`.
5. For a development or Plus sandbox store only, run `npm run dev -- --store <dev-store>.myshopify.com` after setting `ALLOWED_SHOP` to that isolated store. For the live store `aea082-3.myshopify.com`, follow the hosting and installation steps below. Retain the existing `odoo-sync` client ID in `shopify.app.toml`.
6. Run `npm run worker` in a second terminal using the same Supabase database as the app.
7. Open the app in Shopify, test the connection, select the Odoo warehouse and Shopify location, review the quantity preview, and enable paid-order processing for testing.

`LIVE_TEST_CONFIRMED=false` initially prevents inventory publishing. Set it to `true` only for the approved isolated test store/location, or after the complete live test below passes for production. The app also requires explicit inventory publishing activation and initial-stock acknowledgement. Initial Odoo stock must already account for historical paid orders; historical sales are not imported.

On Windows, stop the app and worker before running `npm run setup` so neither process holds the Prisma engine open. Normal dev startup runs only `npm run db:migrate`.

If Prisma reports a timeout acquiring its advisory lock through the session pooler, first check for a concurrent migration. If the pooler continues to hold the lock, set `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK=1` in that environment and run migrations from one process at a time.

## Enable price sync

1. Apply the database migration and include `write_products` in any existing hosted `SCOPES` override. Deploy the Shopify app configuration and approve the updated product access in Shopify.
2. With the connector enabled, open **Price sync** and select **Preview price changes**. Review the current and proposed prices and confirm both systems use the same tax convention.
3. Select **Enable price sync**. Each scheduled cycle compares current Odoo Sales Prices with Shopify's base variant prices and writes differences. Use **Disable price sync** to turn off price publishing independently.

Price sync uses exact SKU/Internal Reference matches and requires the same store and Odoo currency. Missing and duplicate SKU matches, gift cards, and non-positive Odoo prices are skipped. Manual Shopify base price edits are replaced on the next successful cycle.

## Verification

Tests use the `timyinc_connector_test` schema on a local PostgreSQL server. Start a local server and set `TEST_DATABASE_URL` to a database whose user can create schemas. From PowerShell, with your local credentials:

```powershell
$env:TEST_DATABASE_URL = 'postgresql://postgres:LOCAL_PASSWORD@127.0.0.1:5432/postgres'
npx prisma generate
npm test
npm run typecheck
npm run lint
npm run build
```

Tests migrate and reset tables in the local test schema.

## Approved live test before production

Use one agreed test product with unique matching SKU/Internal Reference, no lot/serial tracking, one individual unit per Shopify quantity, and an isolated approved warehouse/Shopify location.

1. Record both systems at 10 units with no outstanding reservations or open commitments.
2. Pay a Shopify test order for 2 units. Confirm exactly one outgoing Odoo delivery for 2, Done state, Odoo stock 8, Shopify available 8.
3. Replay the event and restart the worker. Both quantities must remain 8 and the same delivery reference must remain recorded.
4. Receive 5 units in Odoo. Confirm Shopify available becomes 13.
5. Refund/cancel the test order. Confirm a review hold appears and affected publication pauses. Complete the proper return/correction in Odoo, then confirm the specific review hold in this app; a new refund requires a new review.
6. Confirm Shopify reflects the corrected Odoo free stock, with any remaining unpaid Shopify commitments retained.

Record order/delivery IDs and quantities. Do not enable production publication until this flow passes. Odoo recording at payment means outgoing inventory and valuation change before actual shipment. Shopify fulfillment must not deduct Odoo again.

## Production hosting

For Netlify, follow the [Netlify deployment instructions](docs/netlify-deployment.md). The app runs in Netlify Functions, and a scheduled function starts the background sync worker every minute.

For Cloudflare Workers, follow the [Cloudflare deployment instructions](docs/cloudflare-deployment.md). The Worker serves the embedded app and webhooks. A Durable Object runs scheduled sync through the existing PostgreSQL database.

For the Vercel/PostgreSQL deployment, follow [Vercel deployment instructions](docs/vercel-deployment.md). Vercel processes durable jobs through a secured per-minute cron instead of an always-running worker.

Open the existing `odoo-sync` app in the [Shopify Dev Dashboard](https://dev.shopify.com), and copy its Client secret from App settings into `SHOPIFY_API_SECRET` locally or your host's secrets. Verify the Client ID matches `SHOPIFY_API_KEY` and `shopify.app.toml`.

After obtaining a public HTTPS hosting URL, set `SHOPIFY_APP_URL` to that origin, `application_url` in `shopify.app.toml` to the same origin, and `[auth].redirect_urls` to `["https://YOUR-HOST/auth/callback"]` with your actual host. Run `npm run deploy` to release Shopify configuration/scopes/webhooks; this does not upload or host the Node application.

Once the server is running, install from the app's Home → Installs → Install app if it belongs to your store organization. For a Partner-organization app, select Custom distribution and generate an install link for `aea082-3.myshopify.com`. Open that link as the store owner and approve installation, then open `odoo-sync` in Shopify Apps. See [Shopify's installation guidance](https://shopify.dev/docs/apps/launch/distribution/select-distribution-method).

Run the web server and exactly one worker on an always-on HTTPS host with both Supabase URLs in the hosting environment. Use `npm run build`, `npm run setup`, `npm start`, and `npm run worker`. Back up the Supabase database, which contains OAuth tokens and job records. Shopify app configuration deployment is separate from hosting the server.

The worker uses a durable lease and renews it while processing. Jobs are acknowledged after database persistence, not after Odoo processing. Transient safe reads retry with bounded backoff; uncertain writes are reconciled or require review. A deterministic Odoo origin helps recovery but is not an Odoo uniqueness constraint.

## Limits

One store, warehouse, company mapping, and Shopify location. No product creation, sales/invoice import, historical order import, automatic Odoo reversal, order-edit sync, kits, fractional inventory units, or lot/serial selection. Correct Odoo returns/cancellations manually and clear the resulting review holds individually.

Inventory publication runs about once a minute. API downtime, incomplete Shopify commitment data, failed deductions, and conflicting updates pause publication rather than increasing stock from uncertain data. Shopify order access is normally limited to a rolling window; prolonged outages require manual recovery. There is no atomic transaction across Shopify, Odoo, and the local database; compare-and-set and review holds reduce risk without guaranteeing that every concurrent change can be detected.

See the reviewed [design](docs/superpowers/specs/2026-10-13-shopify-odoo-inventory-design.md) and [implementation plan](docs/superpowers/plans/2026-10-13-shopify-odoo-inventory.md).

Local verification and review results are recorded in [implementation notes](docs/implementation-notes.md).

# Shopify → Odoo → Shopify inventory

Single-store embedded app for `aea082-3.myshopify.com` and Odoo 19 Online at `https://timyinc.odoo.com`.

- Match existing Shopify variant SKUs to existing Odoo Internal References; no product creation.
- Paid orders create one outgoing Odoo delivery, with persistent deduplication and restart recovery.
- Publish Odoo available-to-sell stock to one Shopify location, retaining unpaid Shopify commitments.
- Failed/ambiguous orders and refund/cancellation corrections require operator review. No automated Odoo returns.

## Local setup

Use Node 22.18 or newer supported by the template. Copy `.env.example` to `.env`, then enter secrets locally. Do not share keys in chat or commit `.env`.

1. Supply the existing Shopify application's secret, Odoo API key, and a public HTTPS app URL (Shopify CLI provides a development tunnel).
2. In Odoo, create a dedicated integration user with inventory permissions and a JSON-2 API key. Use `https://timyinc.odoo.com`, without the browser `/odoo` suffix. Add `ODOO_DATABASE` if your deployment requires the database header.
3. Create a Supabase project and fill `DATABASE_URL` and `DIRECT_URL` in `.env` using [the database connection instructions](docs/supabase-setup.md). Use a separate project for development. Run `npm install`, then `npm run setup`.
4. For a development or Plus sandbox store only, run `npm run dev -- --store <dev-store>.myshopify.com`; set `ALLOWED_SHOP` to that isolated store first. For the live store `aea082-3.myshopify.com`, follow the hosting and installation steps below. Retain the existing `odoo-sync` client ID in `shopify.app.toml`.
5. Run `npm run worker` in a second terminal using the same `.env` and Supabase database.
6. Open the app in Shopify, test the connection, select the Odoo warehouse and Shopify location, review the quantity preview, and enable paid-order processing for testing.

`LIVE_TEST_CONFIRMED=false` initially prevents reverse publication. Set it to `true` only for the approved isolated test store/location, or after the complete live test below passes for production. The app also requires explicit publishing activation and initial-stock acknowledgement. Initial Odoo stock must already account for historical paid orders; historical sales are not imported.

On Windows, run `npm run setup` only with this app and its worker stopped: it regenerates Prisma's client engine, which cannot be replaced while loaded. Normal dev startup runs only `npm run db:migrate`, so restarting the app while its worker is running is supported. After a Prisma schema or dependency change, stop both processes and rerun setup before starting them again. Tests generate a SQLite client for their disposable database; stop both processes before testing, then run `npm run setup` before starting the app again.

## Verification

`npm test` automatically prepares a separate disposable SQLite database. From PowerShell:

```powershell
npm test
npm run typecheck
npm run lint
npm run build
```

Tests reset only their disposable tables; they do not use the application database configured in `.env`.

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

For the Vercel/Supabase PostgreSQL deployment, follow [Vercel deployment instructions](docs/vercel-deployment.md). Vercel processes durable jobs through a secured per-minute cron instead of an always-running worker; local development also uses Supabase PostgreSQL; automated tests use disposable SQLite.

Open the existing `odoo-sync` app in the [Shopify Dev Dashboard](https://dev.shopify.com), and copy its Client secret from App settings into `SHOPIFY_API_SECRET` locally or your host's secrets. Verify the Client ID matches `SHOPIFY_API_KEY` and `shopify.app.toml`.

After obtaining a public HTTPS hosting URL, set `SHOPIFY_APP_URL` to that origin, `application_url` in `shopify.app.toml` to the same origin, and `[auth].redirect_urls` to `["https://YOUR-HOST/auth/callback"]` with your actual host. Run `npm run deploy` to release Shopify configuration/scopes/webhooks; this does not upload or host the Node application.

Once the server is running, install from the app's Home → Installs → Install app if it belongs to your store organization. For a Partner-organization app, select Custom distribution and generate an install link for `aea082-3.myshopify.com`. Open that link as the store owner and approve installation, then open `odoo-sync` in Shopify Apps. See [Shopify's installation guidance](https://shopify.dev/docs/apps/launch/distribution/select-distribution-method).

Run the web server and exactly one worker on an always-on HTTPS host connected to Supabase PostgreSQL. Use `npm run build`, `npm run setup`, `npm start`, and `npm run worker`. Keep secrets in the hosting environment; secure and back up the database, which contains OAuth tokens and job records. Shopify app configuration deployment is separate from hosting the server.

The worker uses a durable lease and renews it while processing. Jobs are acknowledged after database persistence, not after Odoo processing. Transient safe reads retry with bounded backoff; uncertain writes are reconciled or require review. A deterministic Odoo origin helps recovery but is not an Odoo uniqueness constraint.

## Limits

One store, warehouse, company mapping, and Shopify location. No product creation, sales/invoice import, historical order import, automatic Odoo reversal, order-edit sync, kits, fractional inventory units, or lot/serial selection. Correct Odoo returns/cancellations manually and clear the resulting review holds individually.

Inventory publication runs about once a minute. API downtime, incomplete Shopify commitment data, failed deductions, and conflicting updates pause publication rather than increasing stock from uncertain data. Shopify order access is normally limited to a rolling window; prolonged outages require manual recovery. There is no atomic transaction across Shopify, Odoo, and the local database; compare-and-set and review holds reduce risk without guaranteeing that every concurrent change can be detected.

See the reviewed [design](docs/superpowers/specs/2026-10-13-shopify-odoo-inventory-design.md) and [implementation plan](docs/superpowers/plans/2026-10-13-shopify-odoo-inventory.md).

Local verification and review results are recorded in [implementation notes](docs/implementation-notes.md).

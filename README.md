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
3. Run `npm install`, then `npm run setup`.
4. Run `npm run dev -- --store aea082-3.myshopify.com` and install the existing `odoo-sync` app. Retain the client ID in `shopify.app.toml`; do not create a second app. If the CLI asks, connect to that existing app. Custom distribution must be configured in the Shopify developer dashboard.
5. Run `npm run worker` in a second terminal using the same `.env` and SQLite file.
6. Open the app in Shopify, test the connection, select the Odoo warehouse and Shopify location, review the quantity preview, and enable paid-order processing for testing.

`LIVE_TEST_CONFIRMED=false` initially prevents reverse publication. Set it to `true` only for the approved isolated test store/location, or after the complete live test below passes for production. The app also requires explicit publishing activation and initial-stock acknowledgement. Initial Odoo stock must already account for historical paid orders; historical sales are not imported.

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

Run the web server and exactly one worker on an always-on HTTPS host with a persistent SQLite volume. Use `npm run build`, `npm run setup`, `npm start`, and `npm run worker`. Keep secrets in the hosting environment; secure and back up the database, which contains OAuth tokens and job records. Shopify app configuration deployment is separate from hosting the server.

The worker uses a durable lease and renews it while processing. Jobs are acknowledged after database persistence, not after Odoo processing. Transient safe reads retry with bounded backoff; uncertain writes are reconciled or require review. A deterministic Odoo origin helps recovery but is not an Odoo uniqueness constraint.

## Limits

One store, warehouse, company mapping, and Shopify location. No product creation, sales/invoice import, historical order import, automatic Odoo reversal, order-edit sync, kits, fractional inventory units, or lot/serial selection. Correct Odoo returns/cancellations manually and clear the resulting review holds individually.

Inventory publication runs about once a minute. API downtime, incomplete Shopify commitment data, failed deductions, and conflicting updates pause publication rather than increasing stock from uncertain data. Shopify order access is normally limited to a rolling window; prolonged outages require manual recovery. There is no atomic transaction across Shopify, Odoo, and the local database; compare-and-set and review holds reduce risk without guaranteeing that every concurrent change can be detected.

See the reviewed [design](docs/superpowers/specs/2026-10-13-shopify-odoo-inventory-design.md) and [implementation plan](docs/superpowers/plans/2026-10-13-shopify-odoo-inventory.md).

Local verification and review results are recorded in [implementation notes](docs/implementation-notes.md).

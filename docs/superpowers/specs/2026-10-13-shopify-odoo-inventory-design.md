# Shopify to Odoo inventory sync

Date: 2026-10-13
Status: Reviewed scope; available-to-sell quantity policy retained following user review. Implementation has not started.

## Agreed outcome

One Shopify store sends paid-order quantities to Odoo 19 Online on the Custom plan. Match Shopify variant SKU to Odoo product Internal Reference (`default_code`). Deduct from one selected warehouse. For example, payment for two units creates an Odoo outgoing stock movement for two units; it never replaces Odoo's stock balance with Shopify's balance.

Returns, refunds, and cancellations are handled manually in Odoo. No other connector currently imports Shopify orders. Shopify SKUs will be updated to match Odoo Internal References.

Scope addition: Odoo is also the stock authority for inventory published to Shopify. Odoo receipts, manual returns, and adjustments must update Shopify stock. Paid-order deductions remain Shopify-to-Odoo events; reverse inventory updates set an absolute quantity and must not generate another Odoo deduction.

### Required safeguards confirmed by the user

1. Match Shopify variant SKUs to existing Odoo Internal References. Never create products in either system, including when a match is missing.
2. A paid quantity of two must produce a proper outgoing Odoo delivery for two units.
3. Receiving the same webhook twice must not deduct stock twice; different delivery IDs for the same paid order must also be deduplicated.
4. Persist jobs and delivery references so unfinished work can recover after a restart without repeating a completed deduction.
5. Missing SKUs, insufficient stock, and ambiguous outcomes must be visible and require correction or review rather than being silently ignored.

These are acceptance requirements for the implementation and its automated checks, not optional enhancements.

## Approach

Use an embedded Shopify app with a small server and durable database, based on Shopify's maintained app template. Keep the existing `odoo-sync` app identity. Use Shopify OAuth and the template's authenticated routes rather than a custom authentication implementation. Use Odoo's JSON-2 API and standard inventory models; do not install a custom Odoo module.

Paid-order webhooks are the primary trigger. A periodic read-only Shopify reconciliation scan recovers missed paid events, using the same deduplicated processing path. Scheduled polling alone is an alternative, but adds delay. An Odoo-side custom module is outside this Online-hosted design.

For the initial single-store deployment, run one server/worker instance with persistent SQLite storage. Queue jobs in the same database as app sessions and sync records; no separate queue service. A second worker or replica requires a reviewed concurrency design and shared durable storage before deployment.

## Setup and screen

Supply the Odoo HTTPS URL, API key, and any required database identifier as server-side configuration. Never return API keys or Shopify access tokens to the browser or write them to logs. Use a dedicated Odoo integration user with only the required inventory permissions.

Inside Shopify, provide connection status, an Odoo warehouse selector, an explicit Enable Sync control, and a recent sync list showing Shopify order, state, Odoo delivery reference, and actionable error. Failed orders have a Retry action. Persist the selected warehouse, company, outgoing operation type, source stock location, customer destination, and activation time. Verify these belong together and are accessible to the integration user before enabling.

Treat the selected warehouse's stock location as the source. Respect Odoo's normal reservation of its child locations. Reject incompatible operation configurations with an explanation; do not silently select another warehouse. Record the warehouse/location mapping on each job so later settings changes cannot reroute retries.

No inventory writes occur during connection testing. Activation affects newly paid orders only, beginning at the saved activation time; no historical order import. Setup instructions explain that Shopify SKUs must be populated and unique among products being synced. Reverse sync adds a selected Shopify location mapped to the fixed Odoo warehouse, an initial quantity preview, and explicit activation of inventory publishing.

## Added reverse-sync flow

The quantity policy is Odoo stock available to sell (on-hand minus Odoo reservations), scoped to the selected warehouse, published to Shopify's available quantity at the selected location. Clamp negative sellable quantities to zero. Total on-hand is not published because it can include stock already reserved for other orders.

Poll Odoo once per minute and schedule a publish after successful paid-order processing. Use the existing worker/database and exact SKU/Internal Reference mapping. Skip unchanged values. Show the last successful inventory update and per-product errors alongside order sync status.

Use Shopify's absolute inventory-set mutation with the supported API version's compare-and-set protection. Do not decrement Shopify again when a paid order is deducted in Odoo: Shopify has already accounted for its own sale. Do not subscribe to Shopify inventory changes as a source of Odoo stock movements.

A publish must not restore quantities still awaiting deduction in Odoo. Before publishing, capture the Shopify quantity, reconcile paid orders, and complete known deductions affecting the product before reading Odoo's quantity. Block publishing for products with failed or uncertain paid-order jobs. If Shopify quantity changed during processing, reject the write through compare-and-set and restart reconciliation; do not force it. Reconciliation failure blocks publication rather than publishing stale Odoo stock.

Shopify unpaid orders and temporary inventory holds are separate commitments which are not yet deducted in Odoo. Their quantities must be accounted for once, or publication must pause when their state cannot be established. Initial publication must likewise account for existing Shopify commitments without importing historical sales. Paid-order quantities already deducted in Odoo must not also be subtracted as outstanding Shopify commitments. Integration tests must cover these cases before reverse publishing is enabled.

Refunds and cancellations still do not automatically change Odoo stock. A detected cancellation/refund affecting a synced order pauses reverse publishing for affected products pending manual Odoo correction and operator confirmation. This prevents the app from overwriting Shopify's automatic restock with an unreconciled Odoo balance.

This addition requests Shopify inventory read/write and location-read permissions. Only update matched, inventory-tracked variants already stocked at the selected Shopify location; do not activate items at other locations or aggregate unrelated warehouses. Duplicate SKUs and unsupported quantities block the affected product.

## Processing

1. Authenticate each `orders/paid` webhook using the official Shopify integration. Verify shop installation and activation. Save a minimal paid-order snapshot and durable job before acknowledging delivery. Invalid signatures fail without queueing; database persistence failures return an error so delivery can retry.
2. Deduplicate both delivery IDs and the business key `(shop, order ID)`. Duplicate notifications cannot schedule a second stock deduction. Preserve payment time, variant IDs, SKUs, quantities, and the selected Odoo mapping; omit customer addresses and other unnecessary personal data.
3. Resolve every inventory-tracked line by exact Internal Reference in the selected Odoo company, allowing applicable shared products. Require exactly one active stock-tracked product. Aggregate lines matching the same product. Non-stock items such as gift cards do not generate moves. Missing or duplicate matches block the order before any stock movement.
4. This first version supports stock-tracked products without lot or serial tracking, sold in whole individual units, with one Shopify unit equal to one Odoo inventory unit. Lot/serial tracking, kits, fractional quantities, and incompatible units block processing with an explanation. They are not silently converted or partially deducted.
5. Create one outgoing Odoo delivery with all validated lines, moving stock from the configured warehouse to the customer location. Set a deterministic origin containing shop and order ID. Do not create a sales order, invoice, customer contact, or inventory-count adjustment.
6. Confirm and reserve the delivery using standard Odoo methods. Require full reservation for all lines and set the executed quantities explicitly before validating. Insufficient stock or a wizard requiring operator input blocks the job without forcing negative stock or completing a partial delivery. A draft/reserved delivery can remain visible and is reused on retry.
7. Verify the delivery is Done with the expected products, quantities, and locations, then mark the job Synced. A successful example changes stock from 10 to 8 for a paid quantity of 2 and leaves a traceable delivery.

Odoo method and field compatibility must be verified against Odoo 19 source/documentation and the connected instance during setup and testing. If the installed workflow cannot support the checks above, fail visibly rather than fall back to directly editing quantity fields.

## Retry and uncertain outcomes

Process jobs serially. Persist the next intended stage and Odoo delivery ID as soon as available. Reuse the existing delivery for retries and reconcile its current state before performing mutations. A completed delivery is never validated again.

Odoo JSON-2 calls are separate transactions. The app database and Odoo cannot commit atomically. A mutation timeout can mean Odoo applied the request even though the app did not receive a response. Never blindly repeat such a mutation. Search for the deterministic origin and validate all matching delivery details. Resume only if exactly one consistent delivery is found and its stage is known. Multiple matches, conflicting quantities, or an unresolved creation outcome become Needs Review. An origin marker is not an Odoo uniqueness constraint and must not be presented as one.

Retry transient read/network errors with bounded backoff. Permission, mapping, stock, and validation failures require correction and explicit retry. A retry after a mapping failure may refresh SKU values for the saved variant IDs, but must retain the original paid quantities; order edits do not silently alter the deduction. A restart recovers persisted unfinished jobs and reconciles Odoo before resuming them.

Reconciliation periodically pages paid orders since activation using an overlapping checkpoint and the same business key. Advance the checkpoint only after a successful complete scan and durable enqueue. Operate within the granted Shopify order-read window; flag an outage beyond that window for manual recovery. Do not request historical order access by default. Missed payments subsequently cancelled or refunded are flagged for manual review rather than automatically backfilled against already changed orders.

## Security and lifecycle

Request only Shopify scopes needed to read relevant orders/products/locations, receive paid-order notifications, and read/write inventory at the selected location. Use Shopify Admin API and webhook version `2026-10`, verified as the latest stable version on 2026-10-13. Replace the existing future `2027-01` webhook config during implementation. Use `changeFromQuantity` for inventory compare-and-set; never opt out with null.

Authenticated Shopify sessions protect setup and retry actions. Validate the Odoo URL against HTTPS, reject local/private destinations and unsafe redirects, and avoid sending secrets to unexpected hosts. Secrets stay in deployment configuration. Logs and UI errors redact credentials and upstream debug output.

App uninstall disables processing for that shop and removes access sessions. Reinstallation requires explicit activation. Queued work must never run for an uninstalled or disabled shop. Document retention and deletion of order metadata and implement any privacy webhook obligations applicable to the chosen distribution.

## Verification

Use mocked Shopify/Odoo requests for automated checks: paid quantity of two; duplicate deliveries and duplicate order events; missing/duplicate SKU; non-stock items; unsupported product tracking/units; insufficient stock; retry of an existing draft delivery; timeout after create or validate; restart recovery; invalid webhook signature; uninstall; and reconciliation pagination/checkpoint failure.

Reverse-sync checks: Odoo receipt increases Shopify availability; manual Odoo return restores Shopify availability after review; paid order reduces each system once; pending/failed deductions cannot restore Shopify stock; Shopify quantity changes reject stale writes; unpaid commitments are retained; fulfilled paid quantities are not subtracted twice; duplicate mappings do not publish; and one location is updated without touching other locations.

Before production activation, run an end-to-end test against a Shopify test order and an explicitly approved Odoo test product/warehouse: baseline 10, paid order for 2, resulting stock 8, one Done delivery, and replay leaving stock 8. Connection testing alone is not proof of stock-write compatibility. Production inventory testing and deployment require the actual connection settings and hosting target.

## Excluded and operational implications

No automated Odoo reversals, historical order import, order-edit sync, sales/accounting import, multiple warehouse/location mappings, or public App Store distribution in this version. Odoo-to-Shopify inventory publishing is now included.

Deduction at payment records an outgoing movement before physical shipment and can affect Odoo inventory valuation. Shopify fulfillment must not trigger another Odoo deduction. Cancelled or refunded paid orders require manual Odoo correction. Persistent storage and a continuously running HTTPS host are required; an ephemeral local development server is not production hosting.

## Sources

- Odoo 19 JSON-2 API, authentication and separate-call transaction behavior: https://www.odoo.com/documentation/19.0/developer/reference/external_api.html
- Odoo inventory locations: https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/inventory/warehouses_storage/inventory_management/use_locations.html
- Shopify webhook authentication and duplicate delivery handling: https://shopify.dev/docs/apps/build/webhooks
- Shopify webhook subscription configuration: https://shopify.dev/docs/apps/build/webhooks/subscribe
- Shopify absolute inventory updates and concurrency protection: https://shopify.dev/docs/api/admin-graphql/latest/mutations/inventorysetquantities
- Shopify compare-and-set API changes (version-specific syntax must be checked): https://shopify.dev/changelog/posts/finalizing-compare-and-swap-redesign-for-inventory-set-quantities

## Current workspace

Only `shopify.app.toml` and Shopify local metadata exist. No application code, tests, or Git repository is present. This document is saved locally; it cannot be committed without initializing a repository, which is not needed for this design review.

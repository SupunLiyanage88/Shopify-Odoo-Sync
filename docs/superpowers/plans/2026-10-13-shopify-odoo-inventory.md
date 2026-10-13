# Shopify–Odoo Inventory Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deduct paid Shopify orders through traceable Odoo deliveries and publish Odoo available-to-sell stock back to Shopify without duplicate deductions or unsafe stock restoration.

**Architecture:** One embedded Shopify app, one serial worker, and one persistent SQLite database. Reuse Shopify's maintained template for authentication and sessions. Odoo JSON-2 manages standard inventory deliveries; reverse updates use Shopify absolute quantity writes guarded by compare-and-set.

**Tech Stack:** Node.js 22.18.0 (installed), TypeScript, Shopify React Router template, its Prisma/SQLite session storage, native fetch, and Vitest for mocked integration tests. Retain the template's UI components and package versions; commit the installed lockfile instead of inventing a separate framework stack.

**Spec:** [Reviewed design](../specs/2026-10-13-shopify-odoo-inventory-design.md)

## Global Constraints

- One Shopify store, one Odoo 19 Online Custom-plan database, one fixed warehouse and one Shopify location.
- Shopify SKU matches existing Odoo Internal Reference exactly; never create products.
- Paid orders deduct through an outgoing delivery. No sales orders, invoices, or inventory-count writes.
- Publish available-to-sell stock (on-hand minus reservations), clamp negatives to zero, retain outstanding Shopify commitments once.
- Refunds/cancellations require manual Odoo correction and explicit review before affected products resume publishing.
- Shopify Admin/webhook API version `2026-10`; inventory CAS uses non-null `changeFromQuantity`.
- No new production queue or database service. One worker process, persistent SQLite storage.
- No historical order import, automatic reversals, order-edit sync, or multiple warehouse mappings.
- Do not write production inventory while building or running mocked checks.

## Review Focus

- A second delivery ID for the same order, including delayed delivery after reinstall, must not duplicate a deduction.
- Odoo creation succeeds but its response is lost: reconcile the existing delivery or require review; never blindly create again.
- Shopify commitments change during publication: stale data must block/retry publication, including unchanged-quantity commitment transitions.
- A refund/cancellation arrives during a publish cycle: its review hold must survive restart and block the write.
- Warehouse or SKU configuration changes during retry: retain the original paid quantity and job location; require review for incompatible remapping.

Each item is exercised in the owning task below. No claim of distributed exactly-once transactions is permitted.

## File Map

Retain the official template's auth routes, `app/shopify.server.ts`, `app/db.server.ts`, `app/routes.ts`, build files, and session model.

New domain files: `app/sync/jobs.server.ts` (durability/deduplication), `app/sync/odoo.server.ts` (Odoo calls and delivery flow), `app/sync/shopify.server.ts` (Shopify reads, reconciliation and publication), and `app/sync/worker.server.ts` (serial scheduling).

Modify `app/routes/app._index.tsx` for setup and status. Add `app/routes/webhooks.orders.tsx` for paid/cancelled/refund notifications; retain and extend the template's uninstall route. Extend `prisma/schema.prisma` and migrations. Tests live in `tests/`; operational setup and test-product instructions in `README.md` and `.env.example`.

## Task 1: Authenticated app with durable settings and jobs

**Files:** Template app/build files; modify `shopify.app.toml`, `prisma/schema.prisma`, `package.json`; create `app/sync/jobs.server.ts`, `tests/jobs.test.ts`, `vitest.config.ts`, `.env.example`.

**Interfaces:** Prisma `SyncSettings`, `SyncJob`, `WebhookReceipt`, `ProductReview`, and `InventoryPublish` records, alongside the template Session model. `enqueuePaidOrder(shop: string, receiptId: string, order: PaidOrder): Promise<SyncJob | null>`; `PaidOrder` contains string order ID, UTC payment time, and lines `{variantId: string, sku: string | null, quantity: number, inventoryTracked: boolean}`. `null` means disabled/pre-activation/duplicate. Preserve IDs as strings.

- [ ] Scaffold the official React Router template into a temporary workspace directory, inspect its AGENTS instructions, and merge into this workspace without replacing the existing app client ID or design documents. Use the template's CLI setup; do not create a second remote app. Install the template dependencies plus Vitest as a development dependency and retain its lockfile.
- [ ] Add failing tests `sameOrderDifferentReceiptsCreatesOneJob`, `restartRetainsDeliveryId`, `settingsSnapshotSurvivesWarehouseChange`, and `largeShopifyIdsRemainExact`; assert one job for order ID `9007199254740993`, durable delivery ID `42`, and the original warehouse after settings change.
- [ ] Run `npm test -- tests/jobs.test.ts`; expect the missing implementation tests to fail, then extend Prisma and implement transactional enqueue with unique `(shop, orderId)` and `(shop, receiptId)` keys. Persist original quantities, location snapshots, stage, attempts, intended mutation, next-attempt time, delivery ID, and sanitized errors. Product-review holds persist separately from jobs. Inventory publishes retain expected/target quantities and idempotency key. Keep deduplication tombstones across uninstall/reinstall.
- [ ] Run migrations against a disposable SQLite database and rerun the tests; expect all assertions to pass. Verify `npm run typecheck` and `npm run build`. Add environment variable names for Odoo credentials and database storage without real secrets.
- [ ] If a Git repository has been initialized for implementation, commit this tested deliverable. Do not require a Git repository to run the app.

## Task 2: Odoo connection, exact product matching, and safe outgoing deliveries

**Files:** Create `app/sync/odoo.server.ts`, `tests/odoo.test.ts`; use Task 1 records.

**Interfaces:** `checkOdooConnection(): Promise<Warehouse[]>` returns accessible warehouse/company/operation/source/destination IDs and labels. `processOdooDelivery(jobId: string): Promise<void>` persists progress in SyncJob. `readSellableStock(productIds: number[], settings: SyncSettings): Promise<Map<number, number>>` returns warehouse-scoped free quantities. Use Prisma-generated settings types.

- [ ] Write failing tests for two units with baseline 10 yielding 8 and one Done picking; missing/duplicate Internal Reference; shared versus wrong-company products; serial/lot products; incompatible units; full reservation failure; unsupported wizard; and create/validate response lost after success. Assert no picking creation on invalid mappings and no `button_validate` on incomplete reservation.
- [ ] Run `npm test -- tests/odoo.test.ts` and confirm failures. Implement JSON-2 bearer authentication with a bounded timeout, sanitized errors, and HTTPS URL validation that rejects unsafe redirects and private/local destinations, including DNS resolution checks. Test rejected destinations and secret redaction.
- [ ] Resolve stock products using `default_code`, active status, company, `is_storable`, tracking, and unit metadata. Create one `stock.picking` with nested move commands after all lines pass. Use public `action_confirm`, `action_assign`, and `button_validate`; inspect reserved move lines and explicitly set executed quantities using verified Odoo 19 fields. Do not invoke private `_action_done` or skip sanity checks. Inspect standard source and the instance's method documentation before finalizing payload fields.
- [ ] Persist mutation intent before each call. Find by saved ID or deterministic origin after an uncertain result and verify company, locations, products, and quantities. Resume a consistent draft; accept a matching Done delivery without revalidation. Zero/conflicting/multiple matches after uncertain creation require review. Test a crash before delivery-ID persistence and changed SKU with unchanged original paid quantity.
- [ ] Rerun Odoo tests plus Task 1 tests. Expect 10→8 once, replay remains 8, and failure cases remain visible. Commit if using Git.

## Task 3: Verified webhooks, manual-review holds, and reconciliation reads

**Files:** Create `app/routes/webhooks.orders.tsx`, `app/sync/shopify.server.ts`, `tests/webhooks.test.ts`, `tests/reconciliation.test.ts`; modify existing uninstall route, `shopify.app.toml`, `app/shopify.server.ts`.

**Interfaces:** `reconcileOrders(shop: string): Promise<void>` queues missing paid jobs and records review holds without writing Odoo inventory. `loadInventorySnapshot(shop: string): Promise<InventorySnapshot>` returns matched variant/item IDs, SKU, selected-location available/committed/reserved quantities, and outstanding order commitment details. Define this type in `shopify.server.ts`, not a new shared-type package.

- [ ] Add failing tests for invalid signature, receipt saved before acknowledgement, persistence failure, duplicate receipt/order, disabled shop, pre-activation payment, refund/cancellation hold, reinstall-delayed receipt, paginated reconciliation failure, and paid-but-now-refunded missed events. Assert no mutation for invalid input, one queued job for duplicate orders, persistent holds, and checkpoint unchanged after incomplete pagination.
- [ ] Run the two test files and confirm failures. Authenticate routes with Shopify's official `authenticate.webhook`; normalize only required fields and enqueue through Task 1. Subscribe to `orders/paid`, `orders/cancelled`, `refunds/create`, and uninstall lifecycle events. A refund/cancellation records a hold, never creates an Odoo reversal. Invalid/unknown SKU on a hold pauses all publication for that shop until resolved.
- [ ] Use offline Shopify sessions for GraphQL pagination. Read orders since activation with overlap, retain line identities, and advance checkpoints only after every page is durable. Refunded/cancelled missed paid orders require review. Detect unavailable historical windows and block publication instead of claiming complete reconciliation.
- [ ] Query selected-location inventory plus outstanding commitments, retaining their order/line identities. Retain all non-terminal refund/cancellation updates in reconciliation, including relevant already-synced orders. Uninstall disables both directions and removes sessions while preserving minimal replay protection. Implement authenticated privacy data deletion if required for distribution; prevent subsequent replay when disabling/deleting a shop.
- [ ] Rerun webhook/reconciliation tests and preceding tests; expect safe acknowledgement and no missed checkpoint advancement. Commit if using Git.

## Task 4: Reverse publication without double-counting or stale restoration

**Files:** Extend `app/sync/shopify.server.ts`; create `tests/inventory-publish.test.ts`.

**Interfaces:** `publishInventory(shop: string): Promise<void>` consumes Task 2 stock reads and Task 3 snapshots/reconciliation, and persists InventoryPublish outcomes. No generic inventory adapter or second queue.

- [ ] Write failing tests for Odoo stock 12 with reservations 3 publishing 9; negative free stock publishing 0; receipt increasing availability; duplicate SKUs; pending/failed paid jobs; unpaid commitment 2 against Odoo free stock 10 publishing 8; already-deducted paid commitment 2 against Odoo free stock 8 publishing 8; and unknown commitments preventing any write.
- [ ] Add race tests: sale changes expected available quantity, refund arrives during the cycle, and commitment identity changes while numeric availability stays equal. Assert stale writes never bypass CAS, review holds survive restart, and ambiguous commitment transitions block publication. Test partial mutation errors and a lost response using the same saved idempotency key only for an identical retry payload.
- [ ] Run `npm test -- tests/inventory-publish.test.ts` and confirm failures. Implement a cycle that captures Shopify inventory first, reconciles and finishes known paid deductions, verifies outstanding commitments and active holds, reads Odoo free stock, then rechecks commitment identities and holds before publishing. Subtract only unmatched/unpaid Shopify commitments not reflected in Odoo. If commitment completeness or identity is uncertain, pause rather than estimate. Pre-activation commitments require confirmation that the initial Odoo balance accounts for them; do not automatically deduct historical sales.
- [ ] Send `inventorySetQuantities` for `available` at the selected location using `changeFromQuantity` from the original snapshot and a persisted idempotency key. Never send null, never use legacy `compareQuantity`, and never adjust Shopify by the paid-order delta. Include a reference URI. Skip already-equal quantities but still record blocked/error states. CAS conflicts start a fresh reconciliation cycle; rate limits use bounded retry.
- [ ] Verify all publication tests pass. Document that separate systems have no cross-system atomic transaction: block detected uncertainty, and do not describe CAS as eliminating every race. Commit if using Git.

## Task 5: Serial worker and restart recovery

**Files:** Create `app/sync/worker.server.ts`, `tests/worker.test.ts`; modify package start script.

**Interfaces:** `runSyncCycle(now: Date): Promise<void>` processes due jobs, then safe publication. `startSyncWorker(): Promise<() => Promise<void>>` starts the loop and returns graceful shutdown. Use one dedicated worker process started alongside the web process, sharing the persistent database; do not spawn per-request workers.

- [ ] Write failing tests `cycleDoesNotOverlap`, `restartReconcilesDoneDelivery`, `uninstallStopsQueuedWork`, `backoffStopsAtReview`, and `refundHoldBlocksCycle`; assert one mutation stream, no repeated validation, and no publication for held products.
- [ ] Run `npm test -- tests/worker.test.ts`; confirm failures. Implement 60-second scheduling plus immediate wake after paid-job completion. Acquire an atomic database worker lease to prevent an accidental second worker; renew it and refuse further mutations after lease loss. Reconcile unfinished stages on restart; use bounded backoff for safe transient operations and Needs Review for uncertain mutations. Recheck enablement before both systems' writes.
- [ ] Provide an explicit worker entry point and start command, graceful shutdown, and a heartbeat in settings/status. Keep webhooks responding after persistence without waiting for Odoo. Do not run a production worker under hot-reload development entry points.
- [ ] Verify tests pass, including killing/restarting a test worker against persisted jobs. Commit if using Git.

## Task 6: Setup, status, preview, and review controls

**Files:** Modify `app/routes/app._index.tsx`; create `tests/settings.test.ts`; update `README.md`, `.env.example`.

**Interfaces:** Authenticated route loader returns connection/worker status, selectable warehouses/Shopify locations, preview quantities, and recent job/publication/hold rows. Its action accepts `check`, `saveMapping`, `preview`, `enable`, `disable`, `retryJob`, or `confirmManualCorrection` with validated IDs scoped to the authenticated shop.

- [ ] Write failing tests for unauthenticated mutation, another shop's job ID, incompatible mapping, enable without verified setup/preview, retry preserving delivery ID and source warehouse, and clearing only the explicitly reviewed hold version. Assert connection testing and preview perform no inventory writes and secrets never appear in loader output.
- [ ] Run `npm test -- tests/settings.test.ts`; confirm failures. Build one template-styled page with clear status/errors, exact SKU rules, warehouse/location selectors, quantity preview, separate initial publication activation, job retry, and manual correction confirmation. A new refund/cancellation must invalidate an older confirmation so a concurrent hold is not accidentally cleared.
- [ ] Require explicit acknowledgement of the initial balance/Shopify commitments and payment-before-shipment behavior. Block location changes while unfinished jobs exist; retained delivery settings cannot be silently changed. Preserve keyboard navigation and accessible field labels/error messages.
- [ ] Run tests, typecheck, and build. Document Odoo API-key setup, persistent storage, one-worker requirement, unsupported products, manual returns/cancellations, and no production activation before the test product flow. Commit if using Git.

## Task 7: Complete-flow verification and handoff

**Files:** Create `tests/sync-flow.test.ts`; update `README.md` with commands and recorded limitations.

- [ ] Write a mocked complete flow: both systems start at 10; Shopify payment for 2 makes its availability 8; app creates exactly one Odoo Done delivery for 2; Odoo becomes 8; reverse publication leaves Shopify at 8. Replay the webhook and restart the worker; both remain 8 with one delivery.
- [ ] Extend the same fixture: Odoo receipt of 5 yields Shopify 13; refund creates a publishing hold; manual Odoo return of 2 plus review yields Shopify 15. Add an unpaid order and prove its commitment remains excluded. Verify one fixed location and no product creation calls throughout.
- [ ] Run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`. Confirm all succeed, inspect the final diff for secrets/unused scaffolding, and fix actual failures before claiming completion. Use an independent reviewer only with the selected execution method's authorization.
- [ ] Once credentials and an approved test product/warehouse/location are supplied, run the documented live test with a Shopify test order. Record starting stock, picking ID, resulting quantities, duplicate replay, and manual return/review results. Do not claim live verification before this evidence exists.
- [ ] Deliver the runnable app and setup instructions. Leave production publishing disabled until live test passes and a persistent HTTPS deployment target is supplied. Commit the final tested change if using Git; no automatic deploy or remote configuration publication during implementation.

## Sources and current limitations

- [Official template](https://github.com/Shopify/shopify-app-template-react-router): React Router authentication/session/build patterns; preserve its existing components and dependency conventions.
- [Odoo 19 stock picking source](https://github.com/odoo/odoo/blob/19.0/addons/stock/models/stock_picking.py): public confirmation, reservation, and validation workflow.
- [Shopify inventory mutation](https://shopify.dev/docs/api/admin-graphql/latest/mutations/inventorySetQuantities) and [CAS migration](https://shopify.dev/changelog/posts/finalizing-compare-and-swap-redesign-for-inventory-set-quantities): stable `2026-10` with `changeFromQuantity`.

The workspace contains no app code or Git repository yet. Node/npm are available. Running `shopify version` currently fails with an EPERM resolving the sandbox temporary directory; execution must resolve that environment issue or use the official template files without initializing a new remote app. No Odoo URL/key, Shopify store connection, approved test product, or production hosting target has been supplied. Mocked implementation can proceed without credentials; live acceptance and production activation cannot.

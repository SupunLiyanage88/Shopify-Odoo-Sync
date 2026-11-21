# Odoo Sales Price Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish Odoo Sales Price to matching Shopify variants automatically after preview and explicit enablement.

**Architecture:** Extend existing Odoo/Shopify server modules and the existing worker; retain their connection and lease helpers. Price reads are separate from inventory eligibility, and price publication has its own settings, activity records, and errors.

**Tech Stack:** Existing TypeScript, React Router, Prisma/SQLite, Vitest, Odoo 19 JSON-2 API, and Shopify Admin GraphQL API 2026-10.

**Spec:** `docs/superpowers/specs/2026-11-08-odoo-sales-price-design.md` (proposed; review before implementation).

## Global Constraints

- Odoo Sales Price (`product.product.lst_price`) is the source, including variant extras.
- No new dependencies. Use existing Prisma Decimal support for money arithmetic.
- Require matching currencies; no tax or currency conversion.
- Default price publishing to off; preserve existing inventory and paid-order behavior.
- No live price writes, deployment, or enabling during implementation verification.

## Review Focus

- Variant extras must be included; template-only pricing would underprice variants.
- Currency precision must work for zero-, two-, and three-decimal currencies.
- Duplicate SKUs across catalog pages must never select an arbitrary match.
- Lost mutation responses must be reconciled against current Shopify prices.
- Disable/uninstall/lease expiry during a cycle must stop subsequent price batches.

## Task 1: Read and preview accurate prices

**Files:** Modify `app/sync/odoo.server.ts` and `app/sync/shopify.server.ts`; create `tests/price-sync.test.ts`; extend `tests/fixtures.ts` and `tests/shopify-fake.ts`.

**Interfaces:** Export `readSalesPrices(skus: string[], mapping: Mapping): Promise<Map<string, { productId: number; amount: string }>>` from the Odoo module. Return only unique active matches; callers report absent/ambiguous matches as blocked. Export `pricePreview(shop: string): Promise<PricePreviewRow[]>` from the Shopify module, with `PricePreviewRow` containing `variantId`, `productId`, `sku`, `currentPrice`, `targetPrice` (nullable decimal strings), `currency`, and `error` (nullable string).

- [ ] Add failing tests: template 20 plus variant extra 3 produces target `23.00`; unchanged `23.00` remains equal; missing and duplicate SKUs are blocked even across pages; a service or serial-tracked product can receive a price; gift cards are excluded.
- [ ] Add failing tests for missing/negative/non-finite/zero source values, wrong-company matches, currency mismatch, and rounding `23.456` to `23`, `23.46`, and `23.456` for JPY, USD, and KWD respectively.
- [ ] Run `npm test -- tests/price-sync.test.ts` and confirm the new tests fail for missing functionality.
- [ ] Implement company-scoped batched Odoo reads of `lst_price` using `odooCall`, without changing inventory `resolveProducts`. Verify field metadata for the installed Odoo version; fail clearly if Sales Price is unavailable.
- [ ] Implement paginated Shopify catalog/currency reads using existing `graphql`/`pages` helpers. Determine currency precision from platform currency metadata, validate full pagination, and normalize prices with Decimal. Keep blocked rows visible in preview.
- [ ] Run `npm test -- tests/price-sync.test.ts tests/odoo.test.ts`; expect all tests to pass.

## Task 2: Persist and publish price changes safely

**Files:** Modify `prisma/schema.prisma`, `app/sync/shopify.server.ts`, `app/sync/worker.server.ts`, `tests/setup.ts`, and `tests/worker.test.ts`; create an additive Prisma migration under `prisma/migrations/`; extend `tests/price-sync.test.ts`.

**Interfaces:** Add `SyncSettings.pricePublishing Boolean @default(false)`, `pricePreviewAt DateTime?`, and `priceError String?`. Add `PricePublish` records with `id`, `shop`, `variantId`, `sku`, `previousPrice`/`targetPrice` decimal strings, `currency`, `status`, `error`, and timestamps, indexed by shop/variant/status. Export `publishPrices(shop: string): Promise<void>` from the Shopify module.

- [ ] Add failing tests: off/uninstalled/master-disabled/foreign lease produces zero price writes; inventory publishing off still permits enabled price publication; only changed valid variants are sent; payload contains only IDs and prices, grouped by product.
- [ ] Add failing tests: mutation `userErrors` produces failed activity records; an accepted write with a lost response is read back without repeating the write; changed Odoo source after failure uses the new target; disable/uninstall/lease loss between batches prevents later writes; a price failure does not prevent existing order/inventory processing.
- [ ] Run `npm test -- tests/price-sync.test.ts tests/worker.test.ts`; confirm new tests fail.
- [ ] Add the non-destructive migration and test cleanup. Use `pending`, `synced`, `failed`, and `uncertain` activity statuses. Persist pending attempts before mutation and reconcile unfinished attempts by reading current variant prices before another write.
- [ ] Implement bounded product batches, `allowPartialUpdates: false`, explicit API error handling, and rechecks of permissions/settings/lease before each batch. Stop this cycle on transient API failures; the next normal worker cycle retries from current source data. Store price errors separately; avoid inserting repeated unchanged/blocked rows every cycle.
- [ ] Invoke price publication independently within each eligible worker cycle, with its own error boundary, after the existing order/inventory work. Do not let an earlier inventory/order exception silently skip the price stage.
- [ ] Run `npm test -- tests/price-sync.test.ts tests/worker.test.ts`; expect all tests to pass.

## Task 3: Enablement, lifecycle, dashboard, and permissions

**Files:** Modify `app/sync/settings.server.ts`, `app/routes/app._index.tsx`, `app/shopify.server.ts`, `app/routes/webhooks.app.uninstalled.tsx`, `shopify.app.toml`, `.env.example`, `.env.production.example`, and `README.md`. Update `tests/settings.test.ts`, `tests/routes.test.ts`, and `tests/dashboard.test.ts`; use `app/styles/dashboard.module.css` only if existing styles are insufficient.

**Interfaces:** Add settings intents `previewPrices`, `enablePrices`, and `disablePrices`. Enable requires installed/master-enabled settings, valid mapping, verified connections, current `write_products` access, a valid price preview, and form `acknowledge=yes`. Expose price settings, preview rows, separate price errors, and the 25 most recent activity records through the dashboard loader.

- [ ] Add failing tests for missing preview/permission/acknowledgement, all-blocked previews, dedicated disable preserving other features, and master disable/uninstall/reinstall/mapping changes resetting the switch and preview.
- [ ] Add dashboard tests for old/new prices and currency, blocked reasons, default-off state, separate errors, and recent outcomes. Preview must never mutate prices.
- [ ] Run `npm test -- tests/settings.test.ts tests/routes.test.ts tests/dashboard.test.ts`; confirm new tests fail.
- [ ] Implement settings/lifecycle changes and an accessible price-sync section using existing dashboard controls. Explain that Sales Price is copied directly, tax conventions must match, zero prices are blocked, and Shopify manual edits will be overwritten. Keep unrelated order/stock review holds separate from price eligibility.
- [ ] Add `write_products` to TOML, runtime fallback scopes, and environment examples; document updating an existing SCOPES override and approving updated app access. Do not edit local secret files or deploy configuration.
- [ ] Run the focused tests; then run `npm test`, `npm run typecheck`, `npm run lint`, and `npm run build`. Record actual outcomes and fix regressions before claiming completion.
- [ ] Provide an isolated-store smoke-test checklist: review a matched variant with extras, approve access, preview, enable, observe one update, verify a second cycle sends no redundant write, change Odoo Sales Price, observe the next update, then disable. Leave production price publishing off.

## Handoff

Review the proposed design and plan before implementation. Recommended execution is in this chat without delegated agents: the three tasks share the same sync modules and settings. No implementation, dependency installation, live test, or deployment has been performed while preparing this plan.

# Dashboard Overview and Performance Implementation Plan

**Goal** Make the Shopify–Odoo dashboard answer what needs attention on arrival and load detailed data only when requested.

**Architecture** Use URL-backed Overview, Products, Activity, and Settings views on the existing authenticated route. Persist catalog summary counts with each snapshot and keep publish results independently current. Use visibility-aware polling for the worker and product views.

## Dashboard clarity

- [x] Add an exception summary for orders, corrections, and the latest failed publish per Shopify item or variant. Link to filtered activity with the Shopify embed parameters intact.
- [x] Show operational status and relevant timestamps for Orders, Inventory, and Prices. Keep activation and preview controls in Settings, including a setup link from Overview.
- [x] Provide a SKU or product-name search and an exceptions filter in Products. Keep filters and pagination in the URL so browser navigation restores them.

## Dashboard performance

- [x] Load counts and recent timestamps on Overview. Fetch one bounded Activity page at a time, and fetch order line details for the selected order only.
- [x] Poll the worker every 15 seconds between runs and every 2 seconds while a run is active. Pause polling while the document is hidden and refresh immediately when visible. Mount catalog polling only in Products.
- [x] Persist nullable inventory and price counts with catalog snapshots. Fall back to live counts for existing catalogs and use database counts for filtered searches. Read price publish results independently. Keep inventory balances and targets on the same saved scan and link to current inventory writes in Activity.

## Verification

- [x] Run dashboard and polling regressions against the new behavior. Verify Shopify embed links, legacy catalog data, and pagination. All 32 focused tests passed.
- [x] Run typechecking, lint, tests, and the React Router production build. Typechecking, lint, the build, and the local PostgreSQL migration passed. The full suite passed 117 tests and reproduced three Shopify error-message failures on both the dashboard update and the original revision.

Production performance measurements and verification inside the live Shopify admin remain pending.

# Product sync dashboard implementation plan

**Goal** Restore saved connection details and show which Shopify variants are matched, skipped, or successfully synced with Odoo.

**Architecture** Store the latest inventory and price observations in PostgreSQL through Prisma. Reuse the worker’s existing Shopify and Odoo reads and retain the existing publish history as the record of writes. Serve paginated results through an authenticated Shopify Admin route and refresh the visible view while the dashboard is open.

- [x] Persist the verified warehouse and location names with the mapping. Keep existing configurations usable through ID fallbacks and clear current observations when a mapping is saved.
- [x] Add the same database migration to both Prisma migration paths. Save completed catalog scans with matching counts, values and reasons for exclusions. Keep eligibility separate from confirmed write status and preserve review holds for unmatched paid orders.
- [x] Use the existing inventory and price workers to update the saved observations. Keep previews read-only against Shopify and Odoo. Guard snapshot writes when the mapping or activation changes, and prevent an older scan from replacing a newer scan.
- [x] Show matched variants first with an exceptions filter and counts. Display current Shopify and Odoo values, the target, status, and the observation timestamp. Show the latest confirmed price change per visible variant and link to the existing price history.
- [x] Verify reloads, match and exception counts, and confirmed stock and price values. Run type checking, lint and a Netlify build. Apply both migration paths to separate local PostgreSQL schemas.

## Verification

Type checking, lint, the Netlify build, and both local migration paths passed. The suite passed 111 of 114 tests. The same three Shopify error classification tests failed on the original checkout.

Before deploying, apply the new migration to production Supabase using the migration path that initialized the existing database. Existing installations can retest connections to populate location names and run the previews to populate product results immediately.

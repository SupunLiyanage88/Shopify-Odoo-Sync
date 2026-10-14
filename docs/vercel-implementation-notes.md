# Vercel implementation verification

The user will deploy this adaptation themselves. No Vercel account was linked, no project was changed, no database credentials were copied, and no Shopify/Odoo inventory was changed during this worktree's hosting work.

Production uses the same application models and durable jobs in PostgreSQL, with a separately generated schema and initial migration. Local development keeps SQLite. Vercel uses a bearer-authenticated per-minute cron and a shared database lease rather than a long-running worker. External calls check an invocation deadline. Preview deployments cannot use production inventory connections. Local secret/database files are excluded from Vercel uploads.

Verification on 2026-10-13: 75 tests across 14 files passed. Type checking, lint, PostgreSQL schema validation, normal React Router build, and Vercel/PostgreSQL build passed. The generated React Router build manifest assigns the cron route an 800-second maximum duration. Local tests automatically restore the SQLite client after a PostgreSQL build.

An independent reviewer found two deadline handling issues: untouched jobs could consume retries, and a Shopify write stopped before transmission could create an uncertainty hold. Both were fixed and covered by regression tests. A distinct deadline exception now stops the cycle, preserves untouched attempts, and marks a known unsent publication `not_sent` without a manual hold. Unknown write outcomes retain the original review safeguards.

Live Vercel execution, PostgreSQL migration execution/concurrency, provider-specific pooling, cron invocation and production Shopify/Odoo acceptance still need deployment testing. The existing SQLite tests verify application behavior with mocked external APIs; they are not a live PostgreSQL integration test.

Dependency installation reported 22 audit advisories (2 moderate, 18 high, 2 critical), including development/test tooling and transitive build/configuration packages. Broad dependency migrations were not part of this hosting change; a clean dependency audit is not claimed. Review the installed dependency advisories before a production release.

Follow [deployment instructions](vercel-deployment.md) and configure variables from [.env.vercel.example](../.env.vercel.example) directly in the production Vercel environment. Production syncing and reverse publishing must be activated only after reviewing mappings, historical balances and the agreed live test.

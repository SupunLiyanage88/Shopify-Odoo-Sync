# Vercel production hosting

User authorized adapting and hosting the connector on Vercel. Target: `aea082-3.myshopify.com` → `timyinc.odoo.com`. Existing Vercel and PostgreSQL accounts are available; project identity, database URLs and secrets have not been supplied here.

Later steering: the existing project is named Shopify connector; the user will deploy it themselves. Scope now ends with verified Vercel compatibility and deployment instructions, without account login, project linking, credential collection, or external deployment.

Keep the existing durable jobs, exclusive worker lease, delivery references and review holds. Use secured per-minute Vercel Cron to drain persisted jobs and poll Odoo inventory. Do not keep a timer alive after an HTTP request. Keep local SQLite development; generate a PostgreSQL Prisma client and separate migrations for Vercel. Use the official Vercel React Router preset only for Vercel builds so local server paths stay compatible.

1. Add authenticated `/cron/sync` resource route, production-environment restriction, no-cache responses, maximum invocation duration, and bounded worker cycle. Test missing/wrong secrets, preview rejection, accepted production call, deadlines, and overlaps.
2. Add a PostgreSQL schema generated from the local schema and initial PostgreSQL migration. Use a schema-copy script so provider differences are the only differences and models cannot drift. Test schema equality and deployment guardrails.
3. Add Vercel preset, build command, production cron schedule and secret-free environment example. Verify local build and Vercel build artifacts/function configuration.
4. Document fresh production database setup, environment scoping, project linking, disabling preview protection for webhook access as appropriate, Shopify permanent URL/callback configuration, installation, and activation. Do not import dev-store sessions/jobs or enable syncing automatically.
5. Run full tests, type checking, lint and both builds. Deploy only with the user's linked project/database secrets available. Live PostgreSQL concurrency and Vercel scheduler still require live acceptance if credentials are missing.

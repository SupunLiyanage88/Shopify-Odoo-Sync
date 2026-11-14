# Deploy Timy Shopify ↔ Odoo to Vercel

Target Shopify: `aea082-3.myshopify.com`. Target Odoo: `https://timyinc.odoo.com`.

Vercel runs the embedded React Router app and authenticated webhooks. A production cron calls `/cron/sync` every minute. Jobs, Shopify sessions, delivery references, reviews, and the exclusive worker lease live in PostgreSQL. There is no always-running `npm run worker` process on Vercel. A cycle stops issuing external requests after ten minutes; remaining jobs continue next cycle. If an external write's result is uncertain, review holds still apply.

## Account and project

Use a Vercel plan supporting commercial use and per-minute cron (Pro or Enterprise). Sign in and link this folder to the existing Shopify connector project:

```powershell
npx vercel login
npx vercel link
```

Select the existing project in the prompts. The project Root Directory must be this app folder. Its framework is React Router, Node version 22, and build command `npm run vercel:build`. Enable Fluid compute. Keep preview environments separate; application code rejects production inventory access from previews.

## Production secrets and database

In Vercel → Project → Settings → Environment Variables, add the variables listed in [.env.vercel.example](../.env.vercel.example), scoped to **Production**. Enter credentials directly in Vercel, never in chat or source files. Use the same Client ID/secret as the existing `odoo-sync` app. Use an Odoo API key belonging to an inventory integration user on **timyinc.odoo.com**; the dev database's key is not assumed to work there.

Use Supabase PostgreSQL and follow [Supabase setup](supabase-setup.md). `DATABASE_URL` uses the Transaction pooler (6543) with `pgbouncer=true`, TLS, and a small connection limit. `DIRECT_URL` uses the Session pooler (5432), or a direct connection if your network supports it, for migrations to the same database. Generate a cryptographically random `CRON_SECRET` of at least 32 characters locally. Vercel automatically sends it in the cron Authorization header.

Set `SHOPIFY_APP_URL` to the stable production alias shown in Vercel Domains, such as `https://your-project.vercel.app`. Do not use a preview URL or Cloudflare development tunnel. Keep `LIVE_TEST_CONFIRMED=false` until the approved live test is completed. Sync settings start disabled in a fresh database.

Pull production variables into an ignored local file and initialize PostgreSQL:

```powershell
npx vercel env pull .env.vercel.local --environment=production
node --env-file=.env.vercel.local node_modules/prisma/build/index.js migrate deploy --schema prisma/postgres/schema.prisma
```

The PostgreSQL migrations are separate from SQLite migrations. Do not apply SQLite SQL to PostgreSQL. If replacing an existing database, back it up and transfer and verify its records before enabling the connector; schema migrations do not copy data. See [preserving records](supabase-setup.md#preserving-existing-records). Configure database backups with the provider.

## Deploy and install

```powershell
npx vercel --prod
```

The Vercel build generates a PostgreSQL Prisma client and uses the official Vercel preset. Build success alone does not prove live PostgreSQL or Shopify/Odoo access. Check the deployed homepage and Vercel function logs. Shopify webhooks and cron must reach the production deployment without an interactive Vercel login gate; production access must still retain Shopify webhook HMAC and cron bearer authentication. Check the project's Deployment Protection settings rather than disabling protection indiscriminately.

In `shopify.app.toml`, set `application_url` to the same permanent origin as `SHOPIFY_APP_URL`, and `[auth].redirect_urls` to `["https://YOUR-PERMANENT-HOST/auth/callback"]`. Release the Shopify configuration:

```powershell
npm run deploy
```

This changes Shopify configuration; it does not host the web app. Install `odoo-sync` for `aea082-3.myshopify.com` from the app's Installs card, or its custom-distribution install link if it belongs to a Partner organization. Open it in Shopify to complete authentication and store its offline session in production PostgreSQL.

Test connections, select the production Odoo warehouse and Shopify location, and preview SKU matches. Verify stock balances already reflect historical sales before enabling paid orders. First test one agreed product/order, its Done delivery, replay/restart behavior, and review holds. Then confirm the reverse publishing test and enable that direction. Never enable a second connector that also deducts Odoo for these orders.

## Operation and recovery

Check Vercel cron invocations and the app heartbeat. Duplicate invocations are serialized by the durable database lease. Database or API failures leave jobs queued/retry/review; a function timeout does not justify clearing delivery references or blindly creating another delivery. Leave completed jobs and reviews intact. Disable both directions in the app to stop new writes while investigating.

Changing a production Odoo URL, database or company mapping requires reviewing saved jobs and locations before processing resumes; do not reuse test-store mappings. Preview deployments cannot operate production inventory and must not receive production OAuth/database secrets.

Local development and production use Supabase PostgreSQL. `prisma/schema.prisma` remains the source for shared models and disposable SQLite tests; `scripts/postgres-schema.mjs` copies those models into the PostgreSQL schema. Stop local web/worker processes before testing. `npm test` generates a SQLite client; run `npm run setup` afterward before restarting the app.

Official references: [Vercel React Router hosting](https://vercel.com/docs/frameworks/frontend/react-router), [secured cron jobs](https://vercel.com/docs/cron-jobs/manage-cron-jobs), [Shopify hosting and app URLs](https://shopify.dev/docs/apps/launch/deployment/deploy-to-hosting-service).

Verification results and remaining limitations are recorded in [implementation notes](vercel-implementation-notes.md).

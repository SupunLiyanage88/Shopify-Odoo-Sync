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

Use a fresh production PostgreSQL database. `DATABASE_URL` is the provider's pooled PostgreSQL connection with TLS and a small connection limit, and `DIRECT_URL` is the direct connection to the same database for migrations. Use your provider's exact host/port settings, particularly for Supabase pooling. Generate a cryptographically random `CRON_SECRET` of at least 32 characters locally. Vercel automatically sends it in the cron Authorization header.

Supabase project `shopify connector` (`onqyjxrtgmjxbxitfgrx`) is initialized. Its verified shared pooler is `aws-0-ap-northeast-1.pooler.supabase.com`: runtime uses port `6543` with `pgbouncer=true`, and migrations use session mode on port `5432`. The ignored `.env.vercel.local` contains these connection strings and a generated cron secret. Copy the required values into Vercel Production environment variables before deployment. All application tables have RLS enabled with no public policies; Prisma accesses them through the server-side database connection. Runtime reads and a rolled-back write were verified with an isolated Prisma client.

Set `SHOPIFY_APP_URL` to the stable production alias shown in Vercel Domains, such as `https://your-project.vercel.app`. Do not use a preview URL or Cloudflare development tunnel. Keep `LIVE_TEST_CONFIRMED=false` until the approved live test is completed. Sync settings start disabled in a fresh database.

Pull production variables into an ignored local file and initialize PostgreSQL:

```powershell
npx vercel env pull .env.vercel.local --environment=production
node --env-file=.env.vercel.local node_modules/prisma/build/index.js migrate deploy --schema prisma/postgres/schema.prisma
```

The PostgreSQL migrations are separate from SQLite migrations. Do not copy the dev SQLite file, sessions, or order jobs into production, and do not apply the SQLite SQL to PostgreSQL. Configure database backups with the provider.

## Deploy and install

```powershell
npx vercel --prod
```

The Vercel build generates a PostgreSQL Prisma client and uses the official Vercel preset. Build success alone does not prove live PostgreSQL or Shopify/Odoo access. Check the deployed homepage and Vercel function logs. Shopify webhooks and cron must reach the production deployment without an interactive Vercel login gate; production access must still retain Shopify webhook HMAC and cron bearer authentication. Check the project's Deployment Protection settings rather than disabling protection indiscriminately.

Both `npm run build` on Vercel (`VERCEL=1`) and `npm run vercel:build` regenerate the PostgreSQL client before bundling. Local `npm run build` regenerates SQLite. If function logs say the URL must start with `file:`, the deployment contains a SQLite client: verify the Root Directory and build command above, enable Vercel's system environment variables, and redeploy without the existing build cache. Keep the PostgreSQL connection strings. If `MissingSessionTableError` persists after correcting the client, run the production migration command above against the same database.

In `shopify.app.toml`, set `application_url` to the same permanent origin as `SHOPIFY_APP_URL`, and `[auth].redirect_urls` to `["https://YOUR-PERMANENT-HOST/auth/callback"]`. Release the Shopify configuration:

```powershell
npm run deploy
```

This changes Shopify configuration; it does not host the web app. Install `odoo-sync` for `aea082-3.myshopify.com` from the app's Installs card, or its custom-distribution install link if it belongs to a Partner organization. Open it in Shopify to complete authentication and store its offline session in production PostgreSQL.

Test connections, select the production Odoo warehouse and Shopify location, and preview SKU matches. Verify stock balances already reflect historical sales before enabling paid orders. First test one agreed product/order, its Done delivery, replay/restart behavior, and review holds. Then confirm the reverse publishing test and enable that direction. Never enable a second connector that also deducts Odoo for these orders.

## Operation and recovery

Check Vercel cron invocations and the app heartbeat. Duplicate invocations are serialized by the durable database lease. Database or API failures leave jobs queued/retry/review; a function timeout does not justify clearing delivery references or blindly creating another delivery. Leave completed jobs and reviews intact. Disable both directions in the app to stop new writes while investigating.

Changing a production Odoo URL, database or company mapping requires reviewing saved jobs and locations before processing resumes; do not reuse test-store mappings. Preview deployments cannot operate production inventory and must not receive production OAuth/database secrets.

Local development still uses `prisma/schema.prisma` and SQLite. PostgreSQL schema models are copied from that file by `scripts/postgres-schema.mjs`. Stop local web/worker processes before switching generated clients between providers. `npm test` restores the SQLite client if a preceding Vercel build generated PostgreSQL.

Official references: [Vercel React Router hosting](https://vercel.com/docs/frameworks/frontend/react-router), [secured cron jobs](https://vercel.com/docs/cron-jobs/manage-cron-jobs), [Shopify hosting and app URLs](https://shopify.dev/docs/apps/launch/deployment/deploy-to-hosting-service).

Verification results and remaining limitations are recorded in [implementation notes](vercel-implementation-notes.md).

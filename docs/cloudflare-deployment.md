# Deploy the Shopify–Odoo connector to Cloudflare Workers

Use Node.js 22 and run `npm ci`. The Worker serves React Router and static assets. Its cron runs order and inventory sync and then price sync every five minutes when sync is enabled. Price sync has a separate request budget so a busy stock run cannot use it up. Another instance of the Durable Object handles Shopify and Odoo requests in separate invocations. PostgreSQL stores Shopify sessions, the job backlog, and the worker lease.

## Branch previews

Use `npm run cloudflare:build` and `npx wrangler preview` for non-production branches. The default `npm run build` also selects the Worker build when Workers Builds sets `WORKERS_CI=1`. Check for `build/cloudflare/server/wrangler.json` in the build output. A log showing only `build/server/index.js` indicates a Node build.

Branch previews are public build checks. The root returns a status message, application routes and webhooks return 403, and scheduled sync is disabled. Keep live credentials and Hyperdrive out of the preview base configuration. Use isolated staging below for dashboard and sync testing. Reserve `npx wrangler deploy` for the intended deployment branch.

## Configure staging

1. Use a staging Shopify app and store, a separate PostgreSQL database, and a test Odoo database. Load that PostgreSQL database's migration URLs into your shell and run `npm run db:migrate` to initialize the `timyinc_connector` schema. For an existing database, confirm which migration history it follows before applying pending migrations.
2. Run `npx wrangler login`. Create a Hyperdrive configuration in the Cloudflare dashboard and disable query caching. Use the direct PostgreSQL connection to your Supabase database. Replace the placeholder Hyperdrive ID in [wrangler.jsonc](../wrangler.jsonc).
3. Add `SHOPIFY_API_KEY`, `SHOPIFY_APP_URL`, `ALLOWED_SHOP`, `ODOO_URL`, and, if needed, `ODOO_DATABASE` to the config's `vars`. Set `SHOPIFY_APP_URL` to the final HTTPS Worker URL. Set `SCOPES` if the Shopify app uses scopes other than the repository defaults. Store `SHOPIFY_API_SECRET` and `ODOO_API_KEY` using `npx wrangler secret put <NAME>`. Wrangler can create the Worker when you add its first secret.
4. Run `npm run cloudflare:check` to build and bundle locally, then `npm run cloudflare:deploy`. For Cloudflare's Git build integration, use `npm run cloudflare:build` as the build command and `npx wrangler deploy` as the deploy command.
5. Set `application_url` and the HTTPS `/auth/callback` redirect URL in the staging Shopify app configuration. Deploy that configuration with the Shopify CLI, then open the app from the staging store. Verify sign-in, dashboard reads, and webhook delivery.

The root [.nvmrc](../.nvmrc) selects Node.js 22 for Git builds. If your Cloudflare build settings specify a Node version, set `NODE_VERSION` to `22` under **Settings → Build → Build variables and secrets**, then retry any failed build.

For local Worker preview, copy [.dev.vars.example](../.dev.vars.example) to `.dev.vars`, enter staging values, and set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_DATABASE` to a test database connection string in your shell. Run `npm run cloudflare:preview`.

## Test sync and switch production traffic

Set `CLOUDFLARE_SYNC_ENABLED` to `"true"` to test scheduled execution. The default `CLOUDFLARE_ALLOW_WRITES` of `"false"` blocks external inventory, price and order writes. A cycle can still update the connected database, including jobs and review records. Use isolated staging data.

Use test credentials and test data to exercise publishing and backlog recovery before production cutover. Compare Workers and Durable Object resource usage and errors with the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/). Check ordinary dashboard loads, webhook bursts, and a full catalog sync.

At cutover, stop the existing host's sync scheduler before enabling Cloudflare's. Use the production database binding to retain sessions, jobs, and delivery references. Switch Shopify's application and callback URLs to the Worker. Enable `CLOUDFLARE_ALLOW_WRITES` only when Cloudflare should take over mutations. Follow the [approved live test](../README.md#approved-live-test-before-production) before setting `LIVE_TEST_CONFIRMED` to `"true"` for inventory publishing.

[Hyperdrive on Supabase](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/) · [Shopify hosting configuration](https://shopify.dev/docs/apps/launch/deployment/deploy-to-hosting-service)

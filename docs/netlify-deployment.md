# Deploy the Shopify–Odoo connector to Netlify

Import `Shopify-Connector` into the `odoosync` Netlify project. Deploy `main` once it contains [netlify.toml](../netlify.toml) and the Netlify adapter. The repository supplies the build settings below.

| Netlify setting     | Value               |
| ------------------- | ------------------- |
| Branch to deploy    | `main`              |
| Base directory      | Leave blank         |
| Build command       | `npm run build`     |
| Publish directory   | `build/client`      |
| Functions directory | `netlify/functions` |
| Node.js version     | `22`                |

## Set production variables

Add these in **Project configuration → Environment variables** for the **Production** deploy context. Include the **Functions** scope when scope selection is available. Enter credentials directly in Netlify and keep production credentials out of Deploy Previews and branch deploys.

`SHOPIFY_API_KEY`, `SHOPIFY_APP_URL`, `SCOPES`, `ODOO_URL`, and `ALLOWED_SHOP` are public settings and can be added without selecting **Contains secret values**. [netlify.toml](../netlify.toml) excludes these settings from secret scanning. Keep **Contains secret values** enabled for the Shopify client secret, Odoo API key, PostgreSQL connection strings, and cron secret. Use the actual production app URL in place of the placeholder from `.env.example`.

| Variable                                   | Value                                                                                          |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `SHOPIFY_APP_URL`                          | `https://odoosync.netlify.app`, or the final production origin                                 |
| `SHOPIFY_API_KEY` and `SHOPIFY_API_SECRET` | Client ID and client secret of the existing `odoo-sync` Shopify app                            |
| `SCOPES`                                   | The access scopes in [shopify.app.toml](../shopify.app.toml)                                   |
| `ALLOWED_SHOP`                             | `aea082-3.myshopify.com`                                                                       |
| `ODOO_URL`                                 | `https://timyinc.odoo.com`                                                                     |
| `ODOO_API_KEY` and `ODOO_DATABASE`         | Integration API key and, if required, the Odoo database name                                   |
| `DATABASE_URL`                             | Existing production PostgreSQL runtime URL, including its schema and TLS parameters            |
| `DIRECT_URL`                               | Direct or session-pooler PostgreSQL URL for the same database and schema                       |
| `CRON_SECRET`                              | A random secret of at least 32 characters. Set this at cutover to activate the Netlify worker. |
| `LIVE_TEST_CONFIRMED`                      | `false` until the approved live test passes                                                    |

For a new PostgreSQL database or schema, run `npm run db:migrate` locally with the production URLs securely loaded into the shell. If the connector is already running, use its existing database and schema to retain Shopify sessions, job history, and delivery references. Check the migration history first if that database was initialized using the legacy `prisma/postgres` migrations.

## Verify and switch Shopify over

1. Deploy on Netlify and open the production URL. Check the Functions logs for successful requests and PostgreSQL access.
2. Once the site is ready for cutover, stop the previous host's sync schedule or worker. Set `CRON_SECRET` in Netlify and redeploy to activate the Netlify schedule. The project needs a plan with Background Functions support.
3. Open **Logs & Metrics → Functions** and run `schedule-sync`. Confirm that `sync-background` runs. A dispatch status of `202` means the worker was queued. Check the background function logs for the result.
4. Set `application_url` in `shopify.app.toml` to the production origin and set the redirect URL to `https://odoosync.netlify.app/auth/callback` (substitute your domain if needed). Run `npm run deploy` to release the Shopify settings. Open the app from Shopify, check the Shopify and Odoo connections, then use the [approved live test](../README.md#approved-live-test-before-production) before enabling reverse inventory publishing.

[React Router on Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/react-router/) · [Netlify Background Functions](https://docs.netlify.com/build/functions/background-functions/) · [Shopify hosting configuration](https://shopify.dev/docs/apps/launch/deployment/deploy-to-hosting-service)

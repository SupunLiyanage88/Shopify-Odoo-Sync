# Deploy the Shopify–Odoo connector to Oracle Cloud

## Provision the VM

1. In your OCI home region, create an Always Free `VM.Standard.A1.Flex` instance with Ubuntu 24.04 ARM64, 1 OCPU, 6 GB of RAM, and the default boot volume. Check the shape and available quota in your console. Oracle can reclaim idle Free Tier instances. [Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
2. Use a public subnet with an internet gateway and a public IPv4 address. Point the domain's DNS `A` record at the VM. Publish an `AAAA` record only if IPv6 also reaches this VM.
3. Allow public inbound TCP 80 and 443 in the OCI network security group or subnet security list. Limit inbound SSH on TCP 22 to your IP and check the VM's firewall rules. Keep application port 3000 private. [OCI network security rules](https://docs.oracle.com/en-us/iaas/Content/Network/Concepts/securitylists.htm)
4. Install Docker Engine with the Compose plugin on Ubuntu and place a checkout of this repository on the VM. Run the Docker commands below from that checkout using an account with Docker access. [Docker Engine on Ubuntu](https://docs.docker.com/engine/install/ubuntu/)

## Start the web app

Back up the existing PostgreSQL database before starting. Reuse the same database and `timyinc_connector` schema to preserve sessions, settings, receipts, and jobs.

```sh
install -m 600 .env.production.example .env.production
nano .env.production
```

- Set `SHOPIFY_APP_URL` to the real HTTPS origin, such as `https://connector.example.com` with your actual domain. Use the origin alone, with no trailing slash. Caddy uses this value to provision the certificate. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)
- Fill in `SHOPIFY_API_SECRET` and `ODOO_API_KEY`. Keep the Shopify client ID and allowed shop from the active deployment. Fill in `ODOO_DATABASE` if needed. Quote secrets containing `$` or `#` with single quotes in the env file.
- Set both `DATABASE_URL` and `DIRECT_URL` to the existing Supabase database. For an IPv4-only VM, copy the **Session pooler** URI on port 5432 from the project's **Connect** panel. Keep `schema=timyinc_connector&sslmode=require` and URL-encode special characters in the database password.
- Leave `CRON_SECRET` unset for the VM and carry over `LIVE_TEST_CONFIRMED` only if the approved live test has already passed for this store and location.

```sh
docker compose --env-file .env.production config --quiet
docker compose --env-file .env.production up -d --build --wait web proxy
docker compose --env-file .env.production logs --tail=100 web proxy
PUBLIC_APP_URL=https://connector.example.com  # Replace with your real HTTPS origin.
curl --fail --show-error --silent "$PUBLIC_APP_URL/" -o /dev/null
```

The web container applies Prisma migrations before serving traffic. Caddy stores certificates in a Docker volume and renews them automatically. The initial startup leaves the worker off for cutover.

## Switch Shopify and the sync worker

1. In `shopify.app.toml`, replace both `connector.example.com` URLs with the real HTTPS hostname. Keep `/auth/callback` in the redirect URL and keep the existing Shopify client ID and relative webhook paths.
2. From a checkout with Shopify CLI installed and authenticated, run `npm run deploy -- --config shopify.app.toml`. Open the connector from Shopify Admin and verify the app and connection status on the new hostname. Check Shopify webhook delivery after the release. Keep the old web endpoint available during this check so outstanding deliveries can reach it. [Shopify hosting and release instructions](https://shopify.dev/docs/apps/launch/deployment/deploy-to-hosting-service)
3. Stop the old scheduled sync and allow any in-flight run to finish. Then start the VM worker using the shared database.

   ```sh
   docker compose --env-file .env.production --profile sync up -d --wait
   docker compose --env-file .env.production --profile sync logs --tail=100 worker
   ```

4. Verify worker status and queued jobs in the dashboard. Complete the [approved live test](../README.md#approved-live-test-before-production) before enabling production inventory publishing for a store or location that has yet to pass it. After Shopify is serving the new origin and deliveries to the old endpoint have drained, disable the old hosting project or disconnect its Git deploys.

For rollback, stop the VM worker, restore the last working Shopify app release and webhook origin, then restart the old scheduler. Retain the shared database so already-processed jobs and webhook receipts remain available.

## Update the VM

After updating the checkout, stop the worker before applying any new schema migrations, rebuild the web app, then restart the worker after the web health check passes.

```sh
docker compose --env-file .env.production --profile sync stop worker
docker compose --env-file .env.production up -d --build --wait web proxy
docker compose --env-file .env.production --profile sync up -d --wait
```

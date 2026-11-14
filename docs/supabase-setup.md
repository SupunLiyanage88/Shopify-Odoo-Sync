# Supabase PostgreSQL setup

The web app, Shopify session storage, worker, and Vercel cron all use Prisma and the same Supabase PostgreSQL database. No Supabase JavaScript SDK or Supabase Auth is needed.

## Environment values

Fill the placeholders in `.env`. The other Shopify and Odoo values remain required. The previous local environment is backed up in the ignored `.env.before-supabase` file; keep that file private.

In your Supabase project, open **Connect** and copy the exact connection strings:

- `DATABASE_URL`: Transaction pooler, port **6543**. Keep `pgbouncer=true&connection_limit=2&sslmode=require&connect_timeout=30` as query parameters (use `&` after an existing `?`).
- `DIRECT_URL`: Session pooler, port **5432**, for Prisma migrations. Keep `sslmode=require&connect_timeout=30`. This works on IPv4 networks. A direct `db.PROJECT_REF.supabase.co:5432` URL also works where IPv6 or the project's IPv4 option is available.

The 30-second connection timeout allows more time for temporary pooler or network delays. Restart the app and worker after changing these environment values.

Both URLs must point to the same database. Replace the project reference, host/region, and database password with the project's values. URL-encode special characters in the password. Supabase API keys (`anon`, publishable, `service_role`, or secret) are not database passwords and are not used by this app. Keep these connection strings server-side.

Use the Supabase `postgres` database user from the connection dialog. The security migration enables row-level security without browser policies on all seven app tables, including OAuth sessions. The server's database owner can still access them. A custom database user requires separately configured permissions. Keep development and production projects separate.

## Initialize and run

Stop the app and worker before regenerating Prisma on Windows. After filling `.env`:

```powershell
npm run setup
npm run dev
# In another terminal, with the same environment:
npm run worker
```

`setup` generates the PostgreSQL client and applies the existing versioned Prisma migrations, including table protection. It does not transfer records from another database. Use `npm run db:migrate` for subsequent schema migrations and `npm run build` for builds. These commands target PostgreSQL.

For Vercel, set both URLs and the remaining values from `.env.vercel.example` in the project's Production environment. Use `npm run vercel:build` as the build command. Apply migrations separately as described in [Vercel deployment](vercel-deployment.md); Vercel uses cron instead of `npm run worker`.

## Preserving existing records

No existing database files or records are deleted by this configuration change. Keep the old database and `.env.before-supabase` until the new database is verified. Changing connection strings does not migrate data.

Before switching a running connector, stop the web app, cron, and workers that write to the old database, back it up, then transfer and verify sessions, settings, jobs, webhook receipts, review holds, inventory publication records, and the worker lease. Preserve IDs, timestamps, delivery references, JSON, and large user IDs. Do not enable a second connector while the original is processing orders.

For an existing PostgreSQL source, use a reviewed PostgreSQL dump/restore procedure for the app tables and Prisma migration history, leaving Supabase-managed schemas intact. For SQLite, use a separate typed data-transfer step after creating the target tables. Neither transfer has been run: the source and target credentials must be supplied first. Do not resume sync against an empty Supabase database when preserving existing records.

## Tests

`npm test` continues to use a disposable SQLite database, not Supabase. Stop the app and worker first. Run `npm run setup` afterward (or `npm run build` to regenerate without applying migrations) before restarting the app. These tests do not verify Supabase connectivity, PostgreSQL transactions, or row-level security.

References: [Supabase with Prisma](https://supabase.com/docs/guides/database/prisma), [Prisma 6 and Supabase](https://www.prisma.io/docs/orm/v6/overview/databases/supabase).

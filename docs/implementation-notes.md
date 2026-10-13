# Implementation checks

The connector is implemented locally for `aea082-3.myshopify.com` and `https://timyinc.odoo.com`. No live inventory writes or production deployment were performed.

Final verification: 60 automated tests across 10 files passed. Type checking, lint, and production build passed. The tests use a disposable SQLite database and mocked Shopify/Odoo boundaries. App and worker startup, invalid-webhook authentication rejection, fresh migrations, and existing-database preservation were also checked.

An independent review identified seven issues, all addressed with regression coverage: Odoo 19 move fields, unit lookup permissions, partial-refund accounting, repeated cleared events, visibility of older blocked orders, full delivery/reservation source validation, and Shopify query cost. Shopify reads paginate complete orders and allocations; a failed later page cannot queue a partial order or advance the recovery checkpoint.

The project directory has no Git repository, so there is no commit or pull request. The implementation uses the official Shopify React Router template and retains the existing app identity. Unused demo product creation and code generation were removed. The SDK is pinned to 3.0.1 because the installed 3.0.2 package had incomplete TypeScript entry files.

Uncertain external writes require manual review. SQLite records and a worker lease protect recovery and concurrent local workers; they cannot provide an atomic transaction across Shopify and Odoo. Production needs persistent database storage, backups, and the live acceptance procedure in [README](../README.md).

Live API compatibility with your credentials and Odoo configuration, Docker image execution, and dependency security audit remain unchecked. Refunds, cancellations, and returns require manual Odoo correction and confirmation of the affected publishing holds.

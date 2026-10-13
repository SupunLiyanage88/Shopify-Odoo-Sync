# Implementation checks

The connector is implemented locally for `aea082-3.myshopify.com` and `https://timyinc.odoo.com`. No live inventory writes or production deployment were performed.

Final verification: 60 automated tests across 10 files passed. Type checking, lint, and production build passed. The tests use a disposable SQLite database and mocked Shopify/Odoo boundaries. App and worker startup, invalid-webhook authentication rejection, fresh migrations, and existing-database preservation were also checked.

An independent review identified seven issues, all addressed with regression coverage: Odoo 19 move fields, unit lookup permissions, partial-refund accounting, repeated cleared events, visibility of older blocked orders, full delivery/reservation source validation, and Shopify query cost. Shopify reads paginate complete orders and allocations; a failed later page cannot queue a partial order or advance the recovery checkpoint.

The project directory has no Git repository, so there is no commit or pull request. The implementation uses the official Shopify React Router template and retains the existing app identity. Unused demo product creation and code generation were removed. The SDK is pinned to 3.0.1 because the installed 3.0.2 package had incomplete TypeScript entry files.

Uncertain external writes require manual review. SQLite records and a worker lease protect recovery and concurrent local workers; they cannot provide an atomic transaction across Shopify and Odoo. Production needs persistent database storage, backups, and the live acceptance procedure in [README](../README.md).

Live API compatibility with your credentials and Odoo configuration, Docker image execution, and dependency security audit remain unchecked. Refunds, cancellations, and returns require manual Odoo correction and confirmation of the affected publishing holds.

## Live test progress, 2026-10-13

On `supunliyanage.odoo.com`, Shopify SKU `1006200L` was put into the standard Odoo Reference field; a Studio property labelled Internal Reference had previously held the value instead. Odoo Online uses an optional tracking selection where empty means quantity-only tracking, and `uom_id` on stock moves and lines. The connector now verifies these formats using field metadata and retains lot/serial and exact-unit checks.

Paid test order `18944141754732` initially failed creation because the legacy stock move unit field was absent. Sync was paused, the original held job was inspected, and no delivery or outgoing move existed. After correcting the unit field detection and proving the original invalid-field payload could not create the delivery, the original job was recovered with an exclusive worker lease. Delivery `WH/OUT/00002` (ID 1) reached Done and Odoo stock changed from 20 to 19. Reprocessing the completed job left one Done delivery and stock 19. The corrected worker was restarted; reverse publishing stays disabled.

Verification after the unit-field fix: 65 isolated tests passed, plus type checking, lint, and production build. Reverse publication, returns/refunds, and outage recovery still require the remaining live acceptance steps. Docker and dependency audit remain unchecked.

Windows startup correction: normal pre-dev and container startup now migrate the database without regenerating Prisma's client. Client generation remains in explicit setup and happens during the Docker build. This avoids EPERM when a running worker has the engine DLL loaded. The migration command succeeded while the worker's DLL was confirmed loaded; schema/dependency changes still require stopping both processes before setup.

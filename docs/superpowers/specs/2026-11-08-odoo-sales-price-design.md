# Odoo Sales Price → Shopify

Status: proposed design for review; no implementation authorized yet.

## Confirmed requirement

Sync prices one way from Odoo to existing Shopify variants. The user confirmed that Odoo Sales Price is the source. Odoo pricelists and cost prices are not sources.

## Proposed behavior

- Read `product.product.lst_price` in the mapped company's context and the product's normal unit. This includes template Sales Price plus variant attribute extras; do not use template `list_price` alone.
- Match exact Shopify SKU to active Odoo Internal Reference within the mapped company or shared products. Missing or duplicate matches on either side are blocked per SKU.
- Read Shopify variants independently of inventory levels. Price eligibility must not inherit the inventory resolver's lot/serial, kit, or stock-tracking restrictions. Exclude gift cards from this first version.
- Copy the numeric Sales Price to Shopify's base variant `price`, rounded to the store currency's precision using decimal arithmetic. Require the Odoo company currency to match Shopify's store currency.
- Reject missing, non-finite, negative, and zero target prices. Zero-price products remain blocked and visible in preview; support for free products is outside this first version.
- Do not calculate taxes or convert currencies. Preview and enable acknowledgement must explain that Odoo and Shopify need compatible tax-inclusive/exclusive pricing conventions.
- Use the existing approximately 60-second worker, with a separate `pricePublishing` switch defaulting to false. Existing master sync enablement and valid company mapping are prerequisites; inventory publishing need not be enabled.
- Add a read-only price preview showing SKU, current Shopify price, proposed price, currency, and blocking reason. Require a successful preview with at least one valid row and explicit acknowledgement before enabling.
- Recheck currency, matching, permissions, master enablement, price enablement, installation, and worker lease before writes. A past preview never authorizes invalid current data.
- Group changed variants by Shopify product and use bounded `productVariantsBulkUpdate` batches with `allowPartialUpdates: false`. Send only variant IDs and prices. Handle API errors and mutation `userErrors` explicitly.
- Persist attempted changes and results; read back after uncertain writes before deciding whether to retry. Re-read source prices on the next cycle rather than replaying stale prices. Failed price publication must not prevent order or inventory processing.
- Master disable, uninstall, reinstall, and company mapping changes reset price publishing and its preview. A dedicated price disable leaves other sync features running.
- Show recent price updates and price errors separately from inventory/order errors. Avoid logging unchanged prices each cycle.

## Approaches

Recommended: automatic publication in the existing worker, with an independent switch and preview. This reuses the current scheduling and single-worker lease.

Alternative: manual-only price publication. Smaller operational scope, but subsequent Odoo edits would need manual publication. This is not the recommended default.

## Limits and risks

Existing one-store/company configuration remains. No new dependencies, product creation, pricelist rules, compare-at prices, discounts, Markets/B2B prices, currency conversion, or tax conversion. Odoo is authoritative: manual Shopify price edits are overwritten on the next successful cycle. There is no cross-system atomic transaction or price compare-and-set guarantee; a concurrent Shopify price edit may be overwritten. Prices already charged on orders are not rewritten.

## References

- Odoo 19 variant Sales Price computation: https://github.com/odoo/odoo/blob/19.0/addons/product/models/product_product.py
- Shopify mutation and required `write_products` scope: https://shopify.dev/docs/api/admin-graphql/2026-10/mutations/productVariantsBulkUpdate

# Cart Functional & Validation Checklist

Read this reference **only** when the requirement covers a shopping cart, mini-cart drawer, or cart-to-checkout handoff.

> [!IMPORTANT]
> **Anti-scope-creep rule**: Apply only cart features present in the requirement (e.g. omit guest-to-member merge if the app requires login before adding to cart). Record unstated behaviors (e.g. stale price/stock refresh, cross-tab sync) as `@assumption` or Open Questions per Phase 2 rule 1.

## 1. Positive

- **Add & line-item accuracy**: Adding from PDP increments cart badge and displays accurate name, variant, image, unit/line price, and quantity.
- **Merging rules**: Different products or same product with **different** variants create separate rows; same product with the **same** variant increments quantity instead of duplicating rows.
- **Quantity & totals**: Incrementing/decrementing updates line subtotal and cart total accurately (`total === sum(subtotals)`); currency formatting is consistent.
- **Remove item & empty state**: Removing an item updates total and badge; removing the last item transitions cleanly to the empty state with a "Shop / Browse" CTA and disables/hides Checkout.
- **Persistence & guest merge**: Cart persists across page reload and closing/reopening a tab; logging in after adding items as a guest follows the exact AC-defined rule (e.g., merges guest items into the member cart summing matching SKUs, OR replaces/preserves per AC — never write an ambiguous "preserves or merges" `Then`; if AC is silent, tag `@blocked` with a concrete `(Recommended)` `Then`).
- **Mini-cart ↔ `/cart` parity**: Cart drawer and full cart page show identical items, quantities, and totals.

## 2. Negative & Edge Cases

- **Invalid quantities**: `0`, negative, decimal, non-numeric, or extreme values (`99999`) follow the exact AC-defined outcome (e.g., rejected with validation error, OR clamped to the AC min/max bound — never write an ambiguous "rejected or clamped" `Then`; if AC is silent, tag `@blocked` with a concrete `(Recommended)` `Then`).
- **Stock ceiling**: Attempting to exceed available stock shows a clear message and caps quantity at available stock.
- **Rapid updates**: Fast repeated `+`/`-` clicks do not cause race conditions or wrong final totals.
- **Stale product / price / stock**: Product deleted, out of stock, or repriced after being added to cart surfaces a clear warning/update and blocks checkout when unfulfillable.
- **Multi-tab consistency**: Cart changes in one tab reflect accurately in another tab after refresh.
- **Large cart & offline**: Cart with many items (20+) stays responsive; adding/updating while offline shows an error rather than ghost items.

## 3. Security & Data Integrity (`@api` where applicable)

- **Server-side authority**: Client-modified price or quantity in network requests/DevTools is ignored or rejected; server computes final totals.
- **Invalid product/variant IDs**: Non-existent or tampered IDs in add/update requests are rejected (`400`/`404`).
- **Cart isolation & storage hygiene**: Guest carts are not accessible by other users; `localStorage`/cookies store no sensitive personal or payment data.

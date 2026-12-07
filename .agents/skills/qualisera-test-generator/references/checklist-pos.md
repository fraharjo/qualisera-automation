# POS & Cashier Operations Checklist

Read this reference **only** when the requirement covers a Point-of-Sale (POS) terminal, cashier register, shift management, or multi-channel food/retail order counter.

> [!IMPORTANT]
> - **No duplication with `checklist-cart.md`**: For generic cart add/remove/quantity/subtotal behavior, follow [checklist-cart.md](checklist-cart.md) instead of repeating it here.
> - **AC-first business rules**: All numeric limits, markup percentages, rounding modes (half-up, floor, ceiling, nearest 100/500), cash-drawer limits, and shift policies **must come from the AC**, never from this checklist. If an AC omits a rule, apply Phase 2 rule 1 (`@assumption` or `@blocked` with a concrete `(Recommended)` `Then`).

## 1. Catalog & Stock Contention
- **Out-of-stock menu items in catalog**: Unavailable items display the exact out-of-stock state defined by the AC (e.g., disabled CTA or out-of-stock badge) and cannot be added to an order.
- **Concurrent stock contention across cashiers (`@concurrency`)**: Two cashiers simultaneously attempting to sell the last remaining unit(s) of an item must not oversell; one transaction succeeds and the second receives a deterministic insufficient-stock rejection per the AC.

## 2. Payment & Order Integrity
- **Double payment prevention (`@concurrency`)**: Rapid double-tap on Pay/Confirm, retry after network timeout, or duplicate webhook/callback must result in exactly one settled payment and one receipt (idempotency enforced per AC).
- **Cart state on refresh, logout, and session expiry (`@lifecycle`)**: Verify the exact AC-defined persistence or clearing behavior for an active unpaid order when the browser/app refreshes, the cashier logs out, or the session expires mid-order.
- **Food-delivery / ojol channel pricing (markup & rounding)**: Verify channel-specific markup calculation and rounding precision against the AC formula on single items, multi-quantity lines, modifiers/add-ons, discounts, and order totals (no off-by-1 rounding drift between line sum and grand total).

## 3. Cash Drawer & Shift Lifecycle
- **Cash-out / petty cash withdrawal**: Recording cash-out requires the AC-defined mandatory fields (amount, reason/category, optional authorization), validates against invalid/zero/negative amounts or drawer balance rules, and accurately reduces expected closing cash.
- **Cashier shift close (tutup kasir)**: Closing a shift reconciles opening float + cash sales - cash-out against counted cash, records variance (over/short) per the AC, and locks the shift summary.
- **Transactions after cashier shift is closed**: Attempting to create an order, accept payment, or record cash-out after the shift is closed must be rejected with the AC-defined state error until a new shift is opened (also verify server-side enforcement via `@api` when applicable).

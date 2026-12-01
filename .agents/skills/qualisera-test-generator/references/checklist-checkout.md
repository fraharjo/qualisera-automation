# Checkout, Payment & Post-Order Functional Checklist

Read this reference **only** when the requirement covers checkout, shipping calculation, order creation, payment gateway handoff, or post-order lifecycle. Combine with [references/payment-rules.md](references/payment-rules.md) when money moves.

> [!IMPORTANT]
> **Anti-scope-creep rule**: Apply only flows present in the requirement (e.g. skip promo/voucher or courier selection if flat-rate shipping without vouchers is specified). Record unstated behaviors (e.g. expired-order stock release, concurrent last-stock purchase) as `@assumption` or Open Questions per Phase 2 rule 1.

## 1. Positive — Checkout & Payment

- **Guest & member flows**: Supported checkout modes (guest and/or logged-in member) reach payment cleanly; logged-in members get prefilled profile/saved address that remains editable.
- **Address, shipping & totals**: Valid recipient + shipping details calculate shipping fee; changing courier/address recalculates shipping and total; order summary matches cart items, quantities, prices, shipping, and total.
- **Promo / voucher** *(only if in requirement)*: Valid promo applies exact discount to total.
- **Payment handoff & methods**: Each supported payment method (VA, QRIS, e-wallet, card) opens payment instructions with exact total; unsupported methods (e.g. COD when excluded) are absent.
- **Payment outcomes**:
  - **Paid**: Order status updates to Paid, confirmation page/order number/email appear, cart clears, and stock decrements.
  - **Expired**: Past payment deadline, order expires and reserved stock is released.
  - **Failed / cancelled**: User can retry payment or cancel without creating duplicate orders.

## 2. Negative — Form Validation & Flow Resilience

- **Form validation**:
  - Empty submit shows per-field errors with consistent copy and focuses/scrolls to the first invalid field.
  - Invalid email (no `@`, spaces), invalid phone (letters, too short/long, local formats `+62`/`08`/`62`), invalid postal code (letters, wrong digit count), whitespace-only or overlong address, out-of-coverage area *(if restricted)*.
  - Valid names with apostrophes/punctuation (`D'Arcy`) accepted; leading/trailing whitespace trimmed.
- **Flow edge cases**:
  - Direct `/checkout` access with empty cart redirects to cart or shows empty-cart guard (never errors).
  - Out-of-stock or price change between cart and checkout blocks/warns clearly before order creation.
  - **Idempotency**: Rapid double-click on Pay/Place Order, page refresh, or browser Back on payment screen does not create duplicate orders or duplicate charges.
  - **Concurrency**: Two users purchasing the last 1 unit of stock simultaneously → at most one succeeds; the other gets a clear out-of-stock error.
  - **Session expiry & offline**: Expired session mid-checkout prompts re-login without silently losing data; network failure on submit shows recoverable error with no half-created order.

## 3. Security & Authorization (`@api` where applicable)

- **Server-side pricing**: Tampering item price, shipping fee, or total in checkout requests is rejected or recalculated strictly by the server.
- **IDOR protection**: Accessing or modifying another user's order ID, confirmation URL (`/orders/<other-id>`), or saved address ID is rejected (`401`/`403`/`404`).
- **Input safety**: Markup/SQL-like strings (`<script>alert(1)</script>`, `' OR 1=1 --`) in name, address, or notes are safely escaped/rejected.
- **Payment & webhook security**: Checkout/payment runs over HTTPS without raw card data touching app servers; payment webhooks verify provider signature so status cannot be spoofed from client.
- **PII & promo abuse**: Personal data (address, phone) does not leak in URLs/console; invalid, expired, reused, or disallowed stacked promo codes are rejected *(if promos exist)*.

## 4. Post-Order Lifecycle *(when in requirement)*

- Order confirmation email/notification matches items, total, and address.
- Order status transitions accurately in account history (`Pending Payment` → `Paid` → `Packed` → `Shipped` / `Cancelled` / `Expired`) with tracking number when shipped.
- Stock decrements on order/payment and restores on cancellation or expiry.
- Clear path for cancellation or support/returns (e.g. Cancel button, WhatsApp admin, Return policy link).

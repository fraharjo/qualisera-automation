# Live Web Security & UX Audit Checklist

Consult this reference when auditing a live web application (browser exploratory QA, DevTools/Network inspection, or direct API checks). Items here focus on non-Gherkin security, browser-behavior, and UX quality checks that complement the six core quality pillars.

> [!NOTE]
> For rate-limiting or brute-force checks on shared/dev environments, confirm with the user before sending high-volume requests or creating multiple dummy accounts; otherwise record them under `Needs verification`.

## 1. Web Auth Security (Browser, Session & API)

- **Session Cookie Flags**: Inspect `Set-Cookie` on login/register for `HttpOnly`, `Secure`, and `SameSite` (`Lax` or `Strict`).
- **Post-Logout Token Revocation**: Verify that replaying an old session cookie/token captured before logout is rejected by protected API endpoints (flag if stateless token remains valid until expiry).
- **Post-Logout Back Button (bfcache)**: After logout, click browser Back and confirm authenticated account data is not shown from history cache.
- **Open Redirect Protection**: Probe common redirect parameters (`?redirect=https://example.com`, `?next=//evil.com`, `?callbackUrl=...`) on login/logout routes to ensure external redirects are rejected.
- **Cache-Control on Sensitive Endpoints**: Confirm `/api/auth/*`, `/api/checkout`, and account/order endpoints return `Cache-Control: no-store` (not `public`).
- **Sensitive Data Exposure**: Confirm passwords never appear in URLs, API responses (no `passwordHash` or excessive PII), or browser `console` logs.
- **Anti-Account-Enumeration**: Compare status codes and error messages across Login (unregistered email vs wrong password), Forgot Password, and Register (note Register `409` as a product UX vs security trade-off).
- **Rate Limiting / Lockout**: Check for HTTP `429` or lockout behavior on repeated failed logins (5–10 attempts) and rapid registration *(verify safely or mark `Needs verification`)*.

## 2. Form, Keyboard & Browser UX

- **Keyboard Navigation**: Verify `Enter` submits active forms and `Tab` focus order moves logically across inputs, toggles, and buttons.
- **Submit Protection & Loading State**: Verify the submit button enters a loading/disabled state during in-flight requests so rapid double-clicks cannot trigger duplicate submissions.
- **Autofill & Password Manager (`autocomplete`)**: Inspect DOM inputs for proper `autocomplete` attributes (`email`, `current-password`, `new-password`, `name`, `tel`, `street-address`, `address-level2`, `postal-code`).
- **Tab-Switch State Hygiene**: When switching between Login and Register tabs, confirm password values and "Show password" visibility toggles are reset to hidden/empty.
- **Empty-Field Copy Consistency**: Verify all mandatory fields use a consistent pattern when submitted empty (e.g. `"... wajib diisi."` rather than mixing with `"minimal X karakter"`).
- **Mobile & Floating Widget Overlap**: Test desktop (`1280×900`) and mobile (`375×812`) for zero horizontal overflow (`scrollWidth <= innerWidth`) and ensure floating buttons (e.g. chat/WhatsApp) do not obscure product titles or CTAs.

## 3. E-Commerce Quick Checks *(when auditing Search, PLP, PDP, Cart, Checkout)*

- **Search Promise vs Reality**: Verify search indexes every attribute advertised in its placeholder (e.g. product title, category, variant color), supports keyboard focus/`Esc` close, and trims whitespace cleanly in URLs.
- **PLP vs PDP Price & Sort Parity**: Audit PLP card prices against PDP effective variant prices so catalog display and price sorting never diverge from actual checkout prices; check hover secondary images do not break on mobile and cards have no layout shift.
- **Mobile Filter Drawer**: Confirm mobile filter drawer/modal opens, closes, and applies/resets cleanly at `375px`.
- **PDP SEO, Media & Back Navigation**: Verify unique `<title>`, meta description, and Open Graph tags per product, filled image `alt` attributes, accurate WhatsApp/"Tanya Admin" product prefill, and that browser Back returns to PLP with filter/sort/scroll intact.
- **Server-Side Price & Qty Integrity**: Confirm client-tampered prices or invalid quantities are rejected or recalculated by the server.
- **Stock Cap Enforcement**: Verify quantity controls disable at max stock across PDP, Cart Drawer, and `/cart`, and remaining stock reflects items already in cart.
- **Destructive Cart Decrement**: Check whether clicking `-` at quantity `1` deletes the item immediately without confirmation/Undo when a separate trash button already exists.
- **Checkout Account-Creation Parity**: If Checkout offers optional account creation, verify its password policy, confirmation, and visibility toggle match the main Register page.
- **Checkout UX, Links & Storage Hygiene**: Verify checkout step/back navigation preserves input, shipping/total stay visible before payment (no surprise fees), T&C/Privacy/Return links open cleanly, `localStorage`/cookies hold no sensitive PII, and `/orders/[id]` cannot be accessed across accounts (IDOR).

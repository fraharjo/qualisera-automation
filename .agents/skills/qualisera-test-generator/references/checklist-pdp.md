# Product Detail Page (PDP) Functional Checklist

Read this reference **only** when the requirement covers a product detail page (PDP), variant selection, or add-to-cart flows.

> [!IMPORTANT]
> **Anti-scope-creep rule**: Apply only controls and sections present in the requirement. Record unstated behaviors (e.g. guest vs logged-in add-to-cart, stale cart stock handling) as `@assumption` or Open Questions per Phase 2 rule 1.

## 1. Positive — Content & Navigation

- **PLP ↔ PDP parity**: Product title, effective price, badges, and primary image match the PLP card.
- **Complete product details**: Description, material/care, size guide, shipping/return info render completely without truncation; info links (e.g. shipping, returns) navigate to valid pages.
- **Gallery & zoom**: Switching thumbnails, next/prev arrows, and zoom/lightbox modal work and reflect accurate image counts; images match the product.
- **Breadcrumb**: Displays accurate hierarchy and navigates back to the parent category.
- **Contact / WhatsApp CTA** *(if present)*: Opens with prefilled message referencing the correct product name/variant.

## 2. Positive — Variants & Add to Cart

- **Variant switching**: Selecting color/size updates SKU, effective price, stock status, and variant image (if applicable) immediately.
- **Add to cart**: Cart badge increments and cart item reflects exact product, variant (color/size), quantity, and unit/line price.
- **Cart line-item merging rules**: Same product with a **different** variant creates a separate cart row; same product with the **same** variant increments existing quantity instead of duplicating the row.
- **Quantity controls**: Increment (`+`) and decrement (`-`) respect min (`1`) and max available stock (accounting for quantity already in cart); subtotal updates accurately.
- **Out-of-stock state**: Add-to-cart button is disabled with a clear out-of-stock or max-in-cart label.

## 3. Negative & Edge Cases

- **Unselected variant** *(when no default variant is pre-selected)*: Clicking Add to Cart prompts clear inline validation.
- **Invalid quantity**: `0`, negative, decimal, non-numeric, or above-stock quantities follow the exact AC-defined outcome (e.g., rejected with inline validation error, OR clamped to the AC min/max bound — never write an ambiguous "rejected or clamped" `Then`; if AC is silent, tag `@blocked` with a concrete `(Recommended)` `Then`).
- **Rapid double-click on Add to Cart**: Does not exceed stock or create unintended duplicate entries.
- **Invalid / malformed slug**: Non-existent slug (`/products/nonexistent`) shows a clean 404 page with a recovery link; uppercase or special-char slugs redirect or 404 cleanly (never HTTP 500).
- **Stale cart / stock change**: Product deleted or stock reduced while in cart surfaces a clear message in cart/checkout.
- **Long text / missing image / slow network**: Layout stays intact and never renders `NaN` or empty prices.

## 4. Security & Server Integrity (`@api` where applicable)

- **Server-side price authority**: Modifying price in client requests/DevTools is ignored—final price and totals are calculated strictly on the server.
- **Server-side qty & variant validation**: Manipulated product/variant IDs or invalid quantities (0, negative, exceeding stock) are rejected by the server.
- **Content XSS safety**: Rendered product names and descriptions are safely escaped.
- **Access rules**: Guest PDP viewing and add-to-cart follow business rules cleanly.

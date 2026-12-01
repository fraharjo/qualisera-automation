# Catalog, Filter & Sort (PLP) Functional Checklist

Read this reference **only** when the requirement covers a product listing page (PLP), category browsing, filtering, sorting, or pagination.

> [!IMPORTANT]
> **Anti-scope-creep rule**: Apply only filters, sort modes, and pagination behaviors present in the requirement (e.g. omit price-range or pagination scenarios if the feature has none). Record unstated behaviors (e.g. out-of-stock visibility, tie-breaker sort order) as `@assumption` or Open Questions per Phase 2 rule 1.

## 1. Positive — Filter

- **Catalog & category parity**: `/shop` total count matches advertised totals (e.g. homepage *"View All (N)"*); each category route contains only items from that category; category counts sum to total when categories are mutually exclusive.
- **Individual filters**: Each available filter (category, size, color, price range, availability) returns only items matching that criterion.
- **Combined filters**: Applying multiple filters simultaneously (e.g. category + size + color) returns only items matching **all** active criteria.
- **Partial clear & full reset**: Removing one active filter widens results accurately; Reset All restores the full unfiltered catalog.
- **Result count sync**: Displayed item count updates accurately to match rendered cards after every filter change.

## 2. Positive — Sort

- **Newest / chronological**: Orders items by creation/release date as defined.
- **Numeric price sort**: Ascending and descending price sorts order **numerically** (e.g. `Rp 115.000` < `Rp 1.250.000`, never lexicographically) and match effective PDP prices.
- **Other sort modes** *(only if in requirement)*: Alphabetical (A–Z / Z–A) and Best Seller (consistent with badges).
- **Filter + Sort independence**: Changing sort preserves active filters, and changing filters preserves active sort.

## 3. Negative & Edge Cases

- **Zero-result filter combination**: Impossible filter combination displays a clear empty state with a Reset / View All CTA.
- **Invalid price range** *(if price filter exists)*: Inverted range (`min > max`), negative values, or non-numeric input rejected or normalized cleanly.
- **Malformed URL parameters**: Arbitrary query params (`?sort=abc`, `?sort=`, `?page=-1`, `?page=999`, unknown color/size) fall back cleanly to default or 404—never HTTP 500.
- **URL persistence & history**: Active filters/sort survive page refresh, browser Back, and browser Forward in sync with the URL.
- **Rapid filter clicks**: Clicking filters rapidly does not cause race conditions where an older response overwrites newer results.
- **Equal-price stability & out-of-stock**: Items with identical prices keep a deterministic order; out-of-stock items follow defined display/sort rules.
- **Pagination / load more** *(only if in requirement)*: No duplicate or skipped items across page boundaries.

## 4. Security & Data Exposure

- Manipulated URL parameters (`?category=<script>`, `?price=1' OR 1=1`) do not cause server errors or unescaped reflection.
- Query manipulation does not expose draft, archived, or inactive products.

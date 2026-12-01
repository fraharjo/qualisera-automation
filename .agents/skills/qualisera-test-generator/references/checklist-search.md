# Search Functional & Validation Checklist

Read this reference **only** when the requirement covers product/content search.

> [!IMPORTANT]
> **Anti-scope-creep rule**: Apply only items relevant to the search capabilities stated in the requirement (e.g. skip autocomplete or bilingual synonym scenarios if not in scope). Record unstated behaviors (e.g. accent folding, synonym support) as `@assumption` or Open Questions per Phase 2 rule 1.

## 1. Positive

- **Exact & partial match**: Exact product/entity name and partial substrings return matching, relevant results.
- **Case & diacritic insensitivity**: Mixed-case queries (`SKIRT`, `sKiRt`) and accented vs unaccented queries (`AMRÉ` vs `amre`) return consistent results.
- **Attribute coverage**: Every attribute advertised in the search UI/placeholder (e.g. title, category, variant color) is searchable.
- **Bilingual / synonym keywords** *(if in scope)*: Local-language and English terms (e.g. `rok` vs `skirt`, `celana` vs `pants`) behave per requirement.
- **Result navigation & count**: Displayed result count matches rendered items; clicking a result opens the exact corresponding detail page.
- **Trigger & entry-point parity**: Pressing `Enter` and clicking the Search button produce identical results; search works from any page (home, PLP, PDP, cart).

## 2. Negative & Edge Cases

- **Empty & whitespace-only**: Submitting empty or whitespace-only input does not error (no-op or clear prompt).
- **Length boundaries**: 1-character query does not crash; very long query (500+ chars) does not return HTTP 500 or break layout.
- **No-results empty state**: Non-matching query (`zzzzzz`) displays a clear empty state with recovery CTA (reset / view all), not a blank page.
- **Whitespace trimming**: Leading, trailing, or repeated spaces (`  skirt  `) are trimmed cleanly in query execution and URL.
- **Special characters & encoding**: Queries containing `%`, `&`, `#`, `?`, `/`, `"` are URL-encoded properly without breaking routing; emoji and non-Latin characters are handled safely.
- **Rapid repeated submit**: Multiple fast clicks on Search do not cause overlapping/stale result races.
- **Slow / offline network** *(if in scope)*: Shows loading state and recoverable error message on failure.

## 3. Input Safety (Security)

- Markup / script-like payloads (`<script>alert(1)</script>`, `<img src=x onerror=alert(1)>`) and SQL-like strings (`' OR 1=1 --`, `"; DROP TABLE--`) render as plain escaped text (including in reflected labels like *"Results for: ..."*) with no execution or database error.
- Search requests do not leak sensitive user data in query parameters or payloads.

## 4. State & URL Integrity

- Query remains visible in the search input or active search chip after results load.
- Search result URLs are shareable and survive browser refresh, Back, and Forward without losing state.
- Autocomplete dropdown *(only if in requirement)*: debounced requests, Arrow Up/Down navigation, `Enter` selects item, `Esc` closes.

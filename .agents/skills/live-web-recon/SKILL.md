---
name: live-web-recon
description: >-
  Inspects a live or staging web application URL (HTML, routes, client-side validation
  schemas, DOM locators, and API endpoints) to produce a verified, shift-left technical
  specification at requirements/inputs/<feature>/live-spec.md before test design begins.
  Also flags early shift-left anomalies such as input maxLength truncation, 404 routes,
  or missing testability attributes. Use whenever the user provides a live website URL to
  analyze or map before writing test cases, without a formal PRD or Jira ticket. Do not
  use to generate Gherkin feature files or Screen Objects directly (hand off to
  qualisera-test-generator) or to triage Allure test run failures (use
  allure-failure-triage).
metadata:
  version: "1.0"
---

# Live Web Recon (Shift-Left URL Inspector)

Collects ground-truth technical facts directly from a live or staging web application so downstream test design (`qualisera-test-generator`) never invents routes, selectors, validation rules, or copy.

## Scope & Boundaries

- **Owns**: Read-only reconnaissance of a user-provided web URL — route probing, DOM locator extraction, client-side validation rule discovery, API endpoint mapping, sample test entity discovery (e.g. product slugs, variant IDs), and early shift-left anomaly detection.
- **Does NOT own**:
  - Generating `test-matrix.md`, `.feature`, `.screen.ts`, or `.steps.ts` → hand off `live-spec.md` to `qualisera-test-generator`.
  - Promoting suites to `features/` → hand off to `qualisera-suite-promoter`.
  - Auditing subjective UX polish or writing developer chat messages → hand off to `app-quality-advisor`.

## Safety & Ethics Rules

- Only inspect URLs explicitly provided by the user.
- Perform strictly **read-only** inspection (`GET` HTML pages and public client JS bundles). Never submit destructive mutations, brute-force logins, or bypass auth/CAPTCHAs during recon.
- Never print or store real user secrets in `live-spec.md`.

## Workflow

### Step 1 — Route & Entry-Point Mapping
Check the main entry routes relevant to the user's requested features (e.g. `/`, `/account`, `/login`, `/register`, `/shop`, `/products/<slug>`, `/cart`, `/checkout`) using HTTP status checks (`curl -s -o /dev/null -w "%{http_code}"`). Record:
- Active `200` routes vs `404` / redirected routes.
- Active HTML language (`<html lang="...">`) and page titles.

### Step 2 — DOM & Client Bundle Inspection
Fetch the public HTML and relevant frontend script chunks into `/tmp/` and parse them locally (inside the sandbox) to extract:
1. **Verified DOM Locators**: Exact `#id`, `aria-label`, `role`, `placeholder`, `type`, `maxLength`, and button/tab labels. Note parent/wrapper nesting (e.g. `<div class="relative">` around password inputs with visibility toggles so Screen Objects traverse the right parent level).
2. **Client Validation Rules & Exact Copy**: Min/max length, regex patterns, trimming/normalization rules, and exact Indonesian/English inline error strings.
3. **API Endpoints**: Observed frontend `fetch(...)` endpoints and HTTP methods (e.g. `POST /api/auth/login`, `POST /api/cart/validate`, `POST /api/checkout`).
4. **Sample Read-Only Test Data**: Safe sample slugs or active variant IDs visible in public catalog/PDP payloads.

### Step 3 — Shift-Left Anomaly Scan
Actively check for concrete technical defects before a single test is written:
- `maxLength` shorter than valid formatted inputs (e.g. `maxLength="16"` truncating `+62 812-3456-7890` before normalization).
- Silent truncation on critical fixed-length inputs (e.g. postal code `maxLength="5"` hiding 6-digit typos).
- Missing `data-testid` / `aria-label` on dynamic buttons or error banners.
- State retention quirks when switching tabs or modals.

### Step 4 — Write `live-spec.md` & Hand Off
Write the structured output to `requirements/inputs/<feature>/live-spec.md` containing:
1. Target URL, language, and verified route table.
2. Verified DOM selector table (with wrapper/nesting notes).
3. Observed validation rules & literal UI copy.
4. Observed API endpoints & sample public entities.
5. Shift-Left Observations / Potential Defects (`OBS-xx`) and Backend Open Questions (`OQ-xx`) that cannot be determined from client bundles alone.

Then inform the user that `requirements/inputs/<feature>/live-spec.md` is ready for `qualisera-test-generator`.

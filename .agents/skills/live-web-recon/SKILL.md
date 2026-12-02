---
name: live-web-recon
description: >-
  Inspects any live or staging web application URL (SaaS, dashboard, fintech, booking,
  e-commerce, CRUD portal, or marketing site) to map routes, DOM locators, client-side
  validation schemas, and API endpoints into a verified technical specification at
  requirements/inputs/<feature>/live-spec.md before test design begins. Flags early
  shift-left anomalies such as input maxLength truncation, broken 404 routes, or missing
  testability attributes. Use whenever the user provides a live website URL to analyze or
  map before writing test cases, without a formal PRD or Jira ticket. Do not use to
  generate Gherkin feature files or Screen Objects directly (hand off to
  qualisera-test-generator) or to triage Allure test run failures (use
  allure-failure-triage).
metadata:
  version: "1.1"
---

# Live Web Recon (Shift-Left URL Inspector)

Collects ground-truth technical facts directly from any live or staging web application (SSR or SPA: Next.js, Nuxt, React, Vue, Angular, or server-rendered HTML) so downstream test design (`qualisera-test-generator`) never invents routes, selectors, validation rules, or UI copy.

## Scope & Boundaries

- **Owns**: Read-only reconnaissance of a user-provided web URL across any domain — route probing, DOM locator extraction, client-side validation rule discovery, REST/GraphQL endpoint mapping, sample public entity discovery, and early shift-left anomaly detection.
- **Does NOT own**:
  - Generating `test-matrix.md`, `.feature`, `.screen.ts`, or `.steps.ts` → hand off `live-spec.md` to `qualisera-test-generator`.
  - Promoting drafts to `features/` → hand off to `qualisera-suite-promoter`.
  - Auditing subjective UX polish or writing developer chat messages → hand off to `app-quality-advisor`.

## Safety & Ethics Rules

- Only inspect URLs explicitly provided by the user.
- Perform strictly **read-only** inspection (`GET` HTML pages and public client bundles). Never submit destructive mutations, brute-force logins, or bypass auth walls or CAPTCHAs during recon.
- For auth-gated pages (e.g. private dashboards behind login), note them as auth-gated and ask the user for a UI dump, screenshot, or staging test account rather than probing restricted endpoints.
- Never store real secrets or personal data in `live-spec.md`.

## Workflow

### Step 1 — Architecture & Route Mapping
Probe the target base URL and candidate routes relevant to the requested feature(s) using read-only HTTP status checks (`curl -s -o /dev/null -w "%{http_code} -> %{redirect_url}"`). Record:
- Rendering model (SSR vs SPA) and active HTML language (`<html lang="...">`).
- Active `200` routes, redirects (`301`/`302`/`307`), auth-gated routes (`401`/`403`/redirect to login), and `404` routes.

### Step 2 — DOM, Validation & API Extraction
Fetch the public HTML and relevant frontend script chunks into `/tmp/` and parse them locally (inside the sandbox) to extract:
1. **Verified DOM Locators**: Exact `data-testid`, `#id`, `name`, `aria-label`, `role`, `placeholder`, `type`, `maxLength`, and button/tab/dialog labels. Document wrapper nesting (e.g. inputs wrapped inside `<div class="relative">` with icon buttons so Screen Objects traverse the right ancestor).
2. **Client Validation Rules & Exact Copy**: Validation library rules (HTML5, Zod, Yup, Joi, custom regex), min/max bounds, trimming/normalization behavior, and exact inline/banner error messages.
3. **Observed API Surface**: Frontend `fetch`/Axios/GraphQL endpoints and HTTP methods referenced by the feature.
4. **Public Test Entities**: Safe, read-only sample slugs, IDs, or catalog items visible in public responses (for test data setup).

### Step 3 — Shift-Left Anomaly Scan
Actively check for concrete technical defects before test generation begins:
- Input `maxLength` shorter than valid formatted user input (causing silent truncation before normalization).
- Silent truncation on fixed-length critical fields (e.g. postal codes, reference codes, PINs) that hides typos instead of triggering validation.
- Missing `data-testid` or `aria-label` on interactive controls, modals, tables, or error alerts.
- State-retention quirks when switching tabs, closing modals, or navigating back.

### Step 4 — Write `live-spec.md` & Hand Off
Write the verified findings to `requirements/inputs/<feature>/live-spec.md` containing:
1. Target URL, rendering model, language, and verified route table.
2. Verified DOM locator table (including nesting/wrapper notes).
3. Observed validation rules & literal UI copy.
4. Observed API endpoints & public sample entities.
5. Shift-Left Observations / Potential Defects (`OBS-xx`) and Backend Open Questions (`OQ-xx`) that cannot be verified from public client code alone.

Then inform the user that `requirements/inputs/<feature>/live-spec.md` is ready for `qualisera-test-generator`.

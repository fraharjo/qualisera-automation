---
name: qualisera-suite-promoter
description: >-
  Safely promotes approved BDD test drafts from generated/<feature>/ into production
  features/<feature>/ suites in Qualisera WebdriverIO projects. Audits and prevents
  cross-module duplicate Cucumber step definitions, invalid combined WDIO CSS+text
  selectors, double-quoted Scenario Outline Examples, and broken relative imports; wires
  platform-specific npm scripts in package.json, checks required .env keys without
  exposing secrets, and runs lint:tags, typecheck, and docs:generate. Use whenever the
  user asks to promote generated tests to features/, set up web/mobile runner scripts for
  a new module, or run pre-flight readiness checks before executing tests. Do not use to
  design new scenarios (use qualisera-test-generator) or analyze Allure failures (use
  allure-failure-triage).
metadata:
  version: "1.0"
---

# Qualisera Suite Promoter (Safe Promotion & Pre-Flight Guard)

Handles the promotion gate from `generated/<feature>/` to `features/<feature>/` cleanly so multi-module WebdriverIO + Cucumber suites run without ambiguous steps, broken imports, or silent tag skips.

## Scope & Boundaries

- **Owns**: Promoting approved drafts from `generated/<feature>/` to `features/<feature>/`, cross-module step deduplication audit, WDIO selector syntax audit, `Examples` double-quote check, import rewriting, `package.json` script wiring, `.env` key verification (zero secret printing), and post-promotion validation (`lint:tags`, `typecheck`, `docs:generate`).
- **Does NOT own**:
  - Designing new test matrices or generating initial drafts → handled by `qualisera-test-generator`.
  - Inspecting live URLs before test design → handled by `live-web-recon`.
  - Diagnosing failed Allure runs → handled by `allure-failure-triage`.

## Pre-Flight Audit (Run Before Copying)

1. **Draft Mechanical Check**: Run `npm run check:generated -- generated/<feature>` and confirm 0 errors.
2. **Double-Quoted `Examples` Check**: Scan `generated/<feature>/<feature>.feature` for `Scenario Outline` steps using `"<param>"` paired with quoted `Examples` cells (`| "value" |`), which causes Cucumber to look for `""value""` and fail as undefined steps. Normalize table cells (using explicit tokens like `empty_str` / `spaces_only` when whitespace matters).
3. **Invalid Combined Selector Check**: Scan `generated/<feature>/<feature>.screen.ts` for invalid WDIO selectors that mix a CSS ancestor with a WDIO text selector (e.g. `$('form button=Cari')`). Replace with valid pure CSS (`$('header form button[type="submit"]')`) or standalone text selector (`$('button=Cari')`).
4. **Cross-Module Duplicate Step Audit**: Scan all `shared/steps/**/*.steps.ts`, `features/**/steps/**/*.steps.ts`, and `generated/<feature>/<feature>.steps.ts` for duplicate `Given`/`When`/`Then` step patterns (remember Cucumber shares one global registry across `Given`/`When`/`Then`). Resolve every collision by reusing the existing step or scoping the new step wording before promoting.

## Promotion Steps

1. **Create Production Folders & Copy**:
   - `generated/<feature>/<feature>.feature` → `features/<feature>/features/<feature>.feature`
   - `generated/<feature>/<feature>.screen.ts` → `features/<feature>/pages/<feature>.screen.ts`
   - `generated/<feature>/<feature>.steps.ts` → `features/<feature>/steps/<feature>.steps.ts`
2. **Rewrite Relative Imports**:
   - In `pages/<feature>.screen.ts`: `../../shared/` → `../../../shared/`
   - In `steps/<feature>.steps.ts`: `./<feature>.screen` → `../pages/<feature>.screen` and `../../shared/` → `../../../shared/`
3. **Wire `package.json` Scripts**:
   Add platform-filtered runner script(s) if missing (always include the platform tag and `not @manual and not @blocked`):
   ```json
   "test:feature:<feature>:web": "wdio run wdio.web.conf.ts --cucumberOpts.tags=\"@feature-<feature> and @automated and @web and not @manual and not @blocked\""
   ```
   Ensure the target platform config (`wdio.web.conf.ts` / `wdio.android.conf.ts`) exists; if missing, scaffold it before finishing.
4. **Verify `.env` Readiness (Never Print Secret Values)**:
   Check that `.env` exists, has no duplicate keys overriding user values, and that required keys (`WEB_BASE_URL`, `TEST_STANDARD_USER`, `TEST_STANDARD_PASSWORD`, plus any module-specific env vars) are set to non-placeholder values. Print only `OK (set)`, `PLACEHOLDER/DEFAULT`, or `MISSING` — never print actual passwords or API keys.

## Post-Promotion Verification Gate

Run all three commands and confirm exit code `0`:
```bash
npm run lint:tags && npm run typecheck && npm run docs:generate
```

Report promoted file paths, newly added npm scripts, `.env` readiness status, and exact scenario counts extracted by `docs:generate`.

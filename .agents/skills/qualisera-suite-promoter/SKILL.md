---
name: qualisera-suite-promoter
description: >-
  Safely promotes approved BDD test drafts from generated/<feature>/ into production
  features/<feature>/ suites in Qualisera WebdriverIO and Appium projects (Web, Android,
  iOS). Audits and prevents cross-module duplicate Cucumber step definitions, invalid
  WDIO/Appium selectors, double-quoted Scenario Outline Examples, and broken relative
  imports; wires platform-specific npm scripts in package.json, validates required .env
  keys without exposing secrets, and runs lint:tags, typecheck, and docs:generate. Use
  whenever the user asks to promote generated tests to features/, set up web or mobile
  runner scripts for a new module, or run pre-flight readiness checks before executing
  tests. Do not use to design new scenarios (use qualisera-test-generator) or analyze
  Allure failures (use allure-failure-triage).
metadata:
  version: "1.1"
---

# Qualisera Suite Promoter (Safe Promotion & Pre-Flight Guard)

Handles the promotion gate from `generated/<feature>/` to `features/<feature>/` across **Web, Android, and iOS** so multi-module WebdriverIO + Appium + Cucumber suites run cleanly without ambiguous steps, broken imports, or silent tag skips.

## Scope & Boundaries

- **Owns**: Promoting approved drafts from `generated/<feature>/` to `features/<feature>/`, cross-module Cucumber step deduplication, Web/Mobile selector hygiene audit, `Examples` quoting audit, import rewriting, platform-specific `package.json` script wiring, safe `.env` verification (zero secret printing), and post-promotion validation (`lint:tags`, `typecheck`, `docs:generate`).
- **Does NOT own**:
  - Designing new test matrices or generating initial drafts → handled by `qualisera-test-generator`.
  - Inspecting live URLs before test design → handled by `live-web-recon`.
  - Diagnosing failed Allure runs → handled by `allure-failure-triage`.

## Pre-Flight Audit (Run Before Copying)

1. **Draft Mechanical Check**: Run `npm run check:generated -- generated/<feature>` and confirm 0 errors.
2. **Double-Quoted `Examples` Check**: Scan `generated/<feature>/<feature>.feature` for `Scenario Outline` steps using `"<param>"` paired with quoted `Examples` cells (`| "value" |`), which causes Cucumber to look for `""value""` and fail as undefined steps. Normalize table cells and use explicit tokens (e.g. `empty_str`, `spaces_only`) resolved in step code when whitespace matters.
3. **Platform Selector Audit**:
   - **Web (`@web`)**: Flag invalid combined CSS + WDIO text selectors (e.g. `$('form button=Submit')`) and replace with pure CSS (`$('form button[type="submit"]')`) or standalone WDIO text selectors (`$('button=Submit')`).
   - **Mobile (`@android`, `@ios`)**: Flag brittle raw XPath or hardcoded localized strings where `this.contract(...)`, `~accessibilityId`, or `this.getByI18n(...)` should be used.
4. **Cross-Module Duplicate Step Audit**: Scan all `shared/steps/**/*.steps.ts`, `features/**/steps/**/*.steps.ts`, and `generated/<feature>/<feature>.steps.ts` for duplicate `Given`/`When`/`Then` step patterns (Cucumber shares one global registry across `Given`, `When`, and `Then`). Resolve every collision by reusing the existing step or scoping the new step phrasing before promoting.

## Promotion Steps

1. **Create Production Folders & Copy**:
   - `generated/<feature>/<feature>.feature` → `features/<feature>/features/<feature>.feature`
   - `generated/<feature>/<feature>.screen.ts` → `features/<feature>/pages/<feature>.screen.ts`
   - `generated/<feature>/<feature>.steps.ts` → `features/<feature>/steps/<feature>.steps.ts`
2. **Rewrite Relative Imports**:
   - In `pages/<feature>.screen.ts`: `../../shared/` → `../../../shared/`
   - In `steps/<feature>.steps.ts`: `./<feature>.screen` → `../pages/<feature>.screen` and `../../shared/` → `../../../shared/`
3. **Wire Platform-Specific `package.json` Scripts**:
   Detect every platform tag present in `<feature>.feature` (`@web`, `@android`, `@ios`) and add the matching script(s) if missing (always include the platform tag and `not @manual and not @blocked`):
   - **Web**: `"test:feature:<feature>:web": "wdio run wdio.web.conf.ts --cucumberOpts.tags=\"@feature-<feature> and @automated and @web and not @manual and not @blocked\""`
   - **Android**: `"test:feature:<feature>:android": "wdio run wdio.android.conf.ts --cucumberOpts.tags=\"@feature-<feature> and @automated and @android and not @manual and not @blocked\""`
   - **iOS**: `"test:feature:<feature>:ios": "wdio run wdio.ios.conf.ts --cucumberOpts.tags=\"@feature-<feature> and @automated and @ios and not @manual and not @blocked\""`
   Verify that the referenced `wdio.<platform>.conf.ts` exists; if missing, scaffold it (or notify the user) before finishing.
4. **Verify `.env` Readiness (Never Print Secret Values)**:
   Check that `.env` exists, has no duplicate keys overriding later values, and that required keys for the detected platform(s) are set to non-placeholder values:
   - `@web`: `WEB_BASE_URL`, `WEB_BROWSER`, `HEADLESS`
   - `@android`: `ANDROID_APP_PATH`, `ANDROID_DEVICE_NAME`
   - `@ios`: `IOS_APP_PATH`, `IOS_DEVICE_NAME`
   - Shared/Auth (when used): `TEST_STANDARD_USER`, `TEST_STANDARD_PASSWORD`, plus any module-specific env vars.
   Report only `OK (set)`, `PLACEHOLDER/DEFAULT`, or `MISSING` — never print actual credentials or keys.

## Post-Promotion Verification Gate

Run all three commands and confirm exit code `0`:
```bash
npm run lint:tags && npm run typecheck && npm run docs:generate
```

Report promoted file paths, newly wired npm scripts, `.env` readiness status, and exact scenario counts extracted by `docs:generate`.

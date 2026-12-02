---
name: allure-failure-triage
description: >-
  Analyzes failed and broken WebdriverIO/Appium/Cucumber test runs from
  reports/allure-results/ (JSON results, stack traces, and attached failure screenshots)
  to classify each failure into Valid App Bug, Test Script/Selector Bug, or
  Environment/Data/Rate-Limit issue across Web, Android, and iOS. Proposes and applies
  targeted fixes for test script bugs on approval. Use whenever the user asks to inspect
  failed or broken test results, check whether a test failure is a valid app bug or a
  flaky/script issue, triage a smoke or regression run, or summarize valid app issues
  from Allure reports. Do not use for writing new test designs (use
  qualisera-test-generator) or broad UX audits/developer chat writeups (use
  app-quality-advisor).
metadata:
  version: "1.1"
---

# Allure Failure Triage

Turns raw `reports/allure-results/` failures (Web, Android, iOS, or API) into an evidence-backed triage report so QA engineers immediately know which failures are real product defects versus automation script or environment/data issues.

## Scope & Boundaries

- **Owns**: Post-run failure analysis of `reports/allure-results/*-result.json` and attached `.png` screenshots, root-cause classification across any application domain (SaaS, fintech, booking, e-commerce, internal tools, APIs), and targeted repair of broken test scripts.
- **Does NOT own**:
  - Designing new test matrices or generating Gherkin suites → hand off to `qualisera-test-generator`.
  - Promoting drafts from `generated/` to `features/` → hand off to `qualisera-suite-promoter`.
  - Writing broad UX audits, friendly developer chat messages, or formal tracker issue templates → hand off to `app-quality-advisor`.

## Workflow

### Step 1 — Inventory & Group All Results
Run a quick Node script over `reports/allure-results/*-result.json` to extract:
- Overall counts: `passed`, `failed`, `broken`, `skipped`.
- For every `failed` and `broken` result: scenario name, failed step, first 6–10 lines of `statusDetails.trace` (capturing `Expected` vs `Received` or WebDriver/Appium error type), and attached `.png` screenshot filenames.
- Group repeated root causes together (e.g., multiple `Scenario Outline` rows failing with `Step ... is not defined`, or multiple scenarios failing with the same driver/session error).

### Step 2 — Inspect Visual Evidence
Never guess from a stack trace alone when a screenshot is attached. Read the `.png` files in `reports/allure-results/` using `read_file` for every ambiguous, assertion, or element-not-found failure.

Look for visual root-cause signals:
- **Web**: rate-limit banners (`HTTP 429`), auth rejection alerts, stale/depleted test data banners, unexpected navigation (e.g. silent `maxLength` truncation letting a form submit), or visibly rendered error text missed by a wrong DOM traversal.
- **Mobile (Android / iOS)**: soft keyboard covering the submit button, unaccepted OS permission/system dialog, app crash / ANR / blank splash screen, wrong language/locale copy, or off-screen element needing scroll.

### Step 3 — Classify Every Failure Strictly

Assign each failure to exactly one bucket:

| Bucket | Criteria | Action |
| :--- | :--- | :--- |
| **🔴 Valid App Bug** | Expected behavior is confirmed, test data & locator are valid, and actual app/API behavior violates the contract (e.g. auth/session revocation failure, concurrency/idempotency duplicate record, server `500`, UI state race condition, silent input truncation on critical fields, mobile crash/ANR). | Report with Severity (`High`/`Medium`/`Low`), Screen/Endpoint, Expected vs Actual, Screenshot/Trace evidence, and recommended fix. |
| **🔧 Test Script Bug** | App behaved correctly (confirmed by screenshot/DOM/UI dump), but automation failed due to locator nesting (`parentElement()`), invalid combined WDIO CSS+text selector, missing `scrollIntoView` / mobile swipe, keyboard obscuring element, double-quoted `Examples` (`""val""`), missing `waitUntil`, or unintercepted network mock. | Explain root cause and offer to fix in both `features/` and `generated/` (keeping them synced). |
| **⚙️ Env / Data / Rate-Limit** | Failure caused by invalid/unregistered `.env` credentials, depleted or mutated staging test data, working anti-spam rate limiting (`HTTP 429`), offline staging server, or Appium/emulator/driver disconnect. | Report clearly as **not an app bug** and provide the exact environment/data remediation. |

### Step 4 — Report & Optional Script Repair
1. Present **Valid App Bugs** first (ranked by severity), followed by **Test Script Bugs** and **Env / Data / Rate-Limit** items.
2. Link every referenced screenshot (`reports/allure-results/<file>.png`) and source file using clickable `file://` links.
3. Never claim a fix works without verification (`npm run lint:tags && npm run typecheck` after script edits, or actual re-run output for app fixes).
4. If the user approves script fixes, apply them cleanly to both `features/<module>/` and `generated/<module>/` (if present), then run `npm run lint:tags && npm run typecheck`.

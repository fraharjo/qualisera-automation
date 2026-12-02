---
name: allure-failure-triage
description: >-
  Analyzes failed and broken WebdriverIO/Cucumber test runs from reports/allure-results/
  (JSON results, stack traces, and attached failure screenshots) to classify each failure
  into Valid App Bug, Test Script/Selector Bug, or Environment/Data/Rate-Limit issue.
  Proposes and applies targeted fixes for test script bugs on approval. Use whenever the
  user asks to inspect failed/broken test results, check whether a test failure is a valid
  bug or a flaky/script issue, triage a smoke or regression run, or summarize valid app
  issues from Allure reports. Do not use for writing new test designs (use
  qualisera-test-generator) or broad UX audits/developer chat writeups (use
  app-quality-advisor).
metadata:
  version: "1.0"
---

# Allure Failure Triage

Turns raw `reports/allure-results/` failures into an evidence-backed triage report so QA engineers immediately know which failures are real product bugs vs test automation or staging data issues.

## Scope & Boundaries

- **Owns**: Post-run failure analysis of `reports/allure-results/*-result.json` and attached `.png` screenshots, root-cause classification, and targeted repair of broken test scripts (selectors, scroll, waits, `Examples` quoting).
- **Does NOT own**:
  - Creating new test designs or Gherkin suites from requirements → hand off to `qualisera-test-generator`.
  - Promoting drafts from `generated/` to `features/` → hand off to `qualisera-suite-promoter`.
  - Writing broad UX audits, friendly developer chat messages, or formal tracker issue templates → hand off to `app-quality-advisor`.

## Workflow

### Step 1 — Inventory All Results
Run a quick Node script over `reports/allure-results/*-result.json` to collect:
- Total `passed`, `failed`, `broken`, `skipped`.
- For every `failed` and `broken` result: scenario name, failed step, first 6–10 lines of `statusDetails.trace` (capturing `Expected` vs `Received`), and any attached `.png` screenshot filenames.
- Group identical root causes (for example, multiple `Scenario Outline` rows failing with `Step ... is not defined` due to double-quoted `Examples`).

### Step 2 — Inspect Visual Evidence
Never guess from an error message alone when a screenshot exists. Read the attached `.png` files in `reports/allure-results/` using `read_file` for every ambiguous or high-risk failure (especially `Expect $(...) to have text`, `to be displayed`, or `element wasn't found`).

Check the screenshot for:
- Rate-limit banners (e.g. `Terlalu banyak percobaan...`, `HTTP 429`).
- Invalid credential alerts (`Email atau password tidak sesuai.`).
- Stock depletion messages (`Stok habis`, `melebihi stok terbaru`).
- Unexpected navigation (e.g. silent truncation allowing a form to submit and open a payment popup).
- Error text that **is** visibly rendered on screen while the locator missed it (DOM nesting mismatch).

### Step 3 — Classify Every Failure Strictly

Assign each failure to exactly one bucket:

| Bucket | Criteria | Action |
| :--- | :--- | :--- |
| **🔴 Valid App Bug** | Expected behavior is confirmed, test data & locator are valid, and actual app/API output violates the contract (e.g. post-logout cookie still returns `200`, parallel checkout creates 2 orders, webhook returns `500`, sort race condition, silent truncation on critical input). | Report with Severity (`High`/`Medium`/`Low`), Page/Endpoint, Expected vs Actual, Screenshot/Trace evidence, and recommended fix. |
| **🔧 Test Script Bug** | App behaved correctly (confirmed by screenshot/DOM), but automation failed due to locator nesting (`parentElement()`), invalid combined CSS+text selector (`$('form button=...')`), missing `scrollIntoView`, double-quoted `Examples` (`""val""`), missing `waitUntil`, or unintercepted network mock. | List root cause and offer to fix in both `features/` and `generated/` (keeping them synced). |
| **⚙️ Env / Data / Rate-Limit** | Failure caused by staging `.env` credentials not registered/mismatched, depleted test product stock, or working anti-spam rate limiting (`HTTP 429`). | Report clearly as **not an app bug** and give the exact environment/data remediation (e.g. replenish stock, verify `.env` account, wait out rate-limit window). |

### Step 4 — Report & Optional Script Repair
1. Present **Valid App Bugs** first (ranked by severity), followed by **Test Script Bugs** and **Env / Data / Rate-Limit** items.
2. Link every referenced screenshot (`reports/allure-results/<file>.png`) and source file using clickable `file://` links.
3. Never claim a fix works without re-verification (`npm run typecheck` / `npm run lint:tags` after script edits, or actual re-run output for app fixes).
4. If the user approves script fixes, apply them to both `features/<module>/` and `generated/<module>/` (if present), then run `npm run lint:tags && npm run typecheck`.

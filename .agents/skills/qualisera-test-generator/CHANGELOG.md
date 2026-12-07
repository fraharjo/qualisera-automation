# Changelog - qualisera-test-generator

## 3.1 (from 3.0)

### Behavior changes
- **Candidate AC Gate for AC-less inputs (screenshots / live URLs)** (Phase 1, 5, Modes, `requirement-sources.md`):
  - Interactive modes (`design`, `draft`, `full`) now extract Candidate ACs (`CAND-nn`) with `expectedBehavior`, `evidence`, and `basis` (`visible` | `inferred`) and **STOP** until every candidate is Approved, Edited, or Rejected.
  - Approved candidates become `AC-nn` with source `"user-confirmed from CAND-nn"`; rejected candidates are excluded.
  - Non-interactive `batch` mode without approval uses `@SCREENSHOT-nn` for element-backed scenarios (never `@AC-nn`), adds `@assumption`/`@blocked` for `inferred` items, does not count `@SCREENSHOT-nn` toward the 5-scenario `@derived` cap, and reports **"screenshot coverage"**.
- **QA Studio Candidate AC Review Gate**:
  - Added persistent Candidate AC review UI (Approve / Edit / Reject), sorting `inferred` candidates to the top and excluding them from "Approve All Visible".
  - Enforced backend gate validation in `/api/generate` (HTTP 400 when pending/0 approved) and automatic `STALE` marking on generated scenarios when a linked candidate is modified.
  - Added an explicit `confidence` score rubric in `ai-provider.ts` (high `0.85–1.00` only when backed by explicit/confirmed ACs).
- **Rule & Checklist refinements**:
  - Explicit `"batch draft"` fallback label when `ask_question` is unavailable.
  - Added `@edge` to Type tags across `SKILL.md`, `README.md`, `check-generated.ts`, `lint-tags.ts`, and `validator.ts`.
  - Required applicable checklist audit (`covered` / `N/A + reason` / `gap`) in `test-matrix.md`.
  - Added `references/checklist-pos.md` (POS & cashier operations) without duplicating `checklist-cart.md`.
  - Removed ambiguous outcomes (`rejected or clamped`, `preserves or merges`, `displayed correctly`, E04 without recommended outcome), added mobile native 51-char truncation note, clarified Triple Exit Rule (`must close` OR `must stay open`), and deduplicated Pair Boundary Rule.
- **Validation & Evals**:
  - `check:generated` now recognizes `@SCREENSHOT-nn` and `@edge`, and fails if AC-less inputs emit `@AC-nn` without a `"user-confirmed from CAND-nn"` approval record.
  - Added unit tests for the candidate approval gate and tag rules (`npm run test:unit`) and 3 new eval cases in `evals/golden-suite.md` (screenshot interactive, screenshot batch, AC regression).

## 3.0 (from 2.x)

### Behavior changes
- **`@assumption` vs `@blocked` decision rule** (Phase 2). One conventional outcome -> `@assumption`; two or more contradicting valid outcomes -> `@blocked`. Both need a concrete `Then` plus a `# Assumption:` / `# Open question:` comment. `@blocked` writes the `Then` for the (Recommended) option.
- **Modes**: `design` (default, stops at the checkpoint), `draft`, `full`, and non-interactive `batch`. Use `batch` for evals so runs are comparable.
- **Domain gates** on design-rigor rules: fee/balance, lockout and generic-error rules apply only when the AC involves them; otherwise `N/A: <reason>`.
- **`derived` is defined and capped**: only scenarios with no confirmed AC behind them, max 5 per feature, tagged `@derived`. Edge variants of a confirmed AC keep their `@AC-nn`.
- **Channel decision** (UI / API / Hybrid) with an `@api` tag; Background must match the channel.
- Language rule, tag-inheritance rule (Feature line carries `@REQ`, `@feature-*`, platform), quoted Examples values when whitespace matters.
- Removed the EXT-002-specific wording from the rules (overfitting risk); the examples are now generic.

### Structure
- SKILL.md cut from ~4,500 to ~2,800 words. Moved to `references/`: `design-rigor-rules.md`, `ui-contract-lifecycle.md`, `automation-feasibility.md`, `test-data-and-security.md`, `promotion-checklist.md`.
- The "may touch `features/`" exception now lives in one place (Ground rules).
- `scripts/check-generated.ts` automates the mechanical part of Phase 7 (`npm run check:generated -- generated/<feature>`).
- Unchanged and preserved in `references/`: `requirement-sources.md`, `test-design-techniques.md`, `payment-rules.md`, `implementation-patterns.md`.

### Eval notes
- Record `SKILL_VERSION=3.0` in the eval run. Re-run EXT-001..003 with `batch` mode, 3 runs per condition.
- Treat EXT-001..003 as the dev set. Add 3-4 new held-out requirements (at least one ambiguous, one conflicting, one that needs step reuse) and do not tune the skill against them.

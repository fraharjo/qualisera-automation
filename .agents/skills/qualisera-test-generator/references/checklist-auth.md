# Authentication & Account Functional Checklist

Read this reference **only** when the requirement covers login, registration, logout, session management, or password reset.

> [!IMPORTANT]
> **Anti-scope-creep rule**: Use this checklist to deepen positive, negative, and edge-case coverage for **fields and flows present in the requirement**. Do **not** invent scenarios for fields or features absent from the ticket (for example, omit phone number scenarios if the form has no phone field). When a rule is unstated, record it as an `@assumption` or Open Question per Phase 2 rule 1.

## 1. Registration (Sign Up)

- **Positive**
  - All required fields valid → account created, expected post-register state (auto-login, redirect, or email verification prompt) and user identity displayed.
  - Password at exact minimum valid boundary (BVA lower bound, e.g. exact min length with required character classes).
  - Mixed-case email (`Test@Mail.com`) normalized consistently on save and recognized as duplicate of `test@mail.com`.
  - Valid human names containing spaces, apostrophes, hyphens, periods, or diacritics (e.g. `Dewi Sri O'Neil`, `Siti A. Rahman`).
- **Negative & Validation**
  - All required fields empty simultaneously → per-field validation errors with consistent copy.
  - Partial empty submission (missing one required field at a time).
  - Email format variants: missing `@`, missing domain/TLD, embedded space, double `@@`.
  - Leading/trailing whitespace in name and email (verify trim behavior or explicit rejection).
  - Already-registered email → clear error, no duplicate account created (note anti-enumeration trade-off if applicable).
  - Password below minimum length, missing required character classes, leading/trailing spaces, and mismatched confirm-password (if present).
  - Optional/required phone number *(only if in requirement)*: letters, too short/long, local formats (`08...`, `+628...`, `628...` without `+`, formatted with hyphens/spaces).
  - Duplicate submission: rapid double-click on Register button does not create duplicate accounts or trigger conflicting errors.
- **Error Guessing (Input Safety)**
  - Unusual markup or SQL-like strings in name/email (e.g. `<script>alert(1)</script>`, `' OR 1=1 --`) are rejected by validation or safely escaped without execution.

## 2. Login (Sign In)

- **Positive**
  - Valid email + password → successful authentication, expected redirect, and authenticated user identity displayed.
  - Case-insensitive email (and trimmed leading/trailing whitespace if supported) logs in successfully.
  - Session persists across page reload **and** across closing/reopening a browser tab (within session TTL).
- **Negative & Validation**
  - Wrong email, wrong password, or both wrong → identical generic error message (no account enumeration).
  - Unregistered email → identical generic error message.
  - Empty fields: email only empty, password only empty, and both empty.
  - Valid password with extra leading/trailing whitespace (must fail authentication; never silently strip password characters unless explicitly specified).
  - Direct access to protected account route while logged out → shows login form or redirects cleanly, never leaks user data.

## 3. Logout & Session Lifecycle

- Logout clears active session; reloading the protected route stays logged out.
- Pressing browser **Back** immediately after logout does not restore an authenticated account view from history/bfcache.
- Accessing protected endpoints with a previously captured pre-logout session token/cookie is rejected (`401`) *(tag `@api` when asserted at HTTP level, or flag as Open Question if stateless JWT has no server-side revocation list)*.

## 4. Forgot / Reset Password *(only if in requirement)*

- Empty or invalid email rejected inline.
- Unregistered vs registered email returns identical neutral confirmation (anti-account-enumeration).
- Token expiry boundary (BVA), single-use invalidation, password complexity on new password, and invalidation of existing sessions after reset (if specified; otherwise raise as Open Question).

# Design Document

## Overview

This design extends the existing i18next frontend localization and the Helmet-based backend Content Security Policy without introducing new frameworks or dependencies. Hausa (`ha`) and Igbo (`ig`) join English, Swahili and Arabic as statically bundled locale resources. A shared, pure formatting module localizes quantity, date and currency display for the active locale while all arithmetic and persistence stay in the existing stroops-based money utilities. The backend gains a report-only CSP delivery mode for production, a sanitized and rate-limited violation-report ingestion endpoint, and a documented approved-source inventory plus enforcement process.

## Goals

- Ship complete Hausa and Igbo bundles with full `en.json` key parity, preserved interpolation placeholders and plural forms.
- Render quantities, dates and currency through locale-aware shared formatters that never mutate stored values.
- Deliver production CSP via `Content-Security-Policy-Report-Only` with browser reporting into a hardened backend endpoint.
- Cover all new behavior with frontend and backend tests that run in the existing CI jobs.

## Non-Goals

- Locale negotiation on the backend, server-side rendering, or translation management services.
- New runtime dependencies; everything is implemented with i18next, `Intl`, Helmet, Express and existing utilities.
- Changing order math, stored amounts, or API payload shapes.

## Architecture

The feature touches two existing seams. On the frontend, locale resources and pure display formatters hang off the single i18next instance already initialized in `frontend/src/i18n/index.js`; React surfaces consume formatters at render time only. On the backend, the Helmet middleware in `backend/src/app.js` keeps one directive inventory but gains a report-only delivery mode and a `report-uri` target, backed by a new ingestion router mounted before CSRF protection and a capped persistence table. No new services, processes or dependencies are introduced.

## Components and Interfaces

### Frontend localization layer

**Locale registration (`frontend/src/i18n/index.js`).** The module keeps its single initialization path. `ha.json` and `ig.json` are imported alongside `en`/`sw`/`ar`, added to the `resources` map, and mapped to `'ltr'` in `LOCALE_DIRECTIONS`. The existing `languageChanged` listener continues to persist the code in `localStorage.lang` and set document `lang`/`dir`, so no new persistence mechanism is introduced.

**Bundles (`frontend/src/i18n/ha.json`, `frontend/src/i18n/ig.json`).** Both files mirror the exact nested structure of `en.json`, including every `{{placeholder}}` interpolation token and every plural-suffixed key (`_one`/`_other`, matching the CLDR plural categories that `Intl.PluralRules` resolves for `ha` and `ig`). Translations cover the Core_Marketplace_Journeys key groups defined in the requirements: `nav`, `auth`, `dashboard` (listing management), marketplace browsing and product detail groups, cart/checkout, orders, and wallet.

**Language selector (`frontend/src/components/Navbar.jsx`).** Options are generated from the bundled locale list (`en`, `sw`, `ar`, `ha`, `ig`) with native-language labels, replacing the current hardcoded `en/es/fr` options whose `es` and `fr` codes have no bundled resources.

**Shared formatters (`frontend/src/utils/localeFormat.js`).** A pure module, sibling to `money.js` and following the same comment/JSDoc conventions, exports:

- `formatQuantity(value, locale)` — quantity digits grouped per locale via `Intl.NumberFormat`, with a unit variant `formatQuantityWithUnit(value, unit, locale)`.
- `formatDate(value, locale)` — `Intl.DateTimeFormat` with a stable options profile; returns a safe fallback (`''` or `'—'`) for null/undefined/invalid input.
- `formatCurrencyForLocale(value, locale, currency)` — delegates XLM rendering to the existing `formatXlm` stroops path and fiat rendering to the existing `formatFiat`, passing the active locale through; never rewrites the amount it is handed.

A thin React adapter (`frontend/src/hooks/useLocaleFormat.js` exposing `useLocaleFormatters()`) reads `i18n.language` via `react-i18next`'s `useTranslation()` so formatters re-render output when the language changes without a reload. Marketplace surfaces (marketplace listing cards, product detail, cart/checkout totals, order lists, wallet balances) call these helpers instead of ad-hoc `toLocaleString`/`toLocaleDateString` calls with hardcoded or absent locales. All arithmetic, state and API payloads remain untouched; formatting is applied only at render time.

### Backend CSP layer

**Policy delivery (`backend/src/app.js`).** The Helmet block keeps one directive set — the existing inventory (`'self'` defaults, Stellar horizon/observer `connectSrc` sources, `data:`/`blob:` image sources) — and gains:

- `reportUri` pointing at the ingestion endpoint (env `CSP_REPORT_URI`, default `/api/csp-reports`).
- Helmet's `reportOnly: true` plus header selection so that in production the policy is emitted as `Content-Security-Policy-Report-Only`. Outside production (development, test) the enforced `Content-Security-Policy` delivery is preserved exactly.
- Toggle: `CSP_REPORT_ONLY` (defaults to `"true"` when `NODE_ENV=production`, `"false"` otherwise), so operators can flip to enforcement without a code change.

The per-upload restrictive CSP on `/uploads` static responses is untouched, as are HSTS, CORS, CSRF and the request logger.

**Report ingestion (`backend/src/routes/cspReports.js`).** A dedicated router, mounted in `app.js` before the CSRF middleware because browsers POST violation reports without application credentials. The route applies:

1. A dedicated rate limiter built with the same `lazyRateLimit` pattern used in `routes/index.js`, window/max tuned by `CSP_REPORT_RATE_LIMIT_MAX`/`CSP_REPORT_RATE_LIMIT_WINDOW_MS` so report floods cannot crowd out marketplace traffic.
2. A payload guard: body-size-bounded JSON only, unwrapping either `{ "csp-report": {...} }` or a bare report object, field-length caps, numeric coercion for `line-number`/`column-number`/`status-code`, and a whitelist of known report fields; unknown fields are dropped, oversized strings truncated, and malformed payloads rejected with 400.
3. Sensitive-parameter redaction over every URL-bearing field (`document-uri`, `blocked-uri`, `referrer`, `source-file`): query parameters whose names match a deny list (token, key, secret, password, email, session, jwt, auth, reset, code) are replaced with `[REDACTED]`, and embedded credentials in userinfo are stripped.
4. Persistence: sanitized reports are stored through the existing data layer — a small `csp_reports` table created by a numbered migration (`00X_csp_reports.sql` plus undo and SQLite variants per migration conventions) with columns for sanitized `document_uri`, `violated_directive`, `blocked_uri`, `status_code`, `report_json` and `created_at`, capped so storage growth is bounded; every stored report is also emitted through the existing logger at warn level.

The endpoint returns 204 for accepted reports, 400 for malformed payloads and 429 when rate limited, and requires no authentication.

**Documentation (`docs/CSP_POLICY.md`).** Lists each directive with its Approved_Sources, records the report-only rollout rationale, and describes the enforcement process: monitor ingested reports per directive, add or remove sources with justification, then set `CSP_REPORT_ONLY=false` to enforce, with a rollback path.

## Data Models

`csp_reports` (new): `id`, `document_uri` (redacted), `violated_directive`, `effective_directive`, `blocked_uri` (redacted), `status_code`, `report_json` (full sanitized report), `created_at`. Writes occur only in the ingestion route; no existing tables change.

## Error Handling

- Formatters return safe fallbacks for invalid input instead of throwing.
- Ingestion never lets a report body failure crash the app; parse/shape failures are logged and rejected with 400.
- Rate-limited requests receive the standard limiter response (429) used elsewhere in the API.

## Testing Strategy

- Frontend (Vitest): bundle parity tests for `ha`/`ig` against `en.json` including plural suffixed keys and placeholder names, plural rendering tests for singular/plural counts, direction/persistence tests extending `frontend/src/i18n/__tests__/i18n.test.js`, selector option tests extending the Navbar suite, formatter unit tests covering per-locale output, fallbacks and input immutability, and component-level checks that listing, product detail and wallet surfaces use the shared formatters.
- CI script: `frontend/scripts/check-i18n-sync.js` is generalized to validate every bundled locale (`sw`, `ar`, `ha`, `ig`) against `en.json` so the existing "Check i18n translation sync" CI step guards the new bundles.
- Backend (Jest/supertest): helmet header tests asserting `Content-Security-Policy-Report-Only` with `report-uri` in production mode and enforced `Content-Security-Policy` otherwise; ingestion tests for accepted reports, malformed payloads, field truncation, sensitive-parameter redaction across URL-bearing fields, and rate limiting; regression coverage that `/uploads` headers are unchanged.

## Security Considerations

- Report ingestion is unauthenticated by design (browser limitation), so it is rate limited, payload bounded, field whitelisted, and persistence capped.
- Redaction runs before logging or storage; raw reports are never persisted.
- No stored monetary or quantity value is transformed by display formatting; the stroops math in `utils/money.js` remains the single source of amount arithmetic.

## Rollout

1. Land locale bundles, selector and formatter changes behind existing frontend tests.
2. Land report-only CSP delivery, ingestion endpoint, migration and documentation behind existing backend tests.
3. Promote to enforcement later by flipping `CSP_REPORT_ONLY=false` after triaging ingested reports, per `docs/CSP_POLICY.md`.


## Correctness Properties

### Property 1: Locale bundle parity and placeholder preservation

For every key path in `en.json`, each of `ha.json` and `ig.json` resolves the same path to a translated string containing the same `{{placeholder}}` tokens. 

**Validates: Requirements 1.1, 1.7, 2.1, 2.7**

### Property 2: Plural rendering across new locales

For every plural-suffixed key family in `en.json`, each new bundle resolves counts 0 and 1 (and a representative count > 1) to locale-appropriate plural forms instead of raw keys. 

**Validates: Requirements 1.6, 2.6**

### Property 3: Display formatting purity

Formatting is referentially transparent: for any input value and locale, the formatters return a display string and leave the input value, its type and its precision bit-identical. 

**Validates: Requirements 3.2, 3.6**

### Property 4: Currency formatting precision

XLM amounts formatted for display equal the existing `formatXlm` stroops-based output for the same amount, differing only by locale digit grouping. 

**Validates: Requirements 3.3**

### Property 5: CSP header delivery modes

In production mode the API emits exactly one report-only CSP header carrying `report-uri`; in non-production mode it emits exactly one enforced CSP header, and `/uploads` responses keep their restrictive per-file CSP unchanged. 

**Validates: Requirements 4.1, 4.2, 4.8**

### Property 6: CSP report redaction

Any URL-bearing field in a persisted CSP report contains no deny-listed query parameter value and no userinfo credentials. 

**Validates: Requirements 4.5**


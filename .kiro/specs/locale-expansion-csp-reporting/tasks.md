# Implementation Plan: Locale Expansion and CSP Reporting

## Overview

This plan delivers Hausa and Igbo locale bundles through the existing i18next setup, shared locale-aware quantity/date/currency formatters applied at marketplace render sites, and backend Content Security Policy reporting with report-only production delivery plus sanitized, rate-limited violation-report ingestion, ending with full local CI verification. Every task reuses existing project conventions: statically bundled locale JSON, pure utility modules in `frontend/src/utils`, Helmet middleware in `backend/src/app.js`, lazy rate limiters, numbered migrations, and Vitest/Jest suites already wired into the GitHub Actions workflows.

## Tasks

- [x] 1. Register Hausa and Igbo locales in the frontend i18n layer
  - [x] 1.1 Add `ha` and `ig` to `LOCALE_DIRECTIONS` as `'ltr'`, import the new bundle files, and add them to the i18next `resources` map in `frontend/src/i18n/index.js`, creating minimal `frontend/src/i18n/ha.json` and `ig.json` files that initially re-export the English structure so registration is complete before translation lands
    - Keep the existing localStorage persistence and document `lang`/`dir` behavior untouched
    - _Requirements: 1.2, 1.3, 2.2, 2.3_
  - [x]* 1.2 Write property tests for locale registration behavior
    - Extend `frontend/src/i18n/__tests__/i18n.test.js` so `LOCALE_DIRECTIONS` includes `ha` and `ig` as `'ltr'`, stored `lang` values of `ha` and `ig` resolve as active languages, set the document `dir` to `'ltr'`, and set `lang` accordingly
    - **Property 1: Locale bundle parity and placeholder preservation**
    - **Validates: Requirements 1.2, 1.3, 1.4, 2.2, 2.3, 2.4**

- [x] 2. Deliver the complete Hausa locale bundle
  - [x] 2.1 Write the full Hausa translations in `frontend/src/i18n/ha.json` covering every key in `en.json` for the core marketplace journeys (nav, auth, farmer listing management, marketplace browsing, product detail, cart and checkout, orders, wallet), preserving every `{{placeholder}}` token and providing locale-appropriate plural-suffixed keys matching the English plural families
    - _Requirements: 1.1, 1.6, 1.7_
  - [x]* 2.2 Write property tests for Hausa bundle parity and plural behavior
    - Assert key parity between `ha.json` and `en.json`, identical placeholder token sets per shared key, Hausa singular/plural rendering for representative counts (0, 1, many), and fallback-to-English for a key removed from a cloned partial bundle
    - **Property 1: Locale bundle parity and placeholder preservation**
    - **Property 2: Plural rendering across new locales**
    - **Validates: Requirements 1.1, 1.6, 1.7, 5.1, 5.2**

- [x] 3. Deliver the complete Igbo locale bundle
  - [x] 3.1 Write the full Igbo translations in `frontend/src/i18n/ig.json` covering every key in `en.json` for the same core marketplace journeys, preserving every `{{placeholder}}` token and providing locale-appropriate plural-suffixed keys matching the English plural families
    - _Requirements: 2.1, 2.6, 2.7_
  - [x]* 3.2 Write property tests for Igbo bundle parity and plural behavior
    - Assert key parity between `ig.json` and `en.json`, identical placeholder token sets per shared key, Igbo singular/plural rendering for representative counts (0, 1, many), and fallback-to-English for a key removed from a cloned partial bundle
    - **Property 1: Locale bundle parity and placeholder preservation**
    - **Property 2: Plural rendering across new locales**
    - **Validates: Requirements 2.1, 2.6, 2.7, 5.1, 5.2**

- [x] 4. Correct the language selector to expose exactly the bundled locales
  - [x] 4.1 Update `frontend/src/components/Navbar.jsx` so the language selector derives its options from the bundled locale set (`en`, `sw`, `ar`, `ha`, `ig`) with native-language labels, removing the unsupported `es` and `fr` options, and extend the Navbar tests to assert the option list
    - _Requirements: 1.5, 2.5_
  - [x]* 4.2 Write property tests asserting selector options equal the bundled locale set
    - **Property 1: Locale bundle parity and placeholder preservation**
    - **Validates: Requirements 1.5, 2.5, 5.4**

- [ ] 5. Generalize the i18n sync CI check across every bundled locale
  - [x] 5.1 Update `frontend/scripts/check-i18n-sync.js` to validate `sw`, `ar`, `ha` and `ig` bundles against `en.json` using `getMissingKeys`, failing on any missing key, and extend `frontend/src/test/i18nSync.test.js` with coverage for the new bundles so the existing CI i18n sync step guards Hausa and Igbo
    - _Requirements: 1.1, 2.1, 5.1_

- [x] 6. Implement shared locale-aware formatters
  - [x] 6.1 Create `frontend/src/utils/localeFormat.js` with pure `formatQuantity`, `formatQuantityWithUnit`, `formatDate` and `formatCurrencyForLocale` helpers that take an explicit locale, delegate XLM and fiat rendering to the existing `money.js` utilities, return safe fallbacks for null/undefined/non-finite inputs, and never mutate their inputs; add `frontend/src/hooks/useLocaleFormat.js` exposing `useLocaleFormatters()` bound to the active i18next language
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [x]* 6.2 Write property tests for formatter purity, per-locale output and fallbacks
    - Assert inputs are unchanged (including object identity and numeric precision) after formatting, XLM display output matches `formatXlm` grouping per locale, dates render per-locale without changing the timestamp value, and invalid inputs yield safe fallbacks instead of throws
    - **Property 3: Display formatting purity**
    - **Property 4: Currency formatting precision**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 5.5**

- [ ] 7. Apply the shared formatters to marketplace display surfaces
  - [ ] 7.1 Replace locale-hardcoded display calls in the marketplace listing, product detail, cart/checkout totals, order list and wallet balance surfaces with the shared locale-aware formatters (quantity with unit, dates, currency), leaving all arithmetic, state and API payloads untouched, and extend the affected component/page tests to assert locale-specific rendered output
    - _Requirements: 3.7, 5.5_

- [x] 8. Deliver backend report-only CSP mode for production
  - [x] 8.1 Update the Helmet configuration in `backend/src/app.js` to keep the single existing directive inventory while adding a `reportUri` directive sourced from `CSP_REPORT_URI` (default `/api/csp-reports`) and selecting report-only versus enforced delivery from `CSP_REPORT_ONLY` (defaulting to report-only in production, enforced otherwise), leaving the `/uploads` per-file CSP untouched
    - _Requirements: 4.1, 4.2, 4.8, 4.9_
  - [x]* 8.2 Write property tests for CSP header delivery modes
    - Assert production-mode responses carry `Content-Security-Policy-Report-Only` containing `report-uri`, non-production responses carry the enforced `Content-Security-Policy` header, both modes expose the same approved directives, and `/uploads` static responses keep their restrictive per-file CSP unchanged
    - **Property 5: CSP header delivery modes**
    - **Validates: Requirements 4.1, 4.2, 4.8, 5.6**

- [x] 9. Implement sanitized, rate-limited CSP report ingestion
  - [x] 9.1 Create `backend/src/routes/cspReports.js` exposing an unauthenticated POST endpoint that applies a dedicated `lazyRateLimit` limiter (tunable via `CSP_REPORT_RATE_LIMIT_MAX` and `CSP_REPORT_RATE_LIMIT_WINDOW_MS`), bounds payload size, unwraps `csp-report` payloads, whitelists and truncates known report fields, coerces numeric fields, returns 204/400/429 appropriately, and logs sanitized reports at warn level
    - _Requirements: 4.3, 4.4, 4.6, 4.7_
  - [x] 9.2 Add report redaction utilities that strip deny-listed query parameters (token, key, secret, password, email, session, jwt, auth, reset, code) and userinfo credentials from every URL-bearing field (`document-uri`, `blocked-uri`, `referrer`, `source-file`) before logging or persistence
    - _Requirements: 4.5_
  - [x]* 9.3 Write property tests for ingestion sanitization, redaction and rate limiting
    - Assert accepted reports are stored sanitized with 204 responses, malformed or oversized payloads are rejected with 400, deny-listed query parameter values never appear in persisted output while non-sensitive parameters survive, userinfo credentials are stripped, and over-limit submissions receive 429
    - **Property 6: CSP report redaction**
    - **Validates: Requirements 4.3, 4.4, 4.5, 4.6, 4.7, 5.6**

- [x] 10. Persist CSP violation reports with bounded growth
  - [x] 10.1 Add a numbered migration pair (forward, undo, and SQLite variant where conventions require) creating the `csp_reports` table (sanitized `document_uri`, `violated_directive`, `effective_directive`, `blocked_uri`, `status_code`, `report_json`, `created_at`) with the schema module updated to match, wire sanitized persistence into the ingestion route, and cap stored rows during ingestion so storage growth stays bounded
    - _Requirements: 4.5, 4.6_

- [x] 11. Document approved CSP sources and the enforcement process
  - [x] 11.1 Write `docs/CSP_POLICY.md` listing every directive with its approved sources and justification, describing the report-only monitoring workflow, the triage and source-change process, promotion to enforcement via `CSP_REPORT_ONLY=false`, and the rollback path
    - _Requirements: 4.1, 4.9_

- [ ] 12. Checkpoint - verify CI checks locally and fix introduced failures
  - Run frontend tests (`npm --prefix frontend test`), frontend lint (`npm --prefix frontend run lint`), frontend production build (`npm --prefix frontend run build`), backend tests (`npm --prefix backend test`), backend lint (`npm --prefix backend run lint`), and the i18n sync script (`node frontend/scripts/check-i18n-sync.js`); fix every failure introduced by these changes without skipping, disabling or weakening any existing test, lint rule or security control
  - _Requirements: 5.7_

## Task Dependency Graph

```json
{
  "waves": [
    {
      "id": 0,
      "tasks": [
        "1.1",
        "1.2"
      ]
    },
    {
      "id": 1,
      "tasks": [
        "2.1",
        "2.2",
        "3.1",
        "3.2",
        "4.1",
        "4.2",
        "6.1",
        "6.2",
        "8.1",
        "8.2"
      ]
    },
    {
      "id": 2,
      "tasks": [
        "5.1",
        "7.1",
        "9.1",
        "9.2",
        "9.3",
        "11.1"
      ]
    },
    {
      "id": 3,
      "tasks": [
        "10.1"
      ]
    },
    {
      "id": 4,
      "tasks": [
        "12"
      ]
    }
  ]
}
```

```mermaid
graph TD
  1[1 Register ha/ig locales] --> 2[2 Hausa bundle]
  1 --> 3[3 Igbo bundle]
  1 --> 4[4 Language selector]
  2 --> 5[5 i18n sync CI check]
  3 --> 5
  1 --> 6[6 Shared locale formatters]
  6 --> 7[7 Apply formatters to surfaces]
  8[8 Report-only CSP delivery] --> 9[9 Report ingestion endpoint]
  9 --> 10[10 csp_reports persistence]
  8 --> 11[11 CSP policy documentation]
  5 --> 12[12 CI verification checkpoint]
  7 --> 12
  10 --> 12
  4 --> 12
  11 --> 12
```

## Notes

- Tasks 1 through 7 are frontend-only; tasks 8 through 11 are backend/docs-only, so the two chains can proceed in parallel after task 1 completes.
- Property-test subtasks (marked with `*`) must be written before or alongside their sibling implementation subtask within the same task and kept passing at task completion.
- Hausa and Igbo bundle tasks must translate existing `en.json` keys only; do not invent new keys, rename keys, or alter English source strings.
- The CSP `report-uri` endpoint is mounted before CSRF protection in `backend/src/app.js` because browsers submit violation reports without application credentials; keep every other middleware ordering unchanged.

# Requirements Document

## Introduction

This specification covers four GitHub issues that expand marketplace reach and harden frontend security: adding Hausa locale support (#440), implementing Content Security Policy reporting (#441), localizing quantities, dates and currency (#442), and adding Igbo locale support (#443). The GoGreen frontend already ships a statically bundled i18next setup (`frontend/src/i18n/index.js`) with English, Swahili and Arabic resources, a `LOCALE_DIRECTIONS` map, localStorage persistence of the selected language, and document `lang`/`dir` updates on language change. The backend already configures Helmet with a Content Security Policy and hardened upload headers. This feature extends both areas without replacing them: new locale bundles slot into the existing i18n registration, shared display formatters localize quantities, dates and currency for the active locale, and the backend gains a report-only CSP delivery mode plus a sanitized, rate-limited violation-report ingestion endpoint.

## Glossary

- **Locale_Bundle**: A JSON translation resource file under `frontend/src/i18n/` keyed by locale code (e.g. `en.json`, `sw.json`, `ha.json`, `ig.json`) registered with the shared i18next instance
- **Core_Marketplace_Journeys**: The translated key groups covering navigation, authentication, farmer listing management, marketplace browsing and product detail, cart and checkout, order tracking, and wallet views that already exist in `en.json`
- **Locale_Aware_Formatter**: A shared, pure display helper that renders a quantity, date, or monetary amount using the currently active locale without altering the underlying stored value
- **CSP_Report_Only_Mode**: Delivery of the policy through the `Content-Security-Policy-Report-Only` header so violations are reported but not blocked
- **CSP_Enforced_Mode**: Delivery of the policy through the `Content-Security-Policy` header so violations are blocked
- **CSP_Violation_Report**: The JSON document a browser POSTs to the report endpoint when a page resource violates a delivered CSP directive
- **Report_Ingestion**: The backend endpoint that receives CSP violation reports and persists or logs them
- **Sensitive_URL_Parameter**: Any query-string or path parameter carrying credentials, tokens, personal data, or other secrets (e.g. `token`, `reset`, `email`, session identifiers) that must be redacted from stored violation reports
- **Approved_Source**: An origin or directive value explicitly allow-listed in the documented CSP inventory (e.g. the Stellar horizon endpoints already permitted by `connectSrc`)
- **Plural_Form**: An i18next plural suffixed key (`_one`, `_other`, and locale-specific plural categories) that selects translated text by interpolated count

## Requirements

### Requirement 1: Hausa Locale Support

**User Story:** As a Hausa-speaking buyer or farmer, I want to use the marketplace in Hausa, so that I can list produce, browse and purchase without an English barrier.

#### Acceptance Criteria

1. THE Locale_Bundle `ha.json` SHALL exist under `frontend/src/i18n/` and SHALL provide translations for every key present in `en.json` covering the Core_Marketplace_Journeys
2. THE shared i18n instance SHALL register the Hausa bundle (`ha`) alongside the existing `en`, `sw` and `ar` resources using the existing i18next initialization
3. THE `LOCALE_DIRECTIONS` map SHALL map `ha` to `'ltr'`
4. WHEN the active language changes to `ha`, THE i18n module SHALL set the document root `lang` attribute to `ha` and the `dir` attribute to `'ltr'`, and SHALL persist `ha` in localStorage under the existing `lang` key
5. THE language selector SHALL offer Hausa alongside every other bundled locale and SHALL NOT offer locales that have no bundled resources
6. WHEN Hausa plural-enabled keys are rendered, THE Locale_Bundle SHALL provide the locale-appropriate plural forms so interpolated counts render correct Hausa grammar for singular and plural
7. WHEN Hausa translations include interpolation placeholders, THE Locale_Bundle SHALL preserve the exact `{{placeholder}}` names used by the English source keys

### Requirement 2: Igbo Locale Support

**User Story:** As an Igbo-speaking buyer or farmer, I want to use the marketplace in Igbo, so that I can complete the same marketplace journeys in my language.

#### Acceptance Criteria

1. THE Locale_Bundle `ig.json` SHALL exist under `frontend/src/i18n/` and SHALL provide translations for every key present in `en.json` covering the Core_Marketplace_Journeys
2. THE shared i18n instance SHALL register the Igbo bundle (`ig`) alongside the existing `en`, `sw` and `ar` resources using the existing i18next initialization
3. THE `LOCALE_DIRECTIONS` map SHALL map `ig` to `'ltr'`
4. WHEN the active language changes to `ig`, THE i18n module SHALL set the document root `lang` attribute to `ig` and the `dir` attribute to `'ltr'`, and SHALL persist `ig` in localStorage under the existing `lang` key
5. THE language selector SHALL offer Igbo alongside every other bundled locale
6. WHEN Igbo plural-enabled keys are rendered, THE Locale_Bundle SHALL provide the locale-appropriate plural forms so interpolated counts render correct Igbo grammar for singular and plural
7. WHEN Igbo translations include interpolation placeholders, THE Locale_Bundle SHALL preserve the exact `{{placeholder}}` names used by the English source keys

### Requirement 3: Locale-Aware Quantity, Date and Currency Formatting

**User Story:** As a marketplace user in any supported locale, I want quantities, dates and monetary amounts displayed in my locale's conventions, so that listings, orders and wallet balances read naturally.

#### Acceptance Criteria

1. THE frontend SHALL provide shared locale-aware formatters for quantities, dates and currency that render values for the currently active i18next language
2. THE formatters SHALL be display-only and SHALL NOT modify, round, recompute or persist any stored monetary or quantity value; inputs SHALL remain unchanged after formatting
3. THE currency formatter SHALL reuse the existing stroops-based money utilities in `frontend/src/utils/money.js` for XLM amounts so precision behavior is preserved
4. THE date formatter SHALL render dates using the active locale's conventions without changing stored timestamps
5. WHEN the active language changes, THE formatters SHALL render subsequent output in the new locale without requiring a page reload
6. THE formatters SHALL handle undefined, null and non-finite inputs by returning a safe fallback rather than throwing
7. THESE formatters SHALL be applied to the marketplace surfaces that display quantities, dates and currency, replacing locale-hardcoded display calls, while leaving all arithmetic, persistence and API payloads untouched

### Requirement 4: Content Security Policy Reporting

**User Story:** As a platform operator, I want CSP violations reported to my backend before enforcement, so that I can safely tighten the production policy without breaking the marketplace.

#### Acceptance Criteria

1. WHEN running in production, THE backend SHALL deliver the Content Security Policy in CSP_Report_Only_Mode through the `Content-Security-Policy-Report-Only` header with a `report-uri` (or `report-to`) directive pointing at the Report_Ingestion endpoint
2. WHEN running outside production, THE backend SHALL preserve the existing enforced CSP delivery behavior for local development and tests
3. THE Report_Ingestion endpoint SHALL accept browser POSTed CSP violation reports without requiring authentication, since browsers cannot authenticate report submissions
4. THE Report_Ingestion endpoint SHALL sanitize every incoming report by validating structure, bounding field lengths, and rejecting or truncating oversized payloads
5. THE Report_Ingestion endpoint SHALL redact Sensitive_URL_Parameter values from `document-uri`, `blocked-uri`, `referrer` and any similar URL-bearing fields before the report is logged or stored
6. THE Report_Ingestion endpoint SHALL apply rate limiting so that a flood of violation reports cannot degrade other backend traffic
7. THE Report_Ingestion endpoint SHALL return an appropriate HTTP status for accepted, rejected and rate-limited submissions
8. THE existing per-upload restrictive `Content-Security-Policy` headers on `/uploads` static responses SHALL remain unchanged
9. THE documented CSP inventory SHALL list every Approved_Source per directive and SHALL describe the process for promoting the production policy from CSP_Report_Only_Mode to CSP_Enforced_Mode

### Requirement 5: Automated Tests and CI Verification

**User Story:** As a maintainer, I want automated coverage for the new locales, formatters and CSP reporting, so that regressions fail CI instead of reaching users.

#### Acceptance Criteria

1. THE test suite SHALL assert key parity between each new Locale_Bundle (`ha`, `ig`) and `en.json`, including plural suffixed keys and interpolation placeholders
2. THE test suite SHALL assert Hausa and Igbo plural rendering for singular and plural counts and interpolation correctness for representative keys
3. THE test suite SHALL assert `LOCALE_DIRECTIONS`, document attribute updates and localStorage persistence for `ha` and `ig`
4. THE test suite SHALL assert language selector options match the bundled locales exactly
5. THE test suite SHALL assert locale-aware quantity, date and currency formatter output per locale, including fallback behavior for invalid inputs and immutability of inputs
6. THE test suite SHALL assert production report-only CSP header delivery, non-production enforced delivery, report ingestion sanitization, sensitive parameter redaction, and ingestion rate limiting
7. THE existing frontend tests, backend tests, frontend lint, backend lint and frontend production build SHALL pass with the new changes, and no existing test, lint rule or security control SHALL be weakened, skipped or disabled

## Out of Scope

- Additional locales beyond Hausa and Igbo
- Full server-side rendering or per-user locale negotiation on the backend
- Storing long-term CSP analytics dashboards beyond persisted violation reports and logs
- Changing stored monetary amounts, quantities, or order arithmetic

'use strict';

/**
 * cspReportSanitize.js
 *
 * Pure sanitisation/redaction helpers for browser CSP violation reports.
 *
 * The ingestion route (routes/cspReports.js) runs every incoming report
 * through `sanitizeReport` BEFORE the report is logged or persisted, so no
 * deny-listed query parameter value or userinfo credential can ever reach
 * the logs or the `csp_reports` table (#441).
 *
 * All helpers are pure: they never mutate their inputs and never throw on
 * hostile payloads — malformed input yields `null`/safe strings instead.
 */

// Sensitive query-parameter names (case-insensitive). Values are replaced
// with [REDACTED] in every URL-bearing report field.
const SENSITIVE_PARAM_NAMES = new Set([
  'token',
  'key',
  'secret',
  'password',
  'email',
  'session',
  'jwt',
  'auth',
  'reset',
  'code',
]);

// URL-bearing fields that must be redacted before logging/persistence.
const URL_FIELDS = ['document-uri', 'blocked-uri', 'referrer', 'source-file'];

// A report must carry at least one of these to be considered a CSP report.
const REQUIRED_FIELDS = [
  'document-uri',
  'violated-directive',
  'effective-directive',
  'blocked-uri',
  'status-code',
  'source-file',
];

const URL_FIELD_LIMIT = 2048;
const LONG_FIELD_LIMIT = 2048; // original-policy
const SHORT_FIELD_LIMIT = 256; // directives, disposition, script-sample
const MAX_SAFE_INT = 2147483647;

// Whitelisted report fields mapped onto the snake_case names used by the
// logs and the csp_reports persistence columns (#441).
const FIELD_MAP = [
  { reportField: 'document-uri', outputField: 'document_uri', kind: 'url' },
  { reportField: 'referrer', outputField: 'referrer', kind: 'url' },
  { reportField: 'blocked-uri', outputField: 'blocked_uri', kind: 'url' },
  { reportField: 'source-file', outputField: 'source_file', kind: 'url' },
  { reportField: 'original-policy', outputField: 'original_policy', kind: 'long' },
  { reportField: 'violated-directive', outputField: 'violated_directive', kind: 'short' },
  { reportField: 'effective-directive', outputField: 'effective_directive', kind: 'short' },
  { reportField: 'disposition', outputField: 'disposition', kind: 'short' },
  { reportField: 'script-sample', outputField: 'script_sample', kind: 'short' },
  { reportField: 'status-code', outputField: 'status_code', kind: 'number' },
  { reportField: 'line-number', outputField: 'line_number', kind: 'number' },
  { reportField: 'column-number', outputField: 'column_number', kind: 'number' },
];

const KNOWN_REPORT_FIELDS = new Set(FIELD_MAP.map((f) => f.reportField));

function decodeName(name) {
  try {
    return decodeURIComponent(name);
  } catch (_err) {
    return name;
  }
}

function isSensitiveParam(rawName) {
  const name = String(rawName || '').replace(/\+/g, ' ');
  return SENSITIVE_PARAM_NAMES.has(decodeName(name).toLowerCase());
}

function truncate(value, limit) {
  const str = String(value);
  return str.length > limit ? str.slice(0, limit) : str;
}

function coerceSafeInteger(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.min(Math.max(Math.trunc(n), 0), MAX_SAFE_INT);
  return clamped;
}

/**
 * Redact a URL-bearing string:
 * - strip userinfo credentials (`scheme://user:pass@host` -> `scheme://host`)
 * - replace deny-listed query parameter values with [REDACTED]
 * Non-sensitive query parameters survive untouched, as does the fragment.
 */
function redactUrl(value) {
  if (typeof value !== 'string' || value === '') return value;

  // Strip credentials embedded in the userinfo component, if any.
  const stripped = value.replace(
    /^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(?:[^/?#@\s]+@)+/i,
    '$1'
  );

  const queryStart = stripped.indexOf('?');
  if (queryStart === -1) return stripped;

  const beforeQuery = stripped.slice(0, queryStart);
  const afterQuery = stripped.slice(queryStart + 1);
  const hashIndex = afterQuery.indexOf('#');
  const queryString = hashIndex === -1 ? afterQuery : afterQuery.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? '' : afterQuery.slice(hashIndex);

  const kept = queryString
    .split('&')
    .filter((pair) => pair !== '')
    .map((pair) => {
      const eq = pair.indexOf('=');
      const rawName = eq === -1 ? pair : pair.slice(0, eq);
      if (isSensitiveParam(rawName)) {
        return `${rawName}=[REDACTED]`;
      }
      return pair;
    });

  return `${beforeQuery}?${kept.join('&')}${fragment}`;
}

/**
 * Extract the report object from a request body: either the browser-native
 * `{ "csp-report": {...} }` wrapper or a bare report object. Returns null for
 * anything that is not a plain object.
 *
 * Kept for callers that only care about the single-report legacy shapes;
 * `extractReports` below additionally understands the Reporting API format.
 */
function extractReport(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const wrapped = body['csp-report'];
  if (wrapped !== null && typeof wrapped === 'object' && !Array.isArray(wrapped)) {
    return wrapped;
  }
  return body;
}

// camelCase body fields of a Reporting API csp-violation report mapped onto
// the kebab-case field names shared with the legacy report format.
const MODERN_FIELD_MAP = {
  documentURL: 'document-uri',
  url: 'document-uri',
  referrer: 'referrer',
  violatedDirective: 'violated-directive',
  effectiveDirective: 'effective-directive',
  disposition: 'disposition',
  blockedURL: 'blocked-uri',
  statusCode: 'status-code',
  sourceFile: 'source-file',
  lineNumber: 'line-number',
  columnNumber: 'column-number',
  sample: 'script-sample',
  policy: 'original-policy',
  originalPolicy: 'original-policy',
};

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Flatten one Reporting API report object (`{ type, url, age, body: {...} }`)
 * into the legacy kebab-case shape so the shared sanitize/redact path handles
 * both formats identically. `body.url` wins over the top-level `url` for
 * `document-uri` because it names the document that violated the policy.
 */
function normalizeModernReport(report) {
  const body = isPlainObject(report && report.body) ? report.body : report || {};
  const normalized = {};
  for (const [sourceField, reportField] of Object.entries(MODERN_FIELD_MAP)) {
    if (body[sourceField] !== undefined && normalized[reportField] === undefined) {
      normalized[reportField] = body[sourceField];
    }
  }
  if (
    isPlainObject(report) &&
    typeof report.url === 'string' &&
    normalized['document-uri'] === undefined
  ) {
    normalized['document-uri'] = report.url;
  }
  return normalized;
}

/**
 * Turn a parsed request body into the list of candidate report objects that
 * should run through `sanitizeReport`:
 * - legacy `{ "csp-report": {...} }` wrapper,
 * - legacy bare kebab-case report object,
 * - Reporting API payload: a bare report object or an array of report objects
 *   whose `type` is `csp-violation`.
 * Report objects carrying any other `type` are ignored, and unusable entries
 * yield an empty list so the route can reject the body with 400.
 */
function extractReports(body) {
  if (!isPlainObject(body) && !Array.isArray(body)) return [];
  const items = Array.isArray(body) ? body : [body];
  const candidates = [];
  for (const item of items) {
    if (!isPlainObject(item)) continue;

    if (typeof item.type === 'string') {
      if (item.type === 'csp-violation') candidates.push(normalizeModernReport(item));
      continue; // any other report type (deprecation, crash, ...) is ignored
    }

    const wrapped = item['csp-report'];
    if (isPlainObject(wrapped)) {
      candidates.push(wrapped);
      continue;
    }

    if (isPlainObject(item.body)) {
      candidates.push(normalizeModernReport({ type: 'csp-violation', body: item.body, url: item.url }));
      continue;
    }

    candidates.push(item);
  }
  return candidates;
}

/**
 * Sanitise a raw CSP report object into a whitelisted, redacted, truncated,
 * numeric-coerced plain object. Returns null when the payload is not a
 * recognisable CSP violation report (missing every known field, non-object,
 * array). Unknown fields are dropped.
 */
function sanitizeReport(report) {
  if (report === null || typeof report !== 'object' || Array.isArray(report)) return null;

  const hasKnownField = REQUIRED_FIELDS.some((field) => report[field] !== undefined);
  if (!hasKnownField) return null;

  const sanitized = {};
  for (const { reportField, outputField, kind } of FIELD_MAP) {
    const value = report[reportField];
    if (value === undefined || value === null) continue;

    if (kind === 'number') {
      const coerced = coerceSafeInteger(value);
      if (coerced !== null) sanitized[outputField] = coerced;
      continue;
    }

    if (typeof value !== 'string') continue;

    if (kind === 'url') {
      sanitized[outputField] = truncate(redactUrl(value), URL_FIELD_LIMIT);
    } else if (kind === 'long') {
      sanitized[outputField] = truncate(value, LONG_FIELD_LIMIT);
    } else {
      sanitized[outputField] = truncate(value, SHORT_FIELD_LIMIT);
    }
  }

  return sanitized;
}

module.exports = {
  redactUrl,
  extractReport,
  extractReports,
  normalizeModernReport,
  sanitizeReport,
  SENSITIVE_PARAM_NAMES,
  URL_FIELDS,
  KNOWN_REPORT_FIELDS,
};

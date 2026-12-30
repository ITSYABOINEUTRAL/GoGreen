'use strict';

const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const logger = require('../logger');
const db = require('../db/schema');
const {
  extractReports,
  sanitizeReport,
} = require('../utils/cspReportSanitize');

// Bound the accepted report body. Browser reports are small; anything larger
// is treated as abuse, not as a report.
const MAX_REPORT_BYTES = 32 * 1024;

// Stored-row cap for the csp_reports table; the oldest rows are deleted so a
// report flood cannot grow storage without bound (#441).
function getRowCap() {
  const parsed = parseInt(process.env.CSP_REPORT_MAX_ROWS || '1000', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1000;
}

// Create rate-limit stores only when the route is first used, mirroring the
// lazy pattern in routes/index.js so express-rate-limit's creation-stack
// validation stays quiet.
function lazyRateLimit(options) {
  let middleware;
  return (req, res, next) => {
    if (!middleware) {
      middleware = rateLimit({
        ...options,
        validate: { ...options.validate, creationStack: false },
      });
    }
    return middleware(req, res, next);
  };
}

const reportLimiter = lazyRateLimit({
  windowMs: parseInt(process.env.CSP_REPORT_RATE_LIMIT_WINDOW_MS || '60000', 10),
  max: parseInt(process.env.CSP_REPORT_RATE_LIMIT_MAX || '60', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many CSP reports, try again later',
    code: 'rate_limited',
  },
});

function badRequest(res, code, message) {
  return res.status(400).json({ success: false, error: code, message, code });
}

/**
 * Persist one already-sanitized report into `csp_reports` and trim the table
 * back to the configured row cap by deleting the oldest rows.
 */
async function persistSanitizedReport(sanitized) {
  await db.query(
    `INSERT INTO csp_reports
       (document_uri, violated_directive, effective_directive, blocked_uri, status_code, report_json)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      sanitized.document_uri || null,
      sanitized.violated_directive || null,
      sanitized.effective_directive || null,
      sanitized.blocked_uri || null,
      Number.isInteger(sanitized.status_code) ? sanitized.status_code : null,
      JSON.stringify(sanitized),
    ]
  );

  const cap = getRowCap();
  const { rows } = await db.query(
    'SELECT id FROM csp_reports ORDER BY id DESC LIMIT 1 OFFSET $1',
    [cap - 1]
  );
  if (Array.isArray(rows) && rows.length > 0) {
    await db.query('DELETE FROM csp_reports WHERE id < $1', [rows[0].id]);
  }
}

/**
 * Handle one sanitized CSP violation report: log it at warn level and persist
 * it into the `csp_reports` table (#441). Persistence failures are logged and
 * swallowed so report ingestion keeps answering 204 and browsers keep
 * submitting violations even when storage hiccups. Only sanitized payloads
 * ever reach this function, so raw report bodies are never stored.
 */
async function handleReport(sanitizedReport) {
  logger.warn(`[csp-report] ${JSON.stringify(sanitizedReport)}`);
  try {
    await persistSanitizedReport(sanitizedReport);
  } catch (error) {
    logger.error(
      `[csp-report] Failed to persist sanitized report: ${error && error.message}`
    );
  }
  return sanitizedReport;
}

// Unauthenticated by design: browsers POST violation reports without
// application credentials, so this router is mounted before CSRF protection.
router.post('/csp-reports', reportLimiter, async (req, res, next) => {
  try {
    // Raw-length guard that works alongside the app-wide parsers: reject
    // declared oversize bodies before inspecting the payload.
    const contentLength = Number.parseInt(req.headers['content-length'] || '', 10);
    if (Number.isFinite(contentLength) && contentLength > MAX_REPORT_BYTES) {
      return badRequest(res, 'csp_report_too_large', 'CSP report payload exceeds size limit');
    }

    const raw = req.body;
    if (raw === undefined || raw === null) {
      return badRequest(res, 'csp_report_invalid', 'CSP report body must be JSON');
    }

    // Parsed-size guard for requests whose declared length was absent or
    // understated (chunked uploads).
    const serialized = JSON.stringify(raw);
    if (serialized === undefined || serialized.length > MAX_REPORT_BYTES) {
      return badRequest(res, 'csp_report_too_large', 'CSP report payload exceeds size limit');
    }

    // Legacy wrapped/bare reports and Reporting API payloads both flatten
    // into candidate kebab-case report objects; unusable bodies sanitize to
    // nothing and are rejected as malformed.
    const sanitizedReports = [];
    for (const candidate of extractReports(raw)) {
      const sanitized = sanitizeReport(candidate);
      if (sanitized) sanitizedReports.push(sanitized);
    }
    if (sanitizedReports.length === 0) {
      return badRequest(res, 'csp_report_malformed', 'Malformed CSP violation report');
    }

    for (const sanitized of sanitizedReports) {
      await handleReport(sanitized);
    }
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

// Map body-parser failures (malformed JSON, over-limit bodies) and unexpected
// handler errors onto the generic error body shape used elsewhere. Clients
// never see parser internals or stack traces from this router.
router.use((error, req, res, next) => {
  const tooLarge =
    error &&
    (error.type === 'entity.too.large' || error.status === 413 || error.statusCode === 413);
  if (tooLarge) {
    return badRequest(res, 'csp_report_too_large', 'CSP report payload exceeds size limit');
  }

  const parserFailure =
    error &&
    (error.type === 'entity.parse.failed' ||
      error instanceof SyntaxError ||
      error.status === 400);
  if (parserFailure) {
    return badRequest(res, 'csp_report_malformed', 'Malformed CSP violation report');
  }

  logger.error(
    `[csp-report] Unexpected ingestion failure: ${error && error.message}`
  );
  return res.status(500).json({
    success: false,
    error: 'internal_error',
    message: 'CSP report ingestion failed',
    code: 'internal_error',
  });
});

module.exports = router;
module.exports.handleReport = handleReport;
module.exports.persistSanitizedReport = persistSanitizedReport;
module.exports.sanitizeReport = sanitizeReport;
module.exports.MAX_REPORT_BYTES = MAX_REPORT_BYTES;

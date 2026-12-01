/**
 * Middleware to strip sensitive fields from API responses
 * This is a safety net to ensure stellar_secret_key and password are never exposed
 */

const SENSITIVE_FIELDS = [
  'stellar_secret_key',
  'stellar_mnemonic',
  'webhook_secret',
  'password',
];

/**
 * Recursively strip sensitive fields from an object
 */
function stripSensitiveFields(obj, exposedFields = []) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => stripSensitiveFields(item, exposedFields));
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!SENSITIVE_FIELDS.includes(key) || exposedFields.includes(key)) {
      sanitized[key] = stripSensitiveFields(value, exposedFields);
    }
  }
  return sanitized;
}

/**
 * Middleware to sanitize response JSON
 */
function sanitizeResponse(req, res, next) {
  const originalJson = res.json;

  res.json = function (data) {
    const sanitized = stripSensitiveFields(data, res.locals?.exposeSensitiveFields || []);
    return originalJson.call(this, sanitized);
  };

  next();
}

module.exports = { sanitizeResponse, stripSensitiveFields };

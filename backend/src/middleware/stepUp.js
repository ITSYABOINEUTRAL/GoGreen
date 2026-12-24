const jwt = require('jsonwebtoken');
const { err } = require('./error');

// #428: short-lived, action-scoped step-up verification.
// A step-up token is issued by POST /api/auth/step-up after a fresh password
// or TOTP check and is bound to a single action (e.g. 'wallet:update').
// Sensitive endpoints require it via requireStepUp('action').

const STEP_UP_TTL = '5m';
const STEP_UP_SCOPE = 'step_up';

function getSecret() {
  return process.env.JWT_SECRET;
}

function issueStepUpToken(userId, action) {
  return jwt.sign({ id: userId, scope: STEP_UP_SCOPE, action }, getSecret(), {
    expiresIn: STEP_UP_TTL,
  });
}

function readStepUpToken(req) {
  const header = req.headers['x-step-up-token'];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const bodyToken = req.body && req.body.step_up_token;
  if (typeof bodyToken === 'string' && bodyToken.trim()) return bodyToken.trim();
  return null;
}

function requireStepUp(action) {
  return (req, res, next) => {
    const token = readStepUpToken(req);
    if (!token) {
      return err(
        res,
        401,
        'Additional verification is required before making this change',
        'step_up_required'
      );
    }

    let claims;
    try {
      claims = jwt.verify(token, getSecret(), { clockTolerance: 5 });
    } catch (e) {
      const expired = e && e.name === 'TokenExpiredError';
      return err(
        res,
        401,
        expired
          ? 'Your verification has expired. Please verify again.'
          : 'Invalid verification token. Please verify again.',
        expired ? 'step_up_expired' : 'step_up_invalid'
      );
    }

    if (claims.scope !== STEP_UP_SCOPE || !claims.id || claims.action !== action) {
      return err(
        res,
        401,
        'This verification does not cover the requested action',
        'step_up_scope_mismatch'
      );
    }

    if (String(claims.id) !== String(req.user && req.user.id)) {
      return err(res, 401, 'Invalid verification token', 'step_up_invalid');
    }

    req.stepUp = { action: claims.action, exp: claims.exp };
    return next();
  };
}

module.exports = { issueStepUpToken, requireStepUp, STEP_UP_SCOPE, STEP_UP_TTL };

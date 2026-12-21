const jwt = require('jsonwebtoken');
const db = require('../db/schema');
const { err } = require('./error');
const { resolveStaffAccess, recordActivity } = require('../services/farmAccess');

module.exports = async (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return err(res, 401, 'No token provided', 'missing_token');

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET, { clockTolerance: 30 });
    // Check if user is still active
    const { rows } = await db.query('SELECT active FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0] || (rows[0].active !== 1 && rows[0].active !== true)) {
      return err(res, 401, 'Account deactivated', 'deactivated');
    }
    // Defence in depth: authenticated responses must never be stored by
    // shared caches (service worker, proxies, browsers).
    res.set('Cache-Control', 'private, no-store');

    // Farm staff act for the owner's farm by sending X-Farm-Id. The request
    // then runs as the owner's farmer identity, but only if the staff member's
    // role allows this exact method and path (see services/farmAccess.js).
    const farmHeader = req.headers['x-farm-id'];
    if (farmHeader !== undefined && String(farmHeader) !== String(req.user.id)) {
      const farmId = Number(farmHeader);
      if (!Number.isInteger(farmId) || farmId < 1) {
        return err(res, 400, 'Invalid X-Farm-Id', 'validation_error');
      }
      const access = await resolveStaffAccess(req.user.id, farmId, req.method, req.originalUrl);
      if (!access.ok) return err(res, access.status, access.message, access.code);

      const actorId = req.user.id;
      req.user = { ...req.user, id: farmId, role: 'farmer', actor_id: actorId, acting_for_farm: true };
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.on('finish', () => {
          if (res.statusCode < 400) recordActivity(farmId, actorId, req.method, req.originalUrl, res.statusCode);
        });
      }
    }
    next();
  } catch (e) {
    if (e instanceof jwt.TokenExpiredError)
      return err(res, 401, 'Token expired', 'token_expired');
    err(res, 401, 'Invalid token', 'invalid_token');
  }
};

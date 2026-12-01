const jwt = require('jsonwebtoken');
const db = require('../db/schema');

module.exports = async function adminAuth(req, res, next) {
  const token = req.headers.authorization?.startsWith('Bearer ')
    ? req.headers.authorization.slice('Bearer '.length)
    : null;
  if (!token) return res.status(401).json({ error: 'No token provided' });

  const secret = process.env.JWT_SECRET;
  if (!secret) return res.status(500).json({ error: 'Authentication is not configured' });

  try {
    const user = jwt.verify(token, secret, { clockTolerance: 30 });
    const { rows } = await db.query('SELECT active FROM users WHERE id = $1', [user.id]);
    if (!rows[0] || (rows[0].active !== 1 && rows[0].active !== true)) {
      return res.status(401).json({ error: 'Account deactivated' });
    }
    if (user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });

    req.user = user;
    res.set('Cache-Control', 'private, no-store');
    return next();
  } catch (error) {
    const message = error instanceof jwt.TokenExpiredError ? 'Token expired' : 'Invalid token';
    return res.status(401).json({ error: message });
  }
};

const jwt = require('jsonwebtoken');
const db = require('../db/schema');

// Public browse endpoints remain available when a token is missing or invalid.
// A valid active user's role can still shape the response safely.
module.exports = async (req, res, next) => {
  const authorization = req.headers.authorization;
  const token = authorization?.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length)
    : null;

  if (!token) return next();

  try {
    const user = jwt.verify(token, process.env.JWT_SECRET, { clockTolerance: 30 });
    const { rows } = await db.query('SELECT active FROM users WHERE id = $1', [user.id]);
    if (rows[0] && (rows[0].active === 1 || rows[0].active === true)) {
      req.user = user;
      res.set('Cache-Control', 'private, no-store');
    }
  } catch {
    // Invalid optional credentials should not make public browsing unavailable.
  }

  next();
};

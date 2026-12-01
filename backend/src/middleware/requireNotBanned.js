module.exports = function requireNotBanned(req, res, next) {
  if (req.user && (req.user.banned_at || req.user.active === false)) {
    return res.status(403).json({
      error: 'Your account has been suspended. Please contact support if you believe this is an error.',
    });
  }
  next();
};

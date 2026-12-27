const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const db = require('../db/schema');
const { currentTimestamp } = require('../db/dialect');
const {
  createWalletFromMnemonic,
  deriveKeypairFromMnemonic,
  getBalance,
} = require('../utils/stellar');
const validate = require('../middleware/validate');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const logger = require('../logger');
const { createPerIpRateLimiter } = require('../middleware/rateLimitPerUser');
const { csrfTokenHandler, generateCsrfToken } = require('../middleware/csrf');
const { encrypt, decrypt } = require('../utils/crypto');
const { issueVerificationToken } = require('../services/emailVerificationService');
const { sendVerificationEmail } = require('../services/emailService');

const loginRateLimit = createPerIpRateLimiter(
  parseInt(process.env.RATE_LIMIT_LOGIN_MAX || '5', 10),
  60 * 1000
);
const registerRateLimit = createPerIpRateLimiter(
  parseInt(process.env.RATE_LIMIT_REGISTER_MAX || '3', 10),
  60 * 1000
);

const ACCESS_TOKEN_TTL = '15m';
const REFRESH_TOKEN_TTL = 30 * 24 * 60 * 60 * 1000; // 30 days in ms

// ── Mnemonic encryption helpers ──────────────────────────────────────────────
// We derive a 32-byte key from the user's password using scrypt, then
// AES-256-GCM encrypt the mnemonic. The salt + iv + authTag + ciphertext are
// all stored together as a single hex string so the column is self-contained.

const PARAM_SETS = { 1: { N: 16384, r: 8, p: 1, dkLen: 32 } };
const CURRENT_PARAM_VERSION = 1;

async function encryptMnemonic(mnemonic, password) {
  const salt = crypto.randomBytes(16);
  const key = await new Promise((resolve, reject) =>
    crypto.scrypt(
      password,
      salt,
      PARAM_SETS[CURRENT_PARAM_VERSION].dkLen,
      PARAM_SETS[CURRENT_PARAM_VERSION],
      (e, k) => (e ? reject(e) : resolve(k))
    )
  );
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(mnemonic, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  // layout: salt(16) | iv(12) | tag(16) | ciphertext
  return Buffer.concat([Buffer.from([CURRENT_PARAM_VERSION]), salt, iv, tag, ct]).toString('hex');
}

async function decryptMnemonic(encryptedHex, password) {
  const buf = Buffer.from(encryptedHex, 'hex');
  if (buf.length < 45) return null;
  const params = PARAM_SETS[buf[0]];
  if (!params) return null;
  const salt = buf.subarray(1, 17);
  const iv = buf.subarray(17, 29);
  const tag = buf.subarray(29, 45);
  const ct = buf.subarray(45);
  const key = await new Promise((resolve, reject) =>
    crypto.scrypt(
      password,
      salt,
      params.dkLen,
      params,
      (e, k) => (e ? reject(e) : resolve(k))
    )
  );
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  try {
    return decipher.update(ct) + decipher.final('utf8');
  } catch {
    return null; // wrong password → auth tag mismatch
  }
}

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  maxAge: REFRESH_TOKEN_TTL,
  // Both versioned and unversioned routes share this cookie path.
  path: '/api',
};

function signAccessToken(payload) {
  return jwt.sign(payload, getJwtSecret(), { expiresIn: ACCESS_TOKEN_TTL });
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || (process.env.NODE_ENV === 'production' && Buffer.byteLength(secret, 'utf8') < 32)) {
    throw new Error('JWT_SECRET must be configured with at least 32 bytes in production');
  }
  return secret;
}

function generateRefreshToken() {
  return crypto.randomBytes(40).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

// #427: session metadata. Only coarse, non-identifying values are stored so the
// session list can never leak raw tokens or exact location data.
function describeClient(userAgent) {
  const ua = typeof userAgent === 'string' ? userAgent : '';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/i.test(ua)
      ? 'Opera'
      : /Chrome\//i.test(ua)
        ? 'Chrome'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : /Safari\//i.test(ua)
            ? 'Safari'
            : /curl|node|axios|python/i.test(ua)
              ? 'API client'
              : 'Unknown browser';
  const os = /Windows/i.test(ua)
    ? 'Windows'
    : /Android/i.test(ua)
      ? 'Android'
      : /iPhone|iPad|iOS/i.test(ua)
        ? 'iOS'
        : /Mac OS X|Macintosh/i.test(ua)
          ? 'macOS'
          : /Linux/i.test(ua)
            ? 'Linux'
            : 'Unknown OS';
  return `${browser} on ${os}`;
}

// Coarse region only (e.g. "US"), never a full IP address or city.
function approximateLocation(req) {
  const country =
    req?.headers?.['cf-ipcountry'] ||
    req?.headers?.['x-country-code'] ||
    req?.headers?.['x-vercel-ip-country'];
  if (typeof country === 'string' && /^[A-Za-z]{2}$/.test(country.trim())) {
    return country.trim().toUpperCase();
  }
  return null;
}

async function storeRefreshToken(userId, rawToken, familyId = null, meta = {}) {
  const hash = hashToken(rawToken);
  const family = familyId || hash; // new family starts with its own hash as ID
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL).toISOString();
  const device = meta.device || null;
  const location = meta.location || null;
  await db.query(
    'INSERT INTO refresh_tokens (user_id, token_hash, expires_at, family_id, used, device, location, last_used_at) VALUES ($1, $2, $3, $4, 0, $5, $6, $7)',
    [userId, hash, expiresAt, family, device, location, new Date().toISOString()]
  );
  return family;
}

async function storeRefreshTokenWithRetry(userId, rawToken, familyId = null, meta = {}) {
  try {
    await storeRefreshToken(userId, rawToken, familyId, meta);
    return rawToken;
  } catch (error) {
    const uniqueViolation = error.code === '23505' || error.code === 'SQLITE_CONSTRAINT_UNIQUE' || /unique/i.test(error.message);
    if (!uniqueViolation) throw error;
    const replacement = generateRefreshToken();
    await storeRefreshToken(userId, replacement, familyId, meta);
    return replacement;
  }
}

// Returns { newToken, familyId } on success, { reuse: true, userId, familyId } on replay, null on expired/not-found.
async function rotateRefreshToken(userId, oldRawToken) {
  const oldHash = hashToken(oldRawToken);
  const { rows } = await db.query(
    'SELECT * FROM refresh_tokens WHERE token_hash = $1 AND user_id = $2',
    [oldHash, userId]
  );
  const existing = rows[0];
  if (!existing) return null;

  // Replay detected: token exists but was already used — nuke the entire family
  if (existing.used) {
    await db.query('DELETE FROM refresh_tokens WHERE user_id = $1 AND family_id = $2', [
      userId,
      existing.family_id,
    ]);
    return { reuse: true, userId, familyId: existing.family_id };
  }

  if (new Date(existing.expires_at) < new Date()) {
    await db.query('DELETE FROM refresh_tokens WHERE id = $1', [existing.id]);
    return null;
  }

  // Mark old token as used (soft-delete keeps it for reuse detection)
  await db.query('UPDATE refresh_tokens SET used = 1 WHERE id = $1', [existing.id]);
  let newRawToken = generateRefreshToken();
  newRawToken = await storeRefreshTokenWithRetry(userId, newRawToken, existing.family_id, {
    device: existing.device,
    location: existing.location,
  });
  return { newToken: newRawToken, familyId: existing.family_id };
}

/**
 * @swagger
 * tags:
 *   name: Auth
 *   description: Authentication and session management
 */

/**
 * @swagger
 * /api/auth/register:
 *   post:
 *     summary: Register a new user
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password, role]
 *             properties:
 *               name: { type: string }
 *               email: { type: string, format: email }
 *               password: { type: string, minLength: 8 }
 *               role: { type: string, enum: [farmer, buyer] }
 *               ref: { type: string, description: Referral code }
 *     responses:
 *       200:
 *         description: Registration successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token: { type: string, description: JWT access token }
 *                 user: { $ref: '#/components/schemas/User' }
 *       409:
 *         description: Email already exists
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
// POST /api/auth/register
router.post('/register', registerRateLimit, validate.register, async (req, res) => {
  const { name, email, password, role, ref } = req.body;
  try {
    const hashed = await bcrypt.hash(password, 12);
    const wallet = createWalletFromMnemonic();
    const encryptedMnemonic = await encryptMnemonic(wallet.mnemonic, password);
    const encryptedSecretKey = await encrypt(wallet.secretKey);
    const referralCode = crypto.randomBytes(4).toString('hex').toUpperCase();

    let referredBy = null;
    if (ref) {
      const { rows } = await db.query('SELECT id FROM users WHERE referral_code = $1', [ref]);
      if (rows[0]) referredBy = rows[0].id;
    }

    const { rows } = await db.query(
      'INSERT INTO users (name, email, password, role, stellar_public_key, stellar_secret_key, stellar_mnemonic, referral_code, referred_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
      [
        name,
        email,
        hashed,
        role,
        wallet.publicKey,
        encryptedSecretKey,
        encryptedMnemonic,
        referralCode,
        referredBy,
      ]
    );
    const userId = rows[0].id;
    const verificationToken = await issueVerificationToken(userId);
    try {
      await sendVerificationEmail(email, verificationToken);
    } catch (emailError) {
      logger.error('registration verification email failed', {
        userId,
        error: emailError.message,
        stack: emailError.stack,
      });
    }
    const accessToken = signAccessToken({ id: userId, role });
    let rawRefresh = generateRefreshToken();
    rawRefresh = await storeRefreshTokenWithRetry(userId, rawRefresh);

    res.cookie('refreshToken', rawRefresh, COOKIE_OPTIONS);
    res.json({
      token: accessToken,
      user: { id: userId, name, email, role, publicKey: wallet.publicKey, referralCode },
    });
  } catch (e) {
    if (e.message.includes('UNIQUE') || e.code === '23505')
      return res.status(409).json({ error: 'Email already exists' });
    res.status(500).json({ error: e.message });
  }
});

/**
 * @swagger
 * /api/auth/login:
 *   post:
 *     summary: Login with email and password
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email: { type: string, format: email }
 *               password: { type: string }
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token: { type: string, description: JWT access token }
 *                 user: { $ref: '#/components/schemas/User' }
 *       401:
 *         description: Invalid credentials
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
// POST /api/auth/login
router.post('/login', loginRateLimit, validate.login, async (req, res) => {
  const { email, password } = req.body;
  const { rows } = await db.query(
    'SELECT id, name, email, password, role, stellar_public_key FROM users WHERE email = $1',
    [email]
  );
  const user = rows[0];
  if (!user) return err(res, 401, 'Invalid credentials', 'invalid_credentials');

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) return err(res, 401, 'Invalid credentials', 'invalid_credentials');

  const { rows: twoFactorRows } = await db.query(
    'SELECT enabled, totp_secret, backup_codes FROM user_2fa_settings WHERE user_id = $1',
    [user.id],
  );
  const twoFactor = twoFactorRows[0];
  if (twoFactor?.enabled === 1 || twoFactor?.enabled === true || twoFactor?.enabled === '1') {
    const mfaToken = jwt.sign({ id: user.id, scope: 'mfa' }, getJwtSecret(), { expiresIn: '5m' });
    return res.json({ mfa_required: true, mfa_token: mfaToken });
  }

  const accessToken = signAccessToken({ id: user.id, role: user.role });
  let rawRefresh = generateRefreshToken();
  try {
    rawRefresh = await storeRefreshTokenWithRetry(user.id, rawRefresh);
  } catch (error) {
    logger.error('refresh token storage failed', { userId: user.id, error: error.message });
    return err(res, 500, 'Could not start session', 'session_store_failed');
  }

  // #836: set the refresh token before rotating the CSRF cookie so the refresh token
  // remains the first Set-Cookie entry in the response and clients can persist it reliably.
  res.cookie('refreshToken', rawRefresh, COOKIE_OPTIONS);

  // #836: Rotate CSRF token on every login to prevent token-fixation attacks.
  generateCsrfToken(res);
  res.json({
    token: accessToken,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      publicKey: user.stellar_public_key,
    },
  });
});

router.post('/2fa/login', loginRateLimit, async (req, res) => {
  const { mfa_token: mfaToken, code } = req.body || {};
  if (typeof mfaToken !== 'string' || typeof code !== 'string' || !code.trim()) {
    return err(res, 400, 'MFA token and code are required', 'validation_error');
  }

  let claims;
  try {
    claims = jwt.verify(mfaToken, getJwtSecret());
  } catch {
    return err(res, 401, 'Invalid MFA token', 'invalid_mfa_token');
  }
  if (claims.scope !== 'mfa' || !claims.id) {
    return err(res, 401, 'Invalid MFA token', 'invalid_mfa_token');
  }

  const { rows: settingsRows } = await db.query(
    'SELECT enabled, totp_secret, backup_codes FROM user_2fa_settings WHERE user_id = $1',
    [claims.id],
  );
  const settings = settingsRows[0];
  if (!settings || !(settings.enabled === 1 || settings.enabled === true || settings.enabled === '1')) {
    return err(res, 401, 'Two-factor authentication is not enabled', 'mfa_not_enabled');
  }
  if (!(await verifyTwoFactorCode(settings, claims.id, code))) {
    return err(res, 401, 'Invalid verification code', 'invalid_code');
  }

  const { rows: userRows } = await db.query(
    'SELECT id, name, email, role, stellar_public_key FROM users WHERE id = $1',
    [claims.id],
  );
  const user = userRows[0];
  if (!user) return err(res, 401, 'Invalid credentials', 'invalid_credentials');

  const accessToken = signAccessToken({ id: user.id, role: user.role });
  const rawRefresh = await storeRefreshTokenWithRetry(user.id, generateRefreshToken());
  res.cookie('refreshToken', rawRefresh, COOKIE_OPTIONS);
  generateCsrfToken(res);
  return res.json({
    token: accessToken,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      publicKey: user.stellar_public_key,
    },
  });
});

/**
 * GET /api/auth/csrf-token
 * Returns a fresh CSRF token for SPA initialization. (#836)
 * The token is also set as a readable cookie for the double-submit cookie pattern.
 */
router.get('/csrf-token', csrfTokenHandler);

/**
 * @swagger
 * /api/auth/refresh:
 *   post:
 *     summary: Refresh access token using httpOnly refresh token cookie
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: New access token issued
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 token: { type: string }
 *       401:
 *         description: Invalid or expired refresh token
 *         content:
 *           application/json:
 *             schema: { $ref: '#/components/schemas/Error' }
 */
// POST /api/auth/refresh
router.post('/refresh', async (req, res) => {
  const rawToken = req.cookies?.refreshToken;
  if (!rawToken) return res.status(401).json({ error: 'No refresh token' });

  const tokenHash = hashToken(rawToken);
  const { rows } = await db.query('SELECT * FROM refresh_tokens WHERE token_hash = $1', [
    tokenHash,
  ]);
  const stored = rows[0];
  if (!stored) return res.status(401).json({ error: 'Invalid refresh token' });

  if (new Date(stored.expires_at) < new Date()) {
    await db.query('DELETE FROM refresh_tokens WHERE id = $1', [stored.id]);
    res.clearCookie('refreshToken', { path: COOKIE_OPTIONS.path });
    return res.status(401).json({ error: 'Refresh token expired' });
  }

  const result = await rotateRefreshToken(stored.user_id, rawToken);
  if (!result) return res.status(401).json({ error: 'Invalid refresh token' });

  if (result.reuse) {
    logger.warn('refresh_token_reuse_detected', {
      event: 'token_reuse_detected',
      userId: result.userId,
      familyId: result.familyId,
    });
    res.clearCookie('refreshToken', { path: COOKIE_OPTIONS.path });
    return res.status(401).json({ error: 'Token reuse detected', code: 'token_reuse_detected' });
  }

  const { rows: userRows } = await db.query('SELECT id, role FROM users WHERE id = $1', [
    stored.user_id,
  ]);
  const user = userRows[0];
  if (!user) return res.status(401).json({ error: 'User not found' });

  const accessToken = signAccessToken({ id: user.id, role: user.role });
  res.cookie('refreshToken', result.newToken, COOKIE_OPTIONS);
  res.json({ token: accessToken });
});

/**
 * @swagger
 * /api/auth/me:
 *   get:
 *     summary: Get current authenticated user profile
 *     tags: [Auth]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Current user profile
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/User'
 *       401:
 *         description: Invalid or missing token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Error'
 */
router.get('/me', auth, async (req, res) => {
  const { rows } = await db.query(
    'SELECT id, name, email, role, stellar_public_key AS publicKey, referral_code AS referralCode FROM users WHERE id = $1',
    [req.user.id]
  );
  if (!rows[0]) return err(res, 404, 'User not found', 'not_found');
  res.json(rows[0]);
});

// GET /api/auth/stream-token — mints a short-lived, stream-scoped token for
// SSE connections (EventSource can't send an Authorization header, so the
// long-lived access token must never be put in the URL — see #1170).
router.get('/stream-token', auth, (req, res) => {
  const token = jwt.sign(
    { id: req.user.id, scope: 'stream' },
    getJwtSecret(),
    { expiresIn: '60s' }
  );
  res.json({ token, expiresIn: 60 });
});

// PATCH /api/auth/me — update general account fields (name/email)
router.patch('/me', auth, async (req, res) => {
  const { name, email } = req.body || {};
  if (!name && !email) return err(res, 400, 'Nothing to update', 'validation_error');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return err(res, 400, 'Invalid email', 'validation_error');
  }
  try {
    const { rows } = await db.query(
      `UPDATE users SET name = COALESCE($1, name), email = COALESCE($2, email)
       WHERE id = $3
       RETURNING id, name, email, role, stellar_public_key AS "publicKey", referral_code AS "referralCode"`,
      [name || null, email || null, req.user.id]
    );
    if (!rows[0]) return err(res, 404, 'User not found', 'not_found');
    res.json(rows[0]);
  } catch (e) {
    if (e.message.includes('UNIQUE') || e.code === '23505')
      return err(res, 409, 'Email already exists', 'conflict');
    res.status(500).json({ error: e.message });
  }
});

/**
 * @swagger
 * /api/auth/logout:
 *   post:
 *     summary: Logout and invalidate refresh token
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: Logged out successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 ok: { type: boolean }
 */
// POST /api/auth/logout
router.patch('/password', auth, validate.changePassword, async (req, res) => {
  const { current_password: currentPassword, new_password: newPassword } = req.body;

  const { rows } = await db.query('SELECT id, password FROM users WHERE id = $1', [req.user.id]);
  const user = rows[0];
  if (!user) return err(res, 404, 'User not found', 'user_not_found');

  const valid = await bcrypt.compare(currentPassword, user.password);
  if (!valid) return err(res, 401, 'Current password is incorrect', 'invalid_current_password');

  const hashed = await bcrypt.hash(newPassword, 12);
  await db.query('UPDATE users SET password = $1 WHERE id = $2', [hashed, req.user.id]);
  await db.query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.user.id]);

  res.clearCookie('refreshToken', { path: COOKIE_OPTIONS.path });
  res.json({ ok: true });
});

router.post('/logout', async (req, res) => {
  const rawToken = req.cookies?.refreshToken;
  if (rawToken) {
    const hash = hashToken(rawToken);
    await db.query('DELETE FROM refresh_tokens WHERE token_hash = $1', [hash]);
  }
  res.clearCookie('refreshToken', { path: COOKIE_OPTIONS.path });
  res.json({ ok: true });
});

// POST /api/auth/deactivate — soft-deactivate account (GDPR: PII anonymized after 30 days)
router.post('/deactivate', auth, async (req, res) => {
  const { rows } = await db.query('SELECT id FROM users WHERE id = $1', [req.user.id]);
  if (!rows[0]) return err(res, 404, 'User not found', 'not_found');

  await db.query('UPDATE users SET active = 0, deactivated_at = CURRENT_TIMESTAMP WHERE id = $1', [
    req.user.id,
  ]);

  // Revoke all sessions
  await db.query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.user.id]);
  res.clearCookie('refreshToken', { path: COOKIE_OPTIONS.path });
  res.json({
    success: true,
    message: 'Account deactivated. Your data will be anonymized after 30 days.',
  });
});

// DELETE /api/auth/account — self-service account deletion
router.delete('/account', auth, async (req, res) => {
  const force = req.query.force === 'true';

  const { rows } = await db.query('SELECT stellar_public_key FROM users WHERE id = $1', [
    req.user.id,
  ]);
  if (!rows[0]) return err(res, 404, 'User not found', 'not_found');

  // Check Stellar balance — warn if above base reserve (1 XLM)
  if (!force) {
    const balance = await getBalance(rows[0].stellar_public_key);
    if (balance > 1) {
      return res.status(409).json({
        success: false,
        code: 'balance_warning',
        message:
          'Your Stellar wallet still has a balance. Withdraw your funds before deleting your account, or confirm deletion with ?force=true.',
        balance,
        publicKey: rows[0].stellar_public_key,
      });
    }
  }

  // Delete user — cascade handles related rows (orders, refresh_tokens, etc.)
  await db.query('DELETE FROM users WHERE id = $1', [req.user.id]);

  // Clear the refresh token cookie
  res.clearCookie('refreshToken', { path: COOKIE_OPTIONS.path });
  res.json({ success: true, message: 'Account deleted' });
});

/**
 * POST /api/auth/seed-phrase  (password confirmation required)
 * Returns the decrypted mnemonic ONCE per request. Never cached.
 */
router.post('/seed-phrase', auth, validate.confirmPassword, async (req, res) => {
  const { password } = req.body;
  const { rows } = await db.query('SELECT password, stellar_mnemonic FROM users WHERE id = $1', [
    req.user.id,
  ]);
  const user = rows[0];
  if (!user) return err(res, 404, 'User not found', 'not_found');

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) return err(res, 401, 'Incorrect password', 'invalid_credentials');

  if (!user.stellar_mnemonic) {
    return err(
      res,
      404,
      'No seed phrase found for this account. It may have been created before this feature was added.',
      'no_seed_phrase'
    );
  }

  const mnemonic = await decryptMnemonic(user.stellar_mnemonic, password);
  if (!mnemonic) return err(res, 500, 'Failed to decrypt seed phrase', 'decrypt_error');

  // Never log or cache — return once
  res.setHeader('Cache-Control', 'no-store');
  res.json({ mnemonic });
});

/**
 * POST /api/auth/recover
 * Recover wallet access from a BIP39 seed phrase.
 * Body: { email, password, mnemonic }
 * - Verifies the derived public key matches the stored one
 * - Issues a new session (access + refresh tokens)
 */
router.post('/recover', validate.recover, async (req, res) => {
  const { email, password, mnemonic } = req.body;

  const { rows } = await db.query(
    'SELECT id, name, email, password, role, stellar_public_key, stellar_mnemonic FROM users WHERE email = $1',
    [email]
  );
  const user = rows[0];
  if (!user) return err(res, 401, 'Invalid credentials', 'invalid_credentials');

  const validPassword = await bcrypt.compare(password, user.password);
  if (!validPassword) return err(res, 401, 'Invalid credentials', 'invalid_credentials');

  // Derive keypair from the provided mnemonic and verify it matches
  let derived;
  try {
    derived = deriveKeypairFromMnemonic(mnemonic.trim());
  } catch {
    return err(res, 400, 'Invalid mnemonic phrase', 'invalid_mnemonic');
  }

  if (derived.publicKey !== user.stellar_public_key) {
    return err(res, 401, 'Seed phrase does not match this account', 'mnemonic_mismatch');
  }

  // Re-encrypt mnemonic with current password (in case it was missing)
  if (!user.stellar_mnemonic) {
    const encryptedMnemonic = await encryptMnemonic(mnemonic.trim(), password);
    await db.query('UPDATE users SET stellar_mnemonic = $1 WHERE id = $2', [
      encryptedMnemonic,
      user.id,
    ]);
  }

  const accessToken = signAccessToken({ id: user.id, role: user.role });
  let rawRefresh = generateRefreshToken();
  rawRefresh = await storeRefreshTokenWithRetry(user.id, rawRefresh);

  res.cookie('refreshToken', rawRefresh, COOKIE_OPTIONS);
  res.json({
    token: accessToken,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      publicKey: user.stellar_public_key,
    },
  });
});

/**
 * POST /api/auth/2fa/setup
 * Initiate 2FA setup: generate TOTP secret and return QR code
 */
router.post('/2fa/setup', auth, async (req, res) => {
  try {
    const { rows: currentSettings } = await db.query(
      'SELECT enabled FROM user_2fa_settings WHERE user_id = $1',
      [req.user.id],
    );
    const currentlyEnabled = currentSettings[0]?.enabled === true || Number(currentSettings[0]?.enabled) === 1;
    if (currentlyEnabled) {
      return err(
        res,
        409,
        'Two-factor authentication is already enabled. Disable it with a current verification code before setting up a new secret.',
        'mfa_already_enabled',
      );
    }

    const secret = speakeasy.generateSecret({
      name: `GoGreen (${req.user.id})`,
      issuer: 'GoGreen',
      length: 32,
    });

    const qrCode = await QRCode.toDataURL(secret.otpauth_url);

    // #425: persist the pending (not yet active) secret encrypted at rest so the
    // client never has to send it back and it is never returned after enrollment.
    const encryptedSecret = await encrypt(secret.base32);
    const nowExpression = currentTimestamp(db.isPostgres);
    await db.query(
      `INSERT INTO user_2fa_settings (user_id, totp_secret, backup_codes, enabled, created_at)
       VALUES ($1, $2, '[]', 0, ${nowExpression})
       ON CONFLICT (user_id) DO UPDATE SET
       totp_secret = $2, backup_codes = '[]', enabled = 0, updated_at = ${nowExpression}`,
      [req.user.id, encryptedSecret]
    );

    res.json({
      secret: secret.base32,
      qrCode,
      backupCodes: generateBackupCodes(10),
    });
  } catch (e) {
    logger.error('2fa_setup_error', { error: e.message });
    res.status(500).json({ error: 'Failed to generate 2FA setup' });
  }
});

/**
 * POST /api/auth/2fa/verify
 * Verify TOTP code and enable 2FA
 * Body: { secret, code, backupCodes }
 */
router.post('/2fa/verify', auth, validate.verify2FA, async (req, res) => {
  const { code, backupCodes } = req.body;

  try {
    // #425: the pending secret is read from encrypted storage, never from the client.
    const { rows } = await db.query(
      'SELECT totp_secret FROM user_2fa_settings WHERE user_id = $1',
      [req.user.id]
    );
    const storedSecret = rows[0]?.totp_secret;
    if (!storedSecret) {
      return err(res, 400, 'No pending 2FA enrollment found', 'mfa_setup_required');
    }

    let secret;
    try {
      secret = await decrypt(storedSecret);
    } catch {
      secret = storedSecret;
    }

    // Verify the TOTP code
    const verified = speakeasy.totp.verify({
      secret,
      encoding: 'base32',
      token: code,
      window: 2,
    });

    if (!verified) {
      return err(res, 400, 'Invalid verification code', 'invalid_code');
    }

    // #426: store only salted hashes of the one-time recovery codes
    const hashedBackupCodes = hashRecoveryCodes(backupCodes);

    // Activate 2FA. SQLite uses datetime('now'); PostgreSQL uses NOW().
    const nowExpression = currentTimestamp(db.isPostgres);
    await db.query(
      `UPDATE user_2fa_settings SET backup_codes = $1, enabled = 1, updated_at = ${nowExpression}
       WHERE user_id = $2`,
      [JSON.stringify(hashedBackupCodes), req.user.id]
    );

    res.json({ success: true, message: '2FA enabled successfully' });
  } catch (e) {
    logger.error('2fa_verify_error', { error: e.message, userId: req.user.id });
    res.status(500).json({ error: 'Failed to verify 2FA' });
  }
});

/**
 * GET /api/auth/2fa/status
 * Check if 2FA is enabled for the current user
 */
router.get('/2fa/status', auth, async (req, res) => {
  try {
    const { rows } = await db.query('SELECT enabled FROM user_2fa_settings WHERE user_id = $1', [
      req.user.id,
    ]);

    const enabled = rows[0]?.enabled === 1 || rows[0]?.enabled === true || rows[0]?.enabled === '1';
    res.json({ enabled });
  } catch (e) {
    logger.error('2fa_status_error', { error: e.message });
    res.status(500).json({ error: 'Failed to check 2FA status' });
  }
});

/**
 * POST /api/auth/2fa/disable
 * Disable 2FA for the current user
 */
router.post('/2fa/disable', auth, async (req, res) => {
  try {
    const { code, password } = req.body || {};
    if (typeof password !== 'string' || !password) {
      return err(res, 400, 'Password is required to disable 2FA', 'validation_error');
    }
    if (typeof code !== 'string' || !code.trim()) {
      return err(res, 400, 'A verification code is required', 'invalid_code');
    }

    // #425: disabling MFA requires re-authentication with the account password.
    const { rows: userRows } = await db.query('SELECT password FROM users WHERE id = $1', [
      req.user.id,
    ]);
    const user = userRows[0];
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return err(res, 401, 'Invalid credentials', 'invalid_credentials');
    }

    const { rows } = await db.query(
      'SELECT enabled, totp_secret, backup_codes FROM user_2fa_settings WHERE user_id = $1',
      [req.user.id],
    );
    const settings = rows[0];
    if (!settings || !(await verifyTwoFactorCode(settings, req.user.id, code))) {
      return err(res, 401, 'Invalid verification code', 'invalid_code');
    }

    const nowExpression = currentTimestamp(db.isPostgres);
    await db.query(
      `UPDATE user_2fa_settings SET enabled = 0, updated_at = ${nowExpression} WHERE user_id = $1`,
      [req.user.id]
    );

    res.json({ success: true, message: '2FA disabled successfully' });
  } catch (e) {
    logger.error('2fa_disable_error', { error: e.message });
    res.status(500).json({ error: 'Failed to disable 2FA' });
  }
});

async function verifyTwoFactorCode(settings, userId, code) {
  const storedSecret = settings.totp_secret || settings.secret;
  if (storedSecret) {
    let secret = storedSecret;
    try {
      secret = await decrypt(storedSecret);
    } catch {
      secret = storedSecret;
    }
    if (speakeasy.totp.verify({ secret, encoding: 'base32', token: code, window: 2 })) {
      return true;
    }
  }

  return consumeRecoveryCode(settings, userId, code);
}

/**
 * #426: One-time MFA recovery codes.
 *
 * Codes are stored only as salted scrypt hashes (never plaintext) and each
 * entry is consumed atomically: the UPDATE is guarded by the exact stored
 * hash so two concurrent requests can never redeem the same code twice.
 */
const RECOVERY_CODE_COUNT = 10;
const RECOVERY_CODE_BYTES = 5; // 10 hex chars per code

function normalizeRecoveryCode(code) {
  return String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashRecoveryCode(code, salt) {
  return crypto.scryptSync(normalizeRecoveryCode(code), salt, 32).toString('hex');
}

function parseRecoveryCodes(raw) {
  let entries = raw || [];
  if (typeof entries === 'string') {
    try {
      entries = JSON.parse(entries);
    } catch {
      entries = [];
    }
  }
  return Array.isArray(entries) ? entries : [];
}

async function consumeRecoveryCode(settings, userId, code) {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) return false;

  const entries = parseRecoveryCodes(settings.backup_codes);
  const nowExpression = currentTimestamp(db.isPostgres);

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    let matched = false;
    let remaining;

    if (typeof entry === 'string' && /^[a-f0-9]{64}$/i.test(entry)) {
      // Existing accounts have unsalted SHA-256 entries. Keep them redeemable
      // through this one-time migration path, then remove the matching entry.
      const legacyInputs = [...new Set([String(code), normalized])];
      matched = legacyInputs.some((input) => {
        const candidate = crypto.createHash('sha256').update(input).digest();
        const expected = Buffer.from(entry, 'hex');
        return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
      });
      if (matched) remaining = entries.filter((_, entryIndex) => entryIndex !== index);
    } else if (entry && typeof entry === 'object' && !entry.used && entry.salt && entry.hash) {
      const candidate = hashRecoveryCode(normalized, entry.salt);
      const expected = Buffer.from(entry.hash, 'hex');
      const actual = Buffer.from(candidate, 'hex');
      matched = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
      if (matched) {
        remaining = entries.map((storedEntry) =>
          storedEntry && storedEntry.hash === entry.hash && storedEntry.salt === entry.salt
            ? { ...storedEntry, used: true }
            : storedEntry,
        );
      }
    }
    if (!matched) continue;

    // Atomic single-use: the UPDATE is guarded by the exact stored payload, so
    // only one concurrent request can flip this code to used.
    const { rowCount } = await db.query(
      `UPDATE user_2fa_settings
          SET backup_codes = $1, updated_at = ${nowExpression}
        WHERE user_id = $2 AND backup_codes = $3`,
      [JSON.stringify(remaining), userId, JSON.stringify(entries)],
    );
    if (!rowCount) return false;

    logger.info('mfa_recovery_code_used', {
      userId,
      remaining: remaining.filter((storedEntry) =>
        typeof storedEntry === 'string' || !storedEntry?.used,
      ).length,
    });
    return true;
  }
  return false;
}

/**
 * Helper: Generate one-time recovery codes (plaintext, shown once).
 */
function generateBackupCodes(count = RECOVERY_CODE_COUNT) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    codes.push(crypto.randomBytes(RECOVERY_CODE_BYTES).toString('hex').toUpperCase());
  }
  return codes;
}

/**
 * Helper: Hash recovery codes for storage (salted, non-reversible).
 */
function hashRecoveryCodes(codes) {
  return codes.map((code) => {
    const salt = crypto.randomBytes(16).toString('hex');
    return { salt, hash: hashRecoveryCode(code, salt), used: false };
  });
}

module.exports = router;
module.exports.encryptMnemonic = encryptMnemonic;
module.exports.decryptMnemonic = decryptMnemonic;

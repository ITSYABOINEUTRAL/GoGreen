/**
 * Farm staff at /api/farm-team.
 *
 *   GET    /                 owner: list staff and pending invitations
 *   POST   /invitations      owner: invite someone by email with roles; returns the invite token once
 *   PATCH  /:id              owner: change a member's roles
 *   DELETE /:id              owner: remove a member (or withdraw an invitation)
 *   GET    /activity         owner: staff actions on the farm, newest first
 *   GET    /memberships      any account: the farms this account is active staff of
 *   POST   /accept           any account: accept an invitation with its token
 *
 * Roles: listings (manage listings), fulfillment (work orders), reports (view
 * reports). Membership administration is owner-only, and so are payouts: staff
 * requests never reach the wallet routes (see services/farmAccess.js).
 */
const crypto = require('crypto');
const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { ROLES, parseRoles } = require('../services/farmAccess');

const MAX_STAFF = 25;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

/** The caller must be a farm owner acting as themselves, never as staff. */
function requireOwner(req, res) {
  if (req.user.role !== 'farmer' || req.user.acting_for_farm) {
    err(res, 403, 'Only the farm owner can manage staff', 'forbidden');
    return false;
  }
  return true;
}

function parseRoleList(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const roles = [...new Set(value.map(String))];
  if (!roles.every((r) => ROLES.includes(r))) return null;
  return ROLES.filter((r) => roles.includes(r));
}

function present(row) {
  return {
    id: row.id,
    email: row.email,
    roles: parseRoles(row.roles),
    status: row.status,
    user_id: row.user_id,
    invited_at: row.invited_at,
    accepted_at: row.accepted_at,
  };
}

router.get('/', auth, async (req, res) => {
  if (!requireOwner(req, res)) return;
  const { rows } = await db.query(
    `SELECT id, user_id, email, roles, status, invited_at, accepted_at
       FROM farm_members WHERE owner_id = $1 AND status <> 'removed' ORDER BY invited_at ASC, id ASC`,
    [req.user.id],
  );
  res.json({ success: true, data: rows.map(present) });
});

router.post('/invitations', auth, async (req, res) => {
  if (!requireOwner(req, res)) return;
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const roles = parseRoleList(req.body.roles);
  if (!EMAIL_RE.test(email) || email.length > 254) return err(res, 400, 'A valid email is required', 'validation_error');
  if (!roles) return err(res, 400, `roles must be a non-empty list of: ${ROLES.join(', ')}`, 'validation_error');

  const owner = await db.query('SELECT email FROM users WHERE id = $1', [req.user.id]);
  if (owner.rows[0] && String(owner.rows[0].email).toLowerCase() === email) {
    return err(res, 400, 'You cannot invite yourself', 'validation_error');
  }

  const count = await db.query("SELECT COUNT(*) AS n FROM farm_members WHERE owner_id = $1 AND status <> 'removed'", [req.user.id]);
  if (Number(count.rows[0].n) >= MAX_STAFF) {
    return err(res, 409, `A farm can have at most ${MAX_STAFF} staff members`, 'staff_limit');
  }

  const existing = await db.query('SELECT id, status FROM farm_members WHERE owner_id = $1 AND email = $2', [req.user.id, email]);
  if (existing.rows[0] && existing.rows[0].status === 'active') {
    return err(res, 409, 'This person is already on your staff', 'already_member');
  }

  // The token is shown once; only its hash is stored.
  const token = crypto.randomBytes(24).toString('hex');
  if (existing.rows[0]) {
    await db.query(
      `UPDATE farm_members
          SET roles = $1, status = 'invited', user_id = NULL, accepted_at = NULL,
              invite_token_hash = $2, invited_at = CURRENT_TIMESTAMP
        WHERE id = $3 AND owner_id = $4`,
      [roles.join(','), hashToken(token), existing.rows[0].id, req.user.id],
    );
  } else {
    await db.query(
      'INSERT INTO farm_members (owner_id, email, roles, status, invite_token_hash) VALUES ($1, $2, $3, $4, $5)',
      [req.user.id, email, roles.join(','), 'invited', hashToken(token)],
    );
  }
  res.status(201).json({
    success: true,
    data: { email, roles, status: 'invited', invite_token: token, accept_path: `/team?token=${token}` },
  });
});

router.get('/activity', auth, async (req, res) => {
  if (!requireOwner(req, res)) return;
  const { rows } = await db.query(
    `SELECT a.id, a.actor_id, u.name AS actor_name, u.email AS actor_email,
            a.method, a.path, a.status_code, a.created_at
       FROM farm_activity a JOIN users u ON u.id = a.actor_id
      WHERE a.owner_id = $1 ORDER BY a.id DESC LIMIT 100`,
    [req.user.id],
  );
  res.json({ success: true, data: rows });
});

router.get('/memberships', auth, async (req, res) => {
  // A staff member's own account, not an acting-for-farm identity.
  if (req.user.acting_for_farm) return err(res, 403, 'Not available while acting for a farm', 'forbidden');
  const { rows } = await db.query(
    `SELECT m.owner_id, u.name AS farm_name, m.roles
       FROM farm_members m JOIN users u ON u.id = m.owner_id
      WHERE m.user_id = $1 AND m.status = 'active' ORDER BY u.name ASC`,
    [req.user.id],
  );
  res.json({ success: true, data: rows.map((r) => ({ owner_id: r.owner_id, farm_name: r.farm_name, roles: parseRoles(r.roles) })) });
});

router.post('/accept', auth, async (req, res) => {
  if (req.user.acting_for_farm) return err(res, 403, 'Not available while acting for a farm', 'forbidden');
  const token = typeof req.body.token === 'string' ? req.body.token.trim() : '';
  if (!/^[0-9a-f]{48}$/.test(token)) return err(res, 400, 'Invalid invitation token', 'validation_error');

  const found = await db.query(
    "SELECT id, owner_id, email FROM farm_members WHERE invite_token_hash = $1 AND status = 'invited'",
    [hashToken(token)],
  );
  const invite = found.rows[0];
  if (!invite) return err(res, 404, 'This invitation is not valid any more', 'not_found');

  // The invitation is for one email address; only that account can use it.
  const me = await db.query('SELECT email FROM users WHERE id = $1', [req.user.id]);
  if (!me.rows[0] || String(me.rows[0].email).toLowerCase() !== String(invite.email).toLowerCase()) {
    return err(res, 403, 'This invitation was sent to a different email address', 'wrong_account');
  }
  if (invite.owner_id === req.user.id) return err(res, 400, 'You cannot join your own farm', 'validation_error');

  await db.query(
    `UPDATE farm_members
        SET status = 'active', user_id = $1, accepted_at = CURRENT_TIMESTAMP, invite_token_hash = NULL
      WHERE id = $2`,
    [req.user.id, invite.id],
  );
  res.json({ success: true, data: { owner_id: invite.owner_id } });
});

router.patch('/:id', auth, async (req, res) => {
  if (!requireOwner(req, res)) return;
  const id = Number(req.params.id);
  const roles = parseRoleList(req.body.roles);
  if (!Number.isInteger(id) || id < 1) return err(res, 400, 'Invalid member id', 'validation_error');
  if (!roles) return err(res, 400, `roles must be a non-empty list of: ${ROLES.join(', ')}`, 'validation_error');
  const { rows } = await db.query(
    `UPDATE farm_members SET roles = $1 WHERE id = $2 AND owner_id = $3 AND status <> 'removed'
     RETURNING id, user_id, email, roles, status, invited_at, accepted_at`,
    [roles.join(','), id, req.user.id],
  );
  if (!rows[0]) return err(res, 404, 'Staff member not found', 'not_found');
  res.json({ success: true, data: present(rows[0]) });
});

router.delete('/:id', auth, async (req, res) => {
  if (!requireOwner(req, res)) return;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return err(res, 400, 'Invalid member id', 'validation_error');
  const { rowCount } = await db.query(
    `UPDATE farm_members SET status = 'removed', invite_token_hash = NULL
      WHERE id = $1 AND owner_id = $2 AND status <> 'removed'`,
    [id, req.user.id],
  );
  if (!rowCount) return err(res, 404, 'Staff member not found', 'not_found');
  res.json({ success: true, data: { id, status: 'removed' } });
});

module.exports = router;

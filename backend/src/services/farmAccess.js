/**
 * Server-side permissions for farm staff.
 *
 * A staff member keeps their own account. To work for a farm, a request sends
 * `X-Farm-Id: <owner id>`. The auth middleware then calls resolveStaffAccess,
 * which checks that the caller is an active member of that farm and that one
 * of their roles allows this method and path. If it does, the request runs as
 * the farm owner's farmer identity (so the existing routes keep working
 * unchanged) and `req.user.actor_id` carries the real staff account.
 *
 * Everything not listed in RULES is denied to staff. That is what keeps
 * payouts (wallet), membership administration and account settings owner-only.
 */
const db = require('../db/schema');

const ROLES = ['listings', 'fulfillment', 'reports'];

// roles: any one of these grants the rule. methods: omitted means any method.
const RULES = [
  { roles: ['listings'], re: /^\/products(\/|$)/ },
  { roles: ['listings'], re: /^\/batches(\/|$)/ },
  { roles: ['listings'], re: /^\/calendar(\/|$)/ },
  { roles: ['listings'], re: /^\/harvest-plans(\/|$)/ },
  { roles: ['fulfillment'], methods: ['GET'], re: /^\/orders$/ },
  { roles: ['fulfillment'], methods: ['GET', 'PATCH'], re: /^\/orders\/\d+\/status$/ },
  { roles: ['fulfillment', 'reports'], methods: ['GET'], re: /^\/orders\/sales$/ },
  { roles: ['reports'], methods: ['GET'], re: /^\/analytics\/farmer(\/|$)/ },
  { roles: ['reports'], methods: ['GET'], re: /^\/listing-report$/ },
];

/** "/api/v1/products/3?x=1" -> "/products/3" */
function normalizePath(url) {
  const path = String(url).split('?')[0].replace(/^\/api(\/v1)?(?=\/|$)/, '');
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/** Roles of a membership row (stored comma-separated) as an array. */
function parseRoles(value) {
  return String(value || '')
    .split(',')
    .map((r) => r.trim())
    .filter((r) => ROLES.includes(r));
}

/** The roles that would allow `method` on `url`, or [] when staff may never do it. */
function rolesAllowing(method, url) {
  const path = normalizePath(url);
  for (const rule of RULES) {
    if (rule.re.test(path) && (!rule.methods || rule.methods.includes(method.toUpperCase()))) {
      return rule.roles;
    }
  }
  return [];
}

/**
 * Decide whether `userId` may act for farm `ownerId` on this request.
 * Returns { ok: true, roles } or { ok: false, status, code, message }.
 */
async function resolveStaffAccess(userId, ownerId, method, url) {
  const { rows } = await db.query(
    `SELECT m.roles FROM farm_members m
       JOIN users o ON o.id = m.owner_id
      WHERE m.owner_id = $1 AND m.user_id = $2 AND m.status = 'active'
        AND o.role = 'farmer' AND o.active = $3`,
    [ownerId, userId, db.isPostgres ? true : 1],
  );
  if (!rows[0]) {
    return { ok: false, status: 403, code: 'not_a_member', message: 'You are not a staff member of this farm' };
  }
  const roles = parseRoles(rows[0].roles);
  const allowed = rolesAllowing(method, url);
  if (!allowed.some((r) => roles.includes(r))) {
    return {
      ok: false,
      status: 403,
      code: 'role_not_permitted',
      message: 'Your staff role does not allow this action',
    };
  }
  return { ok: true, roles };
}

/** Record a staff mutation so the owner can see who did what. */
async function recordActivity(ownerId, actorId, method, url, statusCode) {
  try {
    await db.query(
      'INSERT INTO farm_activity (owner_id, actor_id, method, path, status_code) VALUES ($1, $2, $3, $4, $5)',
      [ownerId, actorId, method.toUpperCase(), normalizePath(url).slice(0, 200), statusCode],
    );
  } catch {
    // The audit write must never turn a finished request into an error.
  }
}

module.exports = { ROLES, RULES, normalizePath, parseRoles, rolesAllowing, resolveStaffAccess, recordActivity };

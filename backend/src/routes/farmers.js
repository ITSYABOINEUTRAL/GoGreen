const router = require('express').Router();
const jwt = require('jsonwebtoken');
const db = require('../db/schema');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const { err } = require('../middleware/error');
const { sanitizeText } = require('../utils/sanitize');
const crypto = require('crypto');
const { webhookMiddleware } = require('../services/webhookVerify');
const { rewriteImageUrl } = require('../utils/cdn');

const PUBLIC_FIELDS =
  'u.id, u.name, u.bio, u.location, u.avatar_url, u.created_at, u.latitude, u.longitude, u.farm_address, u.verification_status, u.preparation_lead_time_hours, u.timezone, u.show_location, u.show_farm_address, u.show_coordinates';

function optionalAuth(req, _res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return next();

  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET, { clockTolerance: 30 });
  } catch (_e) {
    // A public profile stays public when the token is absent or invalid.
  }
  return next();
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  return ['1', 'true', 't', 'yes', 'y', 'on'].includes(String(value).trim().toLowerCase());
}

function toPublicProfile(row) {
  const {
    verification_status,
    show_location,
    show_farm_address,
    show_coordinates,
    ...farmer
  } = row;
  const showLocation = show_location == null ? true : parseBool(show_location);
  const showFarmAddress = show_farm_address == null ? true : parseBool(show_farm_address);
  const showCoordinates = show_coordinates == null ? true : parseBool(show_coordinates);

  return {
    ...farmer,
    location: showLocation ? farmer.location : null,
    farm_address: showFarmAddress ? farmer.farm_address : null,
    latitude: showCoordinates ? farmer.latitude : null,
    longitude: showCoordinates ? farmer.longitude : null,
    verified: verification_status === 'verified',
  };
}

function requestedNotifySetting(body, fallback = false) {
  const keys = [
    'notify_listings',
    'notifyListings',
    'notify',
    'notifications_enabled',
    'notificationsEnabled',
  ];
  const source = body || {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key)) return parseBool(source[key], fallback);
  }
  return fallback;
}

function hasNotifySetting(body) {
  return [
    'notify_listings',
    'notifyListings',
    'notify',
    'notifications_enabled',
    'notificationsEnabled',
  ].some((key) => Object.prototype.hasOwnProperty.call(body || {}, key));
}

function dbBool(value) {
  return db.isPostgres ? value : Number(value);
}

function followState(isFollowing = false, notifyListings = false) {
  return {
    isFollowing,
    notifyListings,
    is_following: isFollowing,
    notify_listings: notifyListings,
  };
}

// GET /api/farmers/following — the signed-in buyer's manageable following list
router.get('/following', auth, async (req, res) => {
  if (req.user.role !== 'buyer')
    return err(res, 403, 'Only buyers can follow farmers', 'forbidden');

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const { rows: countRows } = await db.query(
    `SELECT COUNT(*) AS count FROM farmer_follows ff
     JOIN users u ON u.id = ff.farmer_id
     WHERE ff.follower_id = $1 AND u.role = 'farmer'`,
    [req.user.id]
  );
  const total = parseInt(countRows[0]?.count || 0, 10);

  const { rows } = await db.query(
    `SELECT ff.farmer_id, ff.notify_listings, ff.created_at AS followed_at,
            u.id, u.name, u.bio, u.location, u.avatar_url, u.verification_status
     FROM farmer_follows ff
     JOIN users u ON u.id = ff.farmer_id
     WHERE ff.follower_id = $1 AND u.role = 'farmer'
     ORDER BY ff.created_at DESC
     LIMIT $2 OFFSET $3`,
    [req.user.id, limit, offset]
  );

  const data = rows.map((row) => ({
    id: row.farmer_id,
    farmer_id: row.farmer_id,
    name: row.name,
    bio: row.bio,
    location: row.location,
    avatar_url: row.avatar_url,
    verified: row.verification_status === 'verified',
    notify_listings: parseBool(row.notify_listings),
    notifyListings: parseBool(row.notify_listings),
    followed_at: row.followed_at,
  }));

  res.json({
    success: true,
    data,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  });
});

// GET /api/farmers/:id/follow — a buyer's follow state, without follower emails
router.get('/:id/follow', optionalAuth, async (req, res) => {
  const state = followState();
  if (req.user?.role !== 'buyer') return res.json({ success: true, ...state });

  const { rows } = await db.query(
    'SELECT notify_listings FROM farmer_follows WHERE follower_id = $1 AND farmer_id = $2',
    [req.user.id, req.params.id]
  );
  if (rows[0]) {
    Object.assign(state, followState(true, parseBool(rows[0].notify_listings)));
  }
  res.json({ success: true, ...state });
});

// POST /api/farmers/:id/follow — follow a farmer (idempotent)
router.post('/:id/follow', auth, async (req, res) => {
  if (req.user.role !== 'buyer')
    return err(res, 403, 'Only buyers can follow farmers', 'forbidden');

  const { rows: farmers } = await db.query(
    "SELECT id FROM users WHERE id = $1 AND role = 'farmer'",
    [req.params.id]
  );
  if (!farmers[0]) return err(res, 404, 'Farmer not found', 'not_found');

  const notifyListings = requestedNotifySetting(req.body);
  await db.query(
    `INSERT INTO farmer_follows (follower_id, farmer_id, notify_listings)
     VALUES ($1, $2, $3)
     ON CONFLICT (follower_id, farmer_id)
     DO UPDATE SET notify_listings = EXCLUDED.notify_listings
     RETURNING follower_id, farmer_id, notify_listings`,
    [req.user.id, req.params.id, dbBool(notifyListings)]
  );

  res.json({
    success: true,
    message: 'Following farmer',
    data: { farmerId: Number(req.params.id), ...followState(true, notifyListings) },
  });
});

// PATCH /api/farmers/:id/follow — update new-listing notification preference
router.patch('/:id/follow', auth, async (req, res) => {
  if (req.user.role !== 'buyer')
    return err(res, 403, 'Only buyers can follow farmers', 'forbidden');
  if (!hasNotifySetting(req.body))
    return err(res, 400, 'notify_listings is required', 'validation_error');

  const notifyListings = requestedNotifySetting(req.body);
  const { rows } = await db.query(
    `UPDATE farmer_follows SET notify_listings = $3
     WHERE follower_id = $1 AND farmer_id = $2
     RETURNING follower_id, farmer_id, notify_listings`,
    [req.user.id, req.params.id, dbBool(notifyListings)]
  );
  if (!rows[0]) return err(res, 404, 'Follow not found', 'not_found');

  res.json({
    success: true,
    message: 'Follow preferences updated',
    data: { farmerId: Number(req.params.id), ...followState(true, notifyListings) },
  });
});

// DELETE /api/farmers/:id/follow — unfollow a farmer (idempotent)
router.delete('/:id/follow', auth, async (req, res) => {
  if (req.user.role !== 'buyer')
    return err(res, 403, 'Only buyers can follow farmers', 'forbidden');

  await db.query('DELETE FROM farmer_follows WHERE follower_id = $1 AND farmer_id = $2', [
    req.user.id,
    req.params.id,
  ]);

  res.json({
    success: true,
    message: 'Unfollowed farmer',
    data: { farmerId: Number(req.params.id), ...followState() },
  });
});

// GET /api/farmers/:id
router.get('/:id', optionalAuth, async (req, res) => {
  const profile = await loadPublicProfile(req.params.id);
  if (!profile) return err(res, 404, 'Farmer not found', 'not_found');

  let followStateForBuyer = followState();
  if (req.user?.role === 'buyer') {
    const { rows: followRows } = await db.query(
      'SELECT notify_listings FROM farmer_follows WHERE follower_id = $1 AND farmer_id = $2',
      [req.user.id, req.params.id]
    );
    if (followRows[0]) {
      followStateForBuyer = followState(true, parseBool(followRows[0].notify_listings));
    }
  }

  res.json({
    success: true,
    data: {
      ...profile,
      ...followStateForBuyer,
    },
  });
});

async function loadPublicProfile(id) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_FIELDS} FROM users u WHERE u.id = $1 AND u.role = 'farmer'`,
    [id]
  );
  if (!rows[0]) return null;

  const { rows: listings } = await db.query(
    `SELECT id, name, description, category, price, quantity, unit, image_url, created_at
     FROM products WHERE farmer_id = $1 AND quantity > 0 ORDER BY created_at DESC`,
    [id]
  );
  const { rows: cooperatives } = await db.query(
    `SELECT c.id, c.name FROM cooperatives c
     JOIN cooperative_members cm ON cm.cooperative_id = c.id
     WHERE cm.user_id = $1`,
    [id]
  );
  const listingsWithImages = listings.map((listing) => ({
    ...listing,
    image_url: rewriteImageUrl(listing.image_url),
  }));
  return { ...toPublicProfile(rows[0]), cooperatives, listings: listingsWithImages };
}

router.get('/me/preview', auth, async (req, res) => {
  if (req.user.role !== 'farmer') {
    return err(res, 403, 'Only farmers can preview a farmer profile', 'forbidden');
  }
  const profile = await loadPublicProfile(req.user.id);
  if (!profile) return err(res, 404, 'Farmer not found', 'not_found');
  res.json({ success: true, data: profile });
});

// PATCH /api/farmers/me
router.patch('/me', auth, validate.farmerProfile, async (req, res) => {
  if (req.user.role !== 'farmer')
    return err(res, 403, 'Only farmers can update a farmer profile', 'forbidden');

  const {
    bio,
    location,
    avatar_url,
    federation_name,
    latitude,
    longitude,
    farm_address,
    show_location,
    show_farm_address,
    show_coordinates,
  } =
    req.body;
  const updates = [];
  const params = [];

  for (const [field, value] of Object.entries({ show_location, show_farm_address, show_coordinates })) {
    if (value !== undefined) {
      updates.push(`${field} = $${params.length + 1}`);
      params.push(dbBool(value));
    }
  }

  if (bio !== undefined) {
    updates.push(`bio = $${params.length + 1}`);
    params.push(bio ? sanitizeText(bio) : null);
  }
  if (location !== undefined) {
    updates.push(`location = $${params.length + 1}`);
    params.push(location ? sanitizeText(location) : null);
  }
  if (avatar_url !== undefined) {
    updates.push(`avatar_url = $${params.length + 1}`);
    params.push(avatar_url || null);
  }
  if (farm_address !== undefined) {
    updates.push(`farm_address = $${params.length + 1}`);
    params.push(farm_address ? sanitizeText(farm_address) : null);
  }
  if (latitude !== undefined) {
    const lat = latitude === null ? null : parseFloat(latitude);
    if (lat !== null && (isNaN(lat) || lat < -90 || lat > 90))
      return err(res, 400, 'Invalid latitude', 'validation_error');
    updates.push(`latitude = $${params.length + 1}`);
    params.push(lat);
  }
  if (longitude !== undefined) {
    const lng = longitude === null ? null : parseFloat(longitude);
    if (lng !== null && (isNaN(lng) || lng < -180 || lng > 180))
      return err(res, 400, 'Invalid longitude', 'validation_error');
    updates.push(`longitude = $${params.length + 1}`);
    params.push(lng);
  }
  if (federation_name !== undefined) {
    const name = federation_name ? federation_name.toLowerCase().trim() : null;
    if (name && !/^[a-z0-9._-]{1,64}$/.test(name))
      return err(
        res,
        400,
        'Federation name may only contain lowercase letters, numbers, dots, hyphens, underscores (max 64 chars)',
        'validation_error'
      );
    if (name) {
      const { rows } = await db.query(
        'SELECT id FROM users WHERE federation_name = $1 AND id != $2',
        [name, req.user.id]
      );
      if (rows[0]) return err(res, 409, 'Federation name already taken', 'conflict');
    }
    updates.push(`federation_name = $${params.length + 1}`);
    params.push(name);
  }

  if (updates.length === 0)
    return res
      .status(400)
      .json({ success: false, message: 'No fields to update', code: 'no_changes' });

  params.push(req.user.id);
  await db.query(`UPDATE users SET ${updates.join(', ')} WHERE id = $${params.length}`, params);

  const { rows } = await db.query(
    `SELECT ${PUBLIC_FIELDS}, federation_name FROM users u WHERE u.id = $1`,
    [req.user.id]
  );
  res.json({ success: true, data: toPublicProfile(rows[0]) });
});

// GET /api/farmers/me/onboarding — guided onboarding checklist derived from persisted state
router.get('/me/onboarding', auth, async (req, res) => {
  if (req.user.role !== 'farmer')
    return err(res, 403, 'Only farmers have an onboarding checklist', 'forbidden');

  const { rows } = await db.query(
    `SELECT name, bio, location, avatar_url, farm_address, latitude, longitude,
            verification_status, stellar_public_key, webhook_url
     FROM users WHERE id = $1`,
    [req.user.id]
  );
  const user = rows[0];
  if (!user) return err(res, 404, 'Farmer not found', 'not_found');

  const { rows: listingRows } = await db.query(
    'SELECT COUNT(*)::int AS count FROM products WHERE farmer_id = $1',
    [req.user.id]
  );
  const listingCount = listingRows[0]?.count || 0;

  const steps = [
    {
      key: 'profile',
      title: 'Complete your farm profile',
      description: 'Add a bio, location and farm address so buyers know who you are.',
      link: '/settings/profile',
      required: true,
      completed: Boolean(user.bio && user.location && user.farm_address),
    },
    {
      key: 'verification',
      title: 'Submit verification documents',
      description: 'Upload your farm documents for review.',
      link: '/settings/verification',
      required: true,
      completed: user.verification_status === 'verified',
    },
    {
      key: 'first_listing',
      title: 'Create your first listing',
      description: 'List at least one product for sale.',
      link: '/dashboard/products/new',
      required: true,
      completed: listingCount > 0,
    },
    {
      key: 'payout',
      title: 'Set up payouts',
      description: 'Connect a Stellar wallet to receive payments.',
      link: '/settings/wallet',
      required: true,
      completed: Boolean(user.stellar_public_key),
    },
    {
      key: 'fulfillment',
      title: 'Configure fulfillment preferences',
      description: 'Set your delivery regions and fulfillment details.',
      link: '/settings/fulfillment',
      required: false,
      completed: Boolean(user.webhook_url),
    },
  ];

  const requiredSteps = steps.filter((s) => s.required);
  const completedRequired = requiredSteps.filter((s) => s.completed).length;

  res.json({
    success: true,
    data: {
      steps,
      progress: {
        completed: steps.filter((s) => s.completed).length,
        total: steps.length,
        requiredCompleted: completedRequired,
        requiredTotal: requiredSteps.length,
        complete: completedRequired === requiredSteps.length,
      },
    },
  });
});

// POST /api/farmers/verify - Submit verification documents
router.post('/verify', auth, async (req, res) => {
  if (req.user.role !== 'farmer') {
    return err(res, 403, 'Only farmers can submit verification', 'forbidden');
  }

  const { document_urls } = req.body;
  if (!document_urls || !Array.isArray(document_urls) || document_urls.length === 0) {
    return err(res, 400, 'document_urls array is required', 'validation_error');
  }

  // Store as JSON string
  const docsJson = JSON.stringify(document_urls);

  await db.query(
    'UPDATE users SET verification_status = $1, verification_docs = $2 WHERE id = $3',
    ['pending', docsJson, req.user.id]
  );

  res.json({ success: true, message: 'Verification submitted for review' });
});

// Verification requirements a farmer must satisfy before the profile is ready for review.
const VERIFICATION_REQUIREMENTS = [
  { key: 'profile', label: 'Complete farmer profile', fields: ['name', 'bio', 'location', 'farm_address'] },
  { key: 'documents', label: 'Submit verification documents', fields: [] },
];

const REQUIREMENT_STATUSES = ['pending', 'approved', 'declined', 'expired'];

function normalizeRequirementStatus(status) {
  if (status === 'verified' || status === 'approved') return 'approved';
  if (status === 'declined' || status === 'rejected') return 'declined';
  if (status === 'expired') return 'expired';
  return 'pending';
}

function parseVerificationDocs(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// GET /api/farmers/me/verification — farmer-facing verification progress view
router.get('/me/verification', auth, async (req, res) => {
  if (req.user.role !== 'farmer') {
    return err(res, 403, 'Only farmers can view verification progress', 'forbidden');
  }

  const { rows } = await db.query(
    `SELECT name, bio, location, farm_address, verification_status, verification_docs,
            verification_reason, verification_reviewer_notes
     FROM users WHERE id = $1`,
    [req.user.id]
  );
  if (!rows[0]) return err(res, 404, 'Farmer not found', 'not_found');

  const farmer = rows[0];
  const docs = parseVerificationDocs(farmer.verification_docs);
  const overallStatus = normalizeRequirementStatus(farmer.verification_status);

  const requirements = VERIFICATION_REQUIREMENTS.map((req) => {
    const missingFields = req.fields.filter((f) => !farmer[f]);
    const satisfied = req.key === 'documents' ? docs.length > 0 : missingFields.length === 0;

    let status;
    if (!satisfied) status = 'pending';
    else status = overallStatus;

    const item = {
      key: req.key,
      label: req.label,
      status,
      satisfied,
      missing_fields: missingFields,
    };

    if (status === 'declined') {
      // Farmer-visible reason only; reviewer notes stay restricted.
      item.reason = farmer.verification_reason || 'Your submission was declined. Please review and resubmit.';
      item.next_action = 'resubmit';
      item.resubmit_endpoint = 'POST /api/farmers/verify';
    } else if (status === 'expired') {
      item.reason = 'Your verification has expired. Please resubmit your documents.';
      item.next_action = 'resubmit';
      item.resubmit_endpoint = 'POST /api/farmers/verify';
    } else if (status === 'approved') {
      item.next_action = 'none';
    } else {
      item.next_action = satisfied ? 'await_review' : 'complete_requirement';
    }

    return item;
  });

  const readyForReview = requirements.every((r) => r.satisfied) && overallStatus === 'pending';

  res.json({
    success: true,
    data: {
      overall_status: overallStatus,
      ready_for_review: readyForReview,
      requirements,
    },
  });
});

// POST /api/farmers/webhook-secret/rotate — generate a new webhook secret
router.post('/webhook-secret/rotate', auth, async (req, res) => {
  if (req.user.role !== 'farmer')
    return err(res, 403, 'Only farmers can rotate webhook secrets', 'forbidden');

  const secret = crypto.randomBytes(32).toString('hex');
  await db.query('UPDATE users SET webhook_secret = $1 WHERE id = $2', [secret, req.user.id]);
  // This endpoint reveals the newly rotated secret once so the farmer can store it.
  res.locals.exposeSensitiveFields = ['webhook_secret'];
  res.json({ success: true, webhook_secret: secret });
});

// POST /api/farmers/:farmerId/webhook — receive an incoming webhook (HMAC-verified)
router.post(
  '/:farmerId/webhook',
  webhookMiddleware(async (req) => {
    const { rows } = await db.query(
      'SELECT webhook_secret FROM users WHERE id = $1 AND role = $2',
      [req.params.farmerId, 'farmer']
    );
    return rows[0]?.webhook_secret || null;
  }),
  (req, res) => {
    res.json({ success: true, received: true });
  }
);

module.exports = router;

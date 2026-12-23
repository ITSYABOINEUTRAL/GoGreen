const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');
const { err } = require('../middleware/error');
const { writeAuditLog } = require('../utils/auditLog');
const { REVIEW_STATUSES } = require('../utils/carbonInputs');

router.use(auth, requireAdmin);

/** Admins: inspect submissions and their evidence before review. */
router.get('/', async (req, res) => {
  const status = req.query.status;
  if (status !== undefined && !REVIEW_STATUSES.includes(status)) {
    return err(res, 400, `status must be one of: ${REVIEW_STATUSES.join(', ')}`, 'validation_error');
  }
  const params = [];
  let where = '';
  if (status) {
    params.push(status);
    where = 'WHERE ci.review_status = $1';
  }
  const { rows } = await db.query(
    `SELECT ci.*, u.name AS farmer_name, u.email AS farmer_email, p.name AS product_name
       FROM carbon_production_inputs ci
       JOIN users u ON u.id = ci.farmer_id
       LEFT JOIN products p ON p.id = ci.product_id
       ${where}
      ORDER BY ci.updated_at DESC`,
    params,
  );
  res.json({ success: true, data: rows });
});

/**
 * Admins: verify or reject a submission. Reviewer notes stay private; the
 * buyer-visible answer is only the review status and the factors used.
 */
router.patch('/:id/review', async (req, res) => {
  const decision = req.body && req.body.decision;
  if (!['verify', 'reject'].includes(decision)) {
    return err(res, 400, 'decision must be verify or reject', 'validation_error');
  }
  const note = req.body.note;
  if (note !== undefined && note !== null && typeof note !== 'string') {
    return err(res, 400, 'note must be a string', 'validation_error');
  }
  if (typeof note === 'string' && note.length > 2000) {
    return err(res, 400, 'note must be at most 2000 characters', 'validation_error');
  }

  const { rows: existing } = await db.query(
    'SELECT * FROM carbon_production_inputs WHERE id = $1',
    [req.params.id],
  );
  const record = existing[0];
  if (!record) return err(res, 404, 'Carbon input submission not found', 'not_found');

  const reviewStatus = decision === 'verify' ? 'verified' : 'rejected';
  const { rows } = await db.query(
    `UPDATE carbon_production_inputs
        SET review_status = $1, review_note = $2, reviewed_by = $3,
            reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *`,
    [reviewStatus, note || null, req.user.id, record.id],
  );

  await writeAuditLog({
    adminId: req.user.id,
    action: 'review_carbon_inputs',
    targetType: 'carbon_production_inputs',
    targetId: record.id,
    before: { review_status: record.review_status },
    after: { review_status: reviewStatus },
  });

  res.json({ success: true, data: rows[0] });
});

module.exports = router;

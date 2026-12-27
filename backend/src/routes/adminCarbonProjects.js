const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');
const { err } = require('../middleware/error');
const { writeAuditLog } = require('../utils/auditLog');
const {
  PROJECT_STATUSES,
  validateReviewDecision,
  parseEvidenceRefs,
} = require('../utils/carbonProjects');

router.use(auth, requireAdmin);

function adminView(row) {
  return {
    ...row,
    evidenceRefs: parseEvidenceRefs(row.evidence_refs),
  };
}

/** Admins: list projects, optionally filtered by status. */
router.get('/', async (req, res) => {
  const status = req.query.status;
  if (status !== undefined && !PROJECT_STATUSES.includes(status)) {
    return err(res, 400, `status must be one of: ${PROJECT_STATUSES.join(', ')}`, 'validation_error');
  }
  const params = [];
  let where = '';
  if (status) {
    params.push(status);
    where = 'WHERE cp.status = $1';
  }
  const { rows } = await db.query(
    `SELECT cp.*, u.name AS farmer_name, u.email AS farmer_email, p.name AS product_name
       FROM carbon_projects cp
       JOIN users u ON u.id = cp.farmer_id
       LEFT JOIN products p ON p.id = cp.product_id
       ${where}
      ORDER BY cp.created_at DESC`,
    params,
  );
  res.json({ success: true, data: rows.map(adminView) });
});

/** Admins: full project details, private notes, and the decision history. */
router.get('/:id', async (req, res) => {
  const { rows } = await db.query(
    `SELECT cp.*, u.name AS farmer_name, u.email AS farmer_email, p.name AS product_name
       FROM carbon_projects cp
       JOIN users u ON u.id = cp.farmer_id
       LEFT JOIN products p ON p.id = cp.product_id
      WHERE cp.id = $1`,
    [req.params.id],
  );
  const project = rows[0];
  if (!project) return err(res, 404, 'Carbon project not found', 'not_found');

  const { rows: reviews } = await db.query(
    `SELECT r.*, u.name AS reviewer_name
       FROM carbon_project_reviews r
       JOIN users u ON u.id = r.reviewer_id
      WHERE r.project_id = $1
      ORDER BY r.created_at ASC, r.id ASC`,
    [project.id],
  );

  res.json({ success: true, data: { ...adminView(project), reviews } });
});

/**
 * Admins: record a decision. The review log keeps the private note, while the
 * project row exposes only the buyer-visible rationale and status.
 */
router.post('/:id/review', async (req, res) => {
  const validated = validateReviewDecision(req.body);
  if (validated.error) return err(res, 400, validated.error, validated.code);
  const { decision, newStatus, buyerVisibleRationale, privateNotes } = validated.value;

  const { rows: existing } = await db.query('SELECT * FROM carbon_projects WHERE id = $1', [
    req.params.id,
  ]);
  const project = existing[0];
  if (!project) return err(res, 404, 'Carbon project not found', 'not_found');
  if (project.status === newStatus) {
    return err(res, 409, `Project is already ${newStatus}`, 'invalid_status_transition');
  }

  const updated = await db.withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO carbon_project_reviews
         (project_id, reviewer_id, decision, previous_status, new_status,
          buyer_visible_rationale, private_notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        project.id,
        req.user.id,
        decision,
        project.status,
        newStatus,
        buyerVisibleRationale,
        privateNotes,
      ],
    );
    const { rows } = await tx.query(
      `UPDATE carbon_projects
          SET status = $1,
              buyer_visible_rationale = $2,
              private_review_notes = $3,
              reviewed_by = $4,
              reviewed_at = CURRENT_TIMESTAMP,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $5
        RETURNING *`,
      [newStatus, buyerVisibleRationale, privateNotes, req.user.id, project.id],
    );
    return rows[0];
  });

  await writeAuditLog({
    adminId: req.user.id,
    action: 'review_carbon_project',
    targetType: 'carbon_project',
    targetId: project.id,
    before: { status: project.status },
    after: { status: newStatus, decision },
  });

  res.json({ success: true, data: adminView(updated || { ...project, status: newStatus }) });
});

module.exports = router;

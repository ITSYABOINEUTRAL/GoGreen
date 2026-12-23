const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const optionalAuth = require('../middleware/optionalAuth');
const { err } = require('../middleware/error');
const {
  validateProjectSubmission,
  parseEvidenceRefs,
  toPublicProject,
} = require('../utils/carbonProjects');

/** Farmers: list their own carbon projects. */
router.get('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const { rows } = await db.query(
    `SELECT cp.*, p.name AS product_name
       FROM carbon_projects cp
       LEFT JOIN products p ON p.id = cp.product_id
      WHERE cp.farmer_id = $1
      ORDER BY cp.created_at DESC`,
    [req.user.id],
  );
  res.json({
    success: true,
    data: rows.map((row) => ({ ...toPublicProject(row), evidenceRefs: parseEvidenceRefs(row.evidence_refs) })),
  });
});

/** Farmers: submit a project for review. */
router.post('/', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');

  const validated = validateProjectSubmission(req.body);
  if (validated.error) return err(res, 400, validated.error, validated.code);
  const project = validated.value;

  let productId = null;
  if (req.body.product_id !== undefined && req.body.product_id !== null && req.body.product_id !== '') {
    productId = Number(req.body.product_id);
    if (!Number.isInteger(productId) || productId < 1) {
      return err(res, 400, 'product_id must be a positive integer', 'validation_error');
    }
    const { rows: products } = await db.query(
      'SELECT id FROM products WHERE id = $1 AND farmer_id = $2',
      [productId, req.user.id],
    );
    if (!products[0]) return err(res, 404, 'Product not found or not yours', 'not_found');
  }

  const { rows } = await db.query(
    `INSERT INTO carbon_projects
       (farmer_id, product_id, name, description, location, methodology,
        estimated_kg_co2, evidence_refs, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'submitted')
     RETURNING *`,
    [
      req.user.id,
      productId,
      project.name,
      project.description,
      project.location,
      project.methodology,
      project.estimated_kg_co2,
      project.evidence_refs,
    ],
  );
  res.status(201).json({
    success: true,
    data: { ...toPublicProject(rows[0]), evidenceRefs: parseEvidenceRefs(rows[0].evidence_refs) },
  });
});

/**
 * Public project view. Reviewer notes and private evidence references are not
 * returned. A project that has never been reviewed stays private.
 */
router.get('/:id', optionalAuth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT cp.*, u.name AS farmer_name, p.name AS product_name
       FROM carbon_projects cp
       JOIN users u ON u.id = cp.farmer_id
       LEFT JOIN products p ON p.id = cp.product_id
      WHERE cp.id = $1`,
    [req.params.id],
  );
  const project = rows[0];
  if (!project) return err(res, 404, 'Carbon project not found', 'not_found');

  const isOwner = req.user && Number(req.user.id) === Number(project.farmer_id);
  const isAdmin = req.user && req.user.role === 'admin';
  if (project.status === 'submitted' && !isOwner && !isAdmin) {
    return err(res, 404, 'Carbon project not found', 'not_found');
  }

  const { rows: reviews } = await db.query(
    `SELECT decision, new_status, buyer_visible_rationale, created_at
       FROM carbon_project_reviews
      WHERE project_id = $1
      ORDER BY created_at ASC, id ASC`,
    [project.id],
  );

  const data = {
    ...toPublicProject(project),
    farmerName: project.farmer_name,
    productName: project.product_name,
    reviews: reviews.map((review) => ({
      decision: review.decision,
      status: review.new_status,
      rationale: review.buyer_visible_rationale || null,
      createdAt: review.created_at,
    })),
  };
  if (isOwner || isAdmin) data.evidenceRefs = parseEvidenceRefs(project.evidence_refs);

  res.json({ success: true, data });
});

module.exports = router;

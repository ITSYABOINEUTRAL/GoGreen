const router = require('express').Router();
const { v4: uuidv4 } = require('uuid');
const QRCode = require('qrcode');
const db = require('../db/schema');
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { sanitizeText } = require('../utils/sanitize');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireFarmer(req, res) {
  if (req.user.role !== 'farmer') {
    err(res, 403, 'Only farmers can manage harvest batches', 'forbidden');
    return false;
  }
  return true;
}

// GET /api/batches — list batches; farmer_id query param overrides authenticated user's id
router.get('/', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;

  let farmerId;
  if (req.query.farmer_id !== undefined) {
    farmerId = parseInt(req.query.farmer_id, 10);
    if (Number.isNaN(farmerId) || farmerId < 1) {
      return err(res, 400, 'farmer_id must be a positive integer', 'validation_error');
    }
  } else {
    farmerId = req.user.id;
  }

  const { rows } = await db.query(
    `SELECT id, uuid, farmer_id, batch_code, harvest_date, location, certifications, notes, qr_code_url, created_at, quantity,
            COALESCE((SELECT SUM(a.quantity) FROM batch_allocations a WHERE a.batch_id = harvest_batches.id), 0) AS allocated_quantity
     FROM harvest_batches
     WHERE farmer_id = $1
     ORDER BY harvest_date DESC, created_at DESC`,
    [farmerId],
  );
  res.json({ success: true, data: rows });
});

// POST /api/batches — create a batch, generating a UUID v4 and QR code PNG
router.post('/', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;

  const batchCode = typeof req.body.batch_code === 'string' ? req.body.batch_code.trim() : '';
  const harvestDate = typeof req.body.harvest_date === 'string' ? req.body.harvest_date.trim() : '';
  const notes = req.body.notes != null ? sanitizeText(String(req.body.notes)) : null;
  const location = req.body.location != null ? sanitizeText(String(req.body.location)) : null;
  const certifications = req.body.certifications != null ? sanitizeText(String(req.body.certifications)) : null;

  let batchQuantity = null;
  if (req.body.quantity !== undefined && req.body.quantity !== null && req.body.quantity !== '') {
    batchQuantity = Number(req.body.quantity);
    if (!Number.isInteger(batchQuantity) || batchQuantity < 0) {
      return err(res, 400, 'quantity must be a non-negative whole number', 'validation_error');
    }
  }

  if (!batchCode) return err(res, 400, 'batch_code is required', 'validation_error');
  if (!harvestDate || !/^\d{4}-\d{2}-\d{2}$/.test(harvestDate)) {
    return err(res, 400, 'harvest_date is required as YYYY-MM-DD', 'validation_error');
  }

  const batchUuid = uuidv4();
  const backendUrl = process.env.BACKEND_URL || 'http://localhost:4000';
  const verifyUrl = `${backendUrl}/api/batches/${batchUuid}/verify`;
  const qrCodeUrl = await QRCode.toDataURL(verifyUrl);

  try {
    const { rows } = await db.query(
      `INSERT INTO harvest_batches (uuid, farmer_id, batch_code, harvest_date, location, certifications, notes, qr_code_url, quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, uuid, farmer_id, batch_code, harvest_date, location, certifications, notes, qr_code_url, created_at, quantity`,
      [batchUuid, req.user.id, batchCode, harvestDate, location, certifications, notes, qrCodeUrl, batchQuantity],
    );
    res.status(201).json({ success: true, data: rows[0] });
  } catch (e) {
    if (e.code === '23505' || (e.message && e.message.includes('UNIQUE'))) {
      return err(res, 409, 'You already have a batch with this code', 'duplicate_batch_code');
    }
    throw e;
  }
});

// PATCH /api/batches/:id/status — mark a batch active, recalled or withdrawn
router.patch('/:id/status', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const status = req.body.status;
  if (!['active', 'recalled', 'withdrawn'].includes(status)) {
    return err(res, 400, "status must be 'active', 'recalled' or 'withdrawn'", 'validation_error');
  }
  const { rowCount } = await db.query(
    'UPDATE harvest_batches SET status = $1 WHERE id = $2 AND farmer_id = $3',
    [status, req.params.id, req.user.id],
  );
  if (!rowCount) return err(res, 404, 'Batch not found or not yours', 'not_found');
  res.json({ success: true, data: { id: Number(req.params.id), status } });
});

// PATCH /api/batches/:id/quantity — set how many units the batch yielded
router.patch('/:id/quantity', auth, async (req, res) => {
  if (!requireFarmer(req, res)) return;
  const id = parseInt(req.params.id, 10);
  const quantity = Number(req.body.quantity);
  if (!Number.isInteger(id) || id < 1) return err(res, 400, 'Invalid batch id', 'validation_error');
  if (!Number.isInteger(quantity) || quantity < 0) return err(res, 400, 'quantity must be a non-negative whole number', 'validation_error');

  const { rows } = await db.query(
    `SELECT COALESCE((SELECT SUM(a.quantity) FROM batch_allocations a WHERE a.batch_id = hb.id), 0) AS allocated
     FROM harvest_batches hb WHERE hb.id = $1 AND hb.farmer_id = $2`,
    [id, req.user.id],
  );
  if (!rows[0]) return err(res, 404, 'Batch not found or not yours', 'not_found');
  if (quantity < Number(rows[0].allocated)) {
    return err(res, 409, `${rows[0].allocated} unit(s) are already allocated to listings`, 'below_allocated');
  }
  await db.query('UPDATE harvest_batches SET quantity = $1 WHERE id = $2', [quantity, id]);
  res.json({ success: true, data: { id, quantity } });
});

// GET /api/batches/:batchId/verify — public, no auth required
router.get('/:batchId/verify', async (req, res) => {
  const { batchId } = req.params;

  if (!UUID_RE.test(batchId)) {
    return err(res, 400, 'Invalid batch ID format', 'validation_error');
  }

  const { rows } = await db.query(
    `SELECT hb.batch_code, hb.harvest_date, hb.certifications,
            u.name AS farmer_name
     FROM harvest_batches hb
     JOIN users u ON hb.farmer_id = u.id
     WHERE hb.uuid = $1`,
    [batchId],
  );

  if (!rows[0]) return err(res, 404, 'Batch not found', 'not_found');

  const batch = rows[0];
  res.json({
    success: true,
    data: {
      batch_code: batch.batch_code,
      harvest_date: batch.harvest_date,
      farmer_name: batch.farmer_name,
      certified: Boolean(batch.certifications && batch.certifications.trim()),
    },
  });
});

module.exports = router;

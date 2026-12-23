/**
 * Public carbon offset certificate routes (#422).
 *
 * These routes need no login. They never return buyer data: the stored
 * certificate holds only the public fields.
 */

const express = require('express');
const logger = require('../logger');
const {
  findCertificate,
  publicCertificate,
  verifyCertificate,
  certificateText,
} = require('../services/carbonCertificate');

const router = express.Router();

function notFound(res) {
  return res.status(404).json({
    success: false,
    error: 'Certificate not found',
    code: 'certificate_not_found',
  });
}

// GET /api/certificates/:reference — public certificate content
router.get('/:reference', async (req, res) => {
  try {
    const row = await findCertificate(req.params.reference);
    if (!row) return notFound(res);
    res.json({ success: true, data: publicCertificate(row) });
  } catch (e) {
    logger.error('[certificates] Failed to read certificate', { error: e.message });
    res.status(500).json({ success: false, error: 'Unable to read certificate', code: 'certificate_read_failed' });
  }
});

// GET /api/certificates/:reference/file — download the certificate as text
router.get('/:reference/file', async (req, res) => {
  try {
    const row = await findCertificate(req.params.reference);
    if (!row) return notFound(res);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="gogreen-certificate-${row.reference}.txt"`
    );
    res.send(certificateText(row));
  } catch (e) {
    logger.error('[certificates] Failed to download certificate', { error: e.message });
    res.status(500).json({ success: false, error: 'Unable to read certificate', code: 'certificate_read_failed' });
  }
});

// GET /api/certificates/:reference/verify — check the record against the contract
router.get('/:reference/verify', async (req, res) => {
  try {
    const result = await verifyCertificate(req.params.reference);
    if (!result.checks.found) return notFound(res);
    res.json({
      success: true,
      data: {
        valid: result.valid,
        checks: result.checks,
        certificate: result.certificate,
      },
    });
  } catch (e) {
    logger.error('[certificates] Failed to verify certificate', { error: e.message });
    res.status(502).json({ success: false, error: 'Unable to verify certificate', code: 'certificate_verify_failed' });
  }
});

module.exports = router;

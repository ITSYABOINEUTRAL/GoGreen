/**
 * Carbon methodology routes
 *
 * GET /api/carbon/methodology — published methodology version, factors and inputs
 * GET /api/carbon/methodology/:version — metadata for a specific published version
 */

const router = require('express').Router();
const {
  getMethodology,
} = require('../utils/carbon');
const { err } = require('../middleware/error');

router.get('/methodology', (_req, res) => {
  const methodology = getMethodology();
  res.json({
    success: true,
    data: {
      ...methodology,
      documentation: 'docs/carbon-methodology.md',
    },
  });
});

router.get('/methodology/:version', (req, res) => {
  const methodology = getMethodology(req.params.version);
  if (!methodology) {
    return err(res, 404, 'Unknown carbon methodology version', 'not_found');
  }
  res.json({ success: true, data: methodology });
});

module.exports = router;

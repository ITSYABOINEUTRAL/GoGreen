/**
 * Carbon methodology routes
 *
 * GET /api/carbon/methodology — published methodology version, factors and inputs
 * GET /api/carbon/methodology/:version — metadata for a specific published version
 */

const router = require('express').Router();
const {
  CARBON_METHODOLOGY,
  METHODOLOGY_VERSION,
  getMethodology,
} = require('../utils/carbon');
const { err } = require('../middleware/error');

const PUBLISHED_VERSIONS = {
  [METHODOLOGY_VERSION]: getMethodology,
};

router.get('/methodology', (_req, res) => {
  res.json({
    success: true,
    data: {
      ...CARBON_METHODOLOGY,
      documentation: 'docs/carbon-methodology.md',
    },
  });
});

router.get('/methodology/:version', (req, res) => {
  const getter = PUBLISHED_VERSIONS[req.params.version];
  if (!getter) {
    return err(res, 404, 'Unknown carbon methodology version', 'not_found');
  }
  res.json({ success: true, data: getter() });
});

module.exports = router;

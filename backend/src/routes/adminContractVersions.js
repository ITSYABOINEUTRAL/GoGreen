'use strict';

/**
 * Admin deployed-contract versions (#412) — mounted at /admin/contract-versions.
 *
 *   GET /  — configured contract IDs, network, release version, artifact hash
 *            status and last hash check for every maintained contract.
 *
 * Read-only. The report comes from the deployment manifest, contracts_registry
 * and the verification results log. No signing material is read or returned.
 */

const router = require('express').Router();
const db = require('../db/schema');
const auth = require('../middleware/auth');
const requireAdmin = require('../middleware/requireAdmin');
const { err } = require('../middleware/error');
const { getContractVersionReport } = require('../services/contractVersionStatus');

router.get('/', auth, requireAdmin, async (req, res) => {
  const network = req.query.network ? String(req.query.network).toLowerCase() : undefined;
  if (network && !['testnet', 'mainnet'].includes(network)) {
    return err(res, 400, 'network must be testnet or mainnet', 'validation_error');
  }

  try {
    const report = await getContractVersionReport({ db, network });
    return res.json({ success: true, data: report });
  } catch (error) {
    return err(res, 500, `Could not build contract version report: ${error.message}`, 'report_failed');
  }
});

module.exports = router;

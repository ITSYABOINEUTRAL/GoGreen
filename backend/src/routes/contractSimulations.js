'use strict';

/**
 * Contract call simulation preview (#414) — mounted at /contract-simulations.
 *
 *   POST /           — simulate a Soroban call and return the preview before signing.
 *   POST /validate   — confirm a stored simulation is still fresh before signing.
 *
 * Simulations are predictions only. Responses always set
 * `confirmed_on_chain: false`.
 */

const router = require('express').Router();
const auth = require('../middleware/auth');
const { err } = require('../middleware/error');
const { createSimulation, validateSimulation } = require('../services/contractSimulation');

// POST /api/contract-simulations
router.post('/', auth, async (req, res) => {
  const { contractId, method, args, walletAccount, network } = req.body || {};

  try {
    const preview = await createSimulation({
      userId: req.user && req.user.id,
      network,
      contractId,
      method,
      args,
      walletAccount,
    });
    return res.status(201).json({ success: true, data: preview });
  } catch (error) {
    if (error.status) return err(res, error.status, error.message, error.code);
    return err(res, 500, `Could not simulate contract call: ${error.message}`, 'simulation_failed');
  }
});

// POST /api/contract-simulations/validate
router.post('/validate', auth, async (req, res) => {
  const { simulationId, contractId, method, args, walletAccount } = req.body || {};

  try {
    const result = await validateSimulation({
      simulationId,
      userId: req.user && req.user.id,
      contractId,
      method,
      args,
      walletAccount,
    });
    return res.json({
      success: true,
      data: {
        ...result,
        signing_allowed: result.valid,
        confirmed_on_chain: false,
      },
    });
  } catch (error) {
    return err(res, 500, `Could not validate contract simulation: ${error.message}`, 'validation_failed');
  }
});

module.exports = router;

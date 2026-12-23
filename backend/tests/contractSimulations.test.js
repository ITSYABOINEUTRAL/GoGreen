/**
 * Tests for contract call simulation previews (#414).
 *
 * The Soroban RPC layer is mocked; these tests cover the API contract, the
 * stored simulation lifecycle, staleness rules and the guarantee that a
 * preview never claims on-chain confirmation.
 */

const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');
const stellar = require('../src/utils/stellar');

const SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
const userToken = jwt.sign({ id: 7, role: 'buyer' }, SECRET);
const CONTRACT_ID = `C${'A'.repeat(55)}`;

const successSimulation = (overrides = {}) => ({
  success: true,
  fee: '1500',
  result: { order_id: 42, status: 'Pending' },
  error: null,
  ...overrides,
});

const futureIso = () => new Date(Date.now() + 10 * 60 * 1000).toISOString();
const pastIso = () => new Date(Date.now() - 60 * 1000).toISOString();

beforeEach(() => {
  jest.clearAllMocks();
  stellar.simulateContractCall.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('POST /api/contract-simulations', () => {
  it('requires authentication', async () => {
    const res = await request(app)
      .post('/api/contract-simulations')
      .send({ contractId: CONTRACT_ID, method: 'deposit', args: [] });
    expect(res.status).toBe(401);
  });

  it('rejects an invalid contract id', async () => {
    const res = await request(app)
      .post('/api/contract-simulations')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ contractId: 'not-a-contract', method: 'deposit', args: [] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_contract_id');
    expect(stellar.simulateContractCall).not.toHaveBeenCalled();
  });

  it('returns a preview with network, contract, method, operation, state change and required signer', async () => {
    stellar.simulateContractCall.mockResolvedValueOnce(successSimulation());
    mockQuery
      .mockResolvedValueOnce({ rows: [{ contract_id: CONTRACT_ID, network: 'testnet' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 91 }], rowCount: 1 });

    const res = await request(app)
      .post('/api/contract-simulations')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        contractId: CONTRACT_ID,
        method: 'deposit',
        args: [{ type: 'u64', value: 42 }],
        walletAccount: 'GWALLET123',
        network: 'testnet',
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    const preview = res.body.data;
    expect(preview.network).toBe('testnet');
    expect(preview.contract_id).toBe(CONTRACT_ID);
    expect(preview.method).toBe('deposit');
    expect(preview.operation.label).toBe('Deposit funds into escrow');
    expect(preview.operation.args).toEqual([{ type: 'u64', value: 42 }]);
    expect(preview.state_change).toMatchObject({ supported: true, summary: { order_id: 42, status: 'Pending' } });
    expect(preview.required_signers).toEqual(['GWALLET123']);
    expect(preview.success).toBe(true);
    expect(preview.signing_allowed).toBe(true);
    expect(preview.confirmed_on_chain).toBe(false);
    expect(preview.simulation_id).toBe(91);
    expect(preview.state_change.note).toMatch(/not confirmed on-chain/i);

    expect(stellar.simulateContractCall).toHaveBeenCalledWith(CONTRACT_ID, 'deposit', [
      { type: 'u64', value: 42 },
    ]);
    expect(mockQuery).toHaveBeenLastCalledWith(
      expect.stringContaining('INSERT INTO contract_simulations'),
      expect.arrayContaining([preview.fingerprint, CONTRACT_ID, 'testnet', 'deposit', JSON.stringify([{ type: 'u64', value: 42 }]), 'GWALLET123', 7]),
    );
  });

  it('returns a blocked preview when the simulation fails and persists it as failed', async () => {
    stellar.simulateContractCall.mockResolvedValueOnce({
      success: false,
      fee: null,
      result: null,
      error: 'Contract panic',
    });
    mockQuery
      .mockResolvedValueOnce({ rows: [{ contract_id: CONTRACT_ID, network: 'testnet' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 92 }], rowCount: 1 });

    const res = await request(app)
      .post('/api/contract-simulations')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ contractId: CONTRACT_ID, method: 'release', args: [], walletAccount: 'GWALLET123' });

    expect(res.status).toBe(201);
    const preview = res.body.data;
    expect(preview.success).toBe(false);
    expect(preview.signing_allowed).toBe(false);
    expect(preview.blocked.reason).toBe('simulation_failed');
    expect(preview.blocked.next_step).toMatch(/run the simulation again/i);
    expect(preview.confirmed_on_chain).toBe(false);
  });

  it('rejects a contract that is not registered for the active network', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/contract-simulations')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ contractId: CONTRACT_ID, method: 'deposit', args: [], network: 'testnet' });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe('contract_not_found');
    expect(stellar.simulateContractCall).not.toHaveBeenCalled();
  });

  it('maps an unconfigured simulation source to 503', async () => {
    const e = new Error('Configure SOROBAN_SIMULATION_SOURCE_PUBLIC_KEY');
    e.code = 'simulation_source_unconfigured';
    stellar.simulateContractCall.mockRejectedValueOnce(e);
    mockQuery.mockResolvedValueOnce({ rows: [{ contract_id: CONTRACT_ID, network: 'testnet' }], rowCount: 1 });

    const res = await request(app)
      .post('/api/contract-simulations')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ contractId: CONTRACT_ID, method: 'deposit', args: [] });

    expect(res.status).toBe(503);
    expect(res.body.code).toBe('simulation_source_unconfigured');
  });
});

describe('POST /api/contract-simulations/validate', () => {
  const basePreview = {
    fingerprint: 'fp',
    contract_id: CONTRACT_ID,
    network: 'testnet',
    method: 'deposit',
    args: JSON.stringify([{ type: 'u64', value: 42 }]),
    wallet_account: 'GWALLET123',
    success: 1,
    error: null,
    expires_at: futureIso(),
  };

  it('accepts a fresh simulation for the same call and wallet', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 91, ...basePreview, fingerprint: require('../src/utils/sorobanSimulation').fingerprintSimulation({ contractId: CONTRACT_ID, method: 'deposit', args: [{ type: 'u64', value: 42 }], walletAccount: 'GWALLET123' }) }],
      rowCount: 1,
    });

    const res = await request(app)
      .post('/api/contract-simulations/validate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        simulationId: 91,
        contractId: CONTRACT_ID,
        method: 'deposit',
        args: [{ type: 'u64', value: 42 }],
        walletAccount: 'GWALLET123',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.signing_allowed).toBe(true);
    expect(res.body.data.confirmed_on_chain).toBe(false);
  });

  it('blocks signing when parameters change after the simulation', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 91, ...basePreview, fingerprint: require('../src/utils/sorobanSimulation').fingerprintSimulation({ contractId: CONTRACT_ID, method: 'deposit', args: [{ type: 'u64', value: 42 }], walletAccount: 'GWALLET123' }) }],
      rowCount: 1,
    });

    const res = await request(app)
      .post('/api/contract-simulations/validate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        simulationId: 91,
        contractId: CONTRACT_ID,
        method: 'deposit',
        args: [{ type: 'u64', value: 99 }],
        walletAccount: 'GWALLET123',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.valid).toBe(false);
    expect(res.body.data.signing_allowed).toBe(false);
    expect(res.body.data.reason).toBe('simulation_stale');
    expect(res.body.data.next_step).toMatch(/simulation again/i);
  });

  it('blocks signing when the wallet account changes', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 91, ...basePreview, fingerprint: require('../src/utils/sorobanSimulation').fingerprintSimulation({ contractId: CONTRACT_ID, method: 'deposit', args: [{ type: 'u64', value: 42 }], walletAccount: 'GWALLET123' }) }],
      rowCount: 1,
    });

    const res = await request(app)
      .post('/api/contract-simulations/validate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        simulationId: 91,
        contractId: CONTRACT_ID,
        method: 'deposit',
        args: [{ type: 'u64', value: 42 }],
        walletAccount: 'GOTHERWALLET',
      });

    expect(res.body.data.valid).toBe(false);
    expect(res.body.data.reason).toBe('simulation_stale');
  });

  it('blocks signing when the stored simulation has expired', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 91, ...basePreview, expires_at: pastIso(), fingerprint: 'fp' }],
      rowCount: 1,
    });

    const res = await request(app)
      .post('/api/contract-simulations/validate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ simulationId: 91 });

    expect(res.body.data.valid).toBe(false);
    expect(res.body.data.reason).toBe('simulation_expired');
    expect(res.body.data.signing_allowed).toBe(false);
  });

  it('blocks signing when no stored simulation exists', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/contract-simulations/validate')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ simulationId: 999 });

    expect(res.body.data.valid).toBe(false);
    expect(res.body.data.reason).toBe('simulation_missing');
  });
});

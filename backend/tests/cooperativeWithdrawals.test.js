/**
 * Tests for cooperative treasury withdrawal approvals (#416).
 * Covers proposal visibility, distinct active signer approvals, proposal hash
 * binding, invalidation on detail changes, expiry, execution and tx hash record.
 */

process.env.ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET || 'test-encryption-secret-for-jest';

jest.mock('../src/utils/crypto', () => ({
  decrypt: jest.fn().mockResolvedValue('STREASURYSECRET'),
  decryptUserSecretKey: jest.fn().mockResolvedValue('SUSERSECRET'),
  encrypt: jest.fn().mockResolvedValue('ciphertext'),
}));

const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');
const stellar = require('../src/utils/stellar');
const cryptoUtils = require('../src/utils/crypto');
const { canonicalProposalHash } = require('../src/utils/cooperativeWithdrawals');

const SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
const signerToken = jwt.sign({ id: 1, role: 'farmer' }, SECRET);
const signer2Token = jwt.sign({ id: 2, role: 'farmer' }, SECRET);
const noKeyToken = jwt.sign({ id: 3, role: 'farmer' }, SECRET);

const FUTURE = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
const PAST = new Date(Date.now() - 60 * 1000).toISOString();

function membership(overrides = {}) {
  return {
    user_id: 1,
    is_admin: true,
    stellar_public_key: 'G1',
    stellar_secret_key: 'ciphertext',
    cooperative_public_key: 'GCOOP',
    multisig_threshold: 2,
    ...overrides,
  };
}

function proposalRow(overrides = {}) {
  const base = {
    id: 10,
    cooperative_id: 5,
    proposer_id: 1,
    destination: 'GDEST',
    asset: 'XLM',
    amount: 100,
    proposal_hash: 'h1',
    expires_at: FUTURE,
    status: 'pending',
    tx_hash: null,
    executed_at: null,
    executed_by: null,
    created_at: '2026-12-23T10:00:00Z',
    ...overrides,
  };
  return base;
}

beforeEach(() => {
  jest.clearAllMocks();
  cryptoUtils.decrypt.mockResolvedValue('STREASURYSECRET');
  stellar.sendPayment.mockResolvedValue('TXHASH_EXEC');
  stellar.reconcilePayment.mockResolvedValue(null);
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('POST /api/cooperatives/:id/withdrawals', () => {
  it('requires authentication', async () => {
    const res = await request(app).post('/api/cooperatives/5/withdrawals').send({});
    expect(res.status).toBe(401);
  });

  it('rejects non-members', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals')
      .set('Authorization', `Bearer ${noKeyToken}`)
      .send({ destination: 'GDEST', amount: 100 });
    expect(res.status).toBe(403);
  });

  it('creates a pending proposal with destination, asset, amount, expiration and hash', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 10, created_at: '2026-12-23T10:00:00Z' }], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals')
      .set('Authorization', `Bearer ${signerToken}`)
      .send({ destination: 'GDEST', asset: 'xlm', amount: 100, expires_at: FUTURE });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      id: 10,
      destination: 'GDEST',
      asset: 'XLM',
      amount: 100,
      expires_at: FUTURE,
      status: 'pending',
      approvals_count: 0,
      required_approvals: 2,
      can_execute: false,
    });
    expect(res.body.data.proposal_hash).toBe(
      canonicalProposalHash({ destination: 'GDEST', asset: 'XLM', amount: 100, expires_at: FUTURE }),
    );
    const insertCall = mockQuery.mock.calls.find(([sql]) => sql.includes('INSERT INTO cooperative_withdrawal_proposals'));
    expect(insertCall).toBeTruthy();
  });

  it('rejects invalid amounts and past expiration', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [membership()], rowCount: 1 });
    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals')
      .set('Authorization', `Bearer ${signerToken}`)
      .send({ destination: 'GDEST', amount: -5, expires_at: PAST });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('validation_error');
    expect(res.body.details.errors.length).toBeGreaterThan(1);
  });
});

describe('GET /api/cooperatives/:id/withdrawals', () => {
  it('shows proposal details, distinct active signer approvals, expiration and execution readiness', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [
          proposalRow({ id: 10, proposal_hash: 'h1' }),
          proposalRow({ id: 11, proposal_hash: 'h2', expires_at: PAST }),
          proposalRow({ id: 12, proposal_hash: 'h3' }),
        ],
        rowCount: 3,
      })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 })
      .mockResolvedValueOnce({
        rows: [
          // proposal 10: duplicate approval from 1, approval from non-signer 3 -> counts as 1
          { proposal_id: 10, user_id: 1, proposal_hash: 'h1' },
          { proposal_id: 10, user_id: 1, proposal_hash: 'h1' },
          { proposal_id: 10, user_id: 3, proposal_hash: 'h1' },
          // proposal 12: two distinct active signers -> meets threshold
          { proposal_id: 12, user_id: 1, proposal_hash: 'h3' },
          { proposal_id: 12, user_id: 2, proposal_hash: 'h3' },
        ],
        rowCount: 5,
      });

    const res = await request(app)
      .get('/api/cooperatives/5/withdrawals')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.data.map((p) => [p.id, p]));
    expect(byId[10].approvals_count).toBe(1);
    expect(byId[10].can_execute).toBe(false);
    expect(byId[10].destination).toBe('GDEST');
    expect(byId[10].asset).toBe('XLM');
    expect(byId[10].amount).toBe(100);
    expect(byId[10].expires_at).toBe(FUTURE);
    expect(byId[11].status).toBe('expired');
    expect(byId[11].can_execute).toBe(false);
    expect(byId[12].approvals_count).toBe(2);
    expect(byId[12].can_execute).toBe(true);
  });
});

describe('PATCH /api/cooperatives/:id/withdrawals/:proposalId', () => {
  it('recomputes the proposal hash and invalidates earlier approvals when details change', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ proposal_hash: 'old-hash' })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = await request(app)
      .patch('/api/cooperatives/5/withdrawals/10')
      .set('Authorization', `Bearer ${signerToken}`)
      .send({ destination: 'GNEWDEST', amount: 250 });

    expect(res.status).toBe(200);
    expect(res.body.data.destination).toBe('GNEWDEST');
    expect(res.body.data.amount).toBe(250);
    expect(res.body.data.invalidated_approvals).toBe(true);
    expect(res.body.data.approvals_count).toBe(0);
    expect(res.body.data.can_execute).toBe(false);
    expect(res.body.data.proposal_hash).not.toBe('old-hash');
    expect(res.body.data.proposal_hash).toBe(
      canonicalProposalHash({ destination: 'GNEWDEST', asset: 'XLM', amount: 250, expires_at: FUTURE }),
    );

    const deleteCall = mockQuery.mock.calls.find(([sql]) => sql.includes('DELETE FROM cooperative_withdrawal_approvals'));
    expect(deleteCall).toBeTruthy();
  });

  it('rejects expired proposals', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ expires_at: PAST })], rowCount: 1 });

    const res = await request(app)
      .patch('/api/cooperatives/5/withdrawals/10')
      .set('Authorization', `Bearer ${signerToken}`)
      .send({ amount: 200 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('expired');
  });
});

describe('POST /api/cooperatives/:id/withdrawals/:proposalId/approve', () => {
  it('forbids members who are not active cooperative signers', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [membership({ user_id: 3, stellar_public_key: null })], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/approve')
      .set('Authorization', `Bearer ${noKeyToken}`);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('not_active_signer');
  });

  it('rejects duplicate approval from the same signer', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/approve')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('already_approved');
  });

  it('binds the approval to the current proposal hash and reports threshold progress', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ proposal_hash: 'h1' })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/approve')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      proposal_id: 10,
      approvals_count: 2,
      required_approvals: 2,
      threshold_met: true,
      can_execute: true,
      proposal_hash: 'h1',
    });
    const insertCall = mockQuery.mock.calls.find(([sql]) => sql.includes('INSERT INTO cooperative_withdrawal_approvals'));
    expect(insertCall[1]).toEqual([10, 1, 'h1']);
  });

  it('rejects expired proposals', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ expires_at: PAST })], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/approve')
      .set('Authorization', `Bearer ${signer2Token}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('expired');
  });
});

describe('POST /api/cooperatives/:id/withdrawals/:proposalId/execute', () => {
  it('rejects execution until the required distinct signer approvals are met', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ proposal_hash: 'h1' })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/execute')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('threshold_not_met');
    expect(res.body.details).toEqual({ approvals_count: 1, required_approvals: 2 });
    expect(stellar.sendPayment).not.toHaveBeenCalled();
  });

  it('executes after approvals and records the final transaction hash', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ proposal_hash: 'h1', amount: 100 })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [{ id: 10 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 10 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 10 }], rowCount: 1 });

    stellar.sendPayment.mockImplementationOnce(async ({ onTransactionPrepared }) => {
      await onTransactionPrepared('TXHASH_EXEC');
      return 'TXHASH_EXEC';
    });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/execute')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      id: 10,
      status: 'executed',
      tx_hash: 'TXHASH_EXEC',
      can_execute: false,
      approvals_count: 2,
    });
    expect(stellar.sendPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        senderSecret: 'STREASURYSECRET',
        receiverPublicKey: 'GDEST',
        amount: 100,
      }),
    );
    const updateCall = mockQuery.mock.calls.find(([sql]) =>
      sql.includes("SET status = 'executed'"),
    );
    expect(updateCall).toBeTruthy();
    expect(updateCall[1]).toEqual(['TXHASH_EXEC', 1, 10, 5]);
  });

  it('does not submit when another request already claimed execution', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/execute')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('invalid_state');
    expect(stellar.sendPayment).not.toHaveBeenCalled();
  });

  it('keeps an uncertain payment locked and reconciles it on a later request', async () => {
    const uncertainError = Object.assign(new Error('Horizon timed out'), {
      code: 'payment_uncertain',
      txHash: 'TXHASH_UNCERTAIN',
    });
    stellar.sendPayment.mockRejectedValueOnce(uncertainError);
    stellar.reconcilePayment.mockResolvedValueOnce('TXHASH_UNCERTAIN');
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [{ id: 10 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ status: 'executing', tx_hash: 'TXHASH_UNCERTAIN' })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 10 }], rowCount: 1 });

    const first = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/execute')
      .set('Authorization', `Bearer ${signerToken}`);
    expect(first.status).toBe(503);
    expect(first.body.code).toBe('payment_uncertain');

    const second = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/execute')
      .set('Authorization', `Bearer ${signerToken}`);
    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ status: 'executed', tx_hash: 'TXHASH_UNCERTAIN' });
    expect(stellar.sendPayment).toHaveBeenCalledTimes(1);
    expect(stellar.reconcilePayment).toHaveBeenCalledWith('TXHASH_UNCERTAIN');
  });

  it('rejects execution after expiration', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ expires_at: PAST })], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/execute')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('expired');
  });

  it('refuses to execute non-XLM assets', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [membership()], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ asset: 'USDC' })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 });

    const res = await request(app)
      .post('/api/cooperatives/5/withdrawals/10/execute')
      .set('Authorization', `Bearer ${signerToken}`);

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('unsupported_asset');
    expect(stellar.sendPayment).not.toHaveBeenCalled();
  });
});

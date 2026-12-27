/**
 * Tests for cooperative treasury governance (#415).
 * Covers policy preview, authorization, threshold validation and history.
 */

process.env.ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET || 'test-encryption-secret-for-jest';

const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');

const SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
const adminToken = jwt.sign({ id: 1, role: 'farmer' }, SECRET);
const memberToken = jwt.sign({ id: 2, role: 'farmer' }, SECRET);
const outsiderToken = jwt.sign({ id: 9, role: 'farmer' }, SECRET);

const GOV_POLICY = (overrides = {}) => ({
  cooperative_id: 5,
  signers: JSON.stringify(['1', '2']),
  threshold: 2,
  effective_ledger: 500,
  updated_by: 1,
  updated_at: '2026-12-23T10:00:00Z',
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  process.env.STELLAR_LEDGER_SEQUENCE = '500';
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('GET /api/cooperatives/:id/governance', () => {
  it('returns the current policy with signer count, required approvals and effective ledger', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [GOV_POLICY()], rowCount: 1 });

    const res = await request(app)
      .get('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.configured).toBe(true);
    expect(res.body.data.policy.signers).toEqual(['1', '2']);
    expect(res.body.data.policy.threshold).toBe(2);
    expect(res.body.data.preview).toMatchObject({
      signer_count: 2,
      required_approvals: 2,
      effective_ledger: 500,
      valid: true,
    });
  });

  it('reports an unconfigured cooperative without failing', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .get('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.configured).toBe(false);
    expect(res.body.data.policy).toBeNull();
  });

  it('forbids non-members', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .get('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${outsiderToken}`);

    expect(res.status).toBe(403);
  });
});

describe('POST /api/cooperatives/:id/governance/preview', () => {
  it('previews signer count, required approvals and effective ledger', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [
          { user_id: 1, stellar_public_key: 'G1' },
          { user_id: 2, stellar_public_key: 'G2' },
        ],
        rowCount: 2,
      });

    const res = await request(app)
      .post('/api/cooperatives/5/governance/preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ signers: ['1', '2'], threshold: 2 });

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      signer_count: 2,
      required_approvals: 2,
      effective_ledger: 501,
      valid: true,
    });
  });

  it('rejects a threshold higher than the signer count in the preview', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/governance/preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ signers: ['1'], threshold: 2 });

    expect(res.status).toBe(200);
    expect(res.body.data.valid).toBe(false);
    expect(res.body.data.reason).toBe('threshold_exceeds_signers');
    expect(res.body.data.errors[0]).toMatch(/cannot exceed the active signer count/i);
  });

  it('flags signers who are not active cooperative members', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1, stellar_public_key: 'G1' }], rowCount: 1 });

    const res = await request(app)
      .post('/api/cooperatives/5/governance/preview')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ signers: ['1', '999'], threshold: 1 });

    expect(res.body.data.valid).toBe(false);
    expect(res.body.data.unknown_signers).toEqual(['999']);
  });
});

describe('PUT /api/cooperatives/:id/governance', () => {
  it('rejects non-admin members', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ user_id: 2, is_admin: false, stellar_public_key: 'G2' }], rowCount: 1 });

    const res = await request(app)
      .put('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ signers: ['1', '2'], threshold: 1 });

    expect(res.status).toBe(403);
  });

  it('rejects a caller the current policy does not authorize', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [GOV_POLICY({ signers: JSON.stringify(['2']), threshold: 1 })], rowCount: 1 });

    const res = await request(app)
      .put('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ signers: ['1'], threshold: 1 });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('policy_unauthorized');
  });

  it('rejects a policy that cannot meet its own threshold', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .put('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ signers: ['1'], threshold: 2 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('threshold_exceeds_signers');
    expect(res.body.details.preview.valid).toBe(false);
  });

  it('rejects signers that are not active cooperative members', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1, stellar_public_key: 'G1' }], rowCount: 1 });

    const res = await request(app)
      .put('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ signers: ['1', '999'], threshold: 1 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('unknown_signer');
  });

  it('updates policy and records an auditable history entry', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [GOV_POLICY({ signers: JSON.stringify(['1']), threshold: 1, effective_ledger: 480 })], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [
          { user_id: 1, stellar_public_key: 'G1' },
          { user_id: 2, stellar_public_key: 'G2' },
        ],
        rowCount: 2,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = await request(app)
      .put('/api/cooperatives/5/governance')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ signers: ['1', '2'], threshold: 2 });

    expect(res.status).toBe(200);
    expect(res.body.data.policy).toMatchObject({
      signers: ['1', '2'],
      threshold: 2,
      effective_ledger: 501,
    });
    expect(res.body.data.preview).toMatchObject({
      signer_count: 2,
      required_approvals: 2,
      effective_ledger: 501,
      valid: true,
    });

    const queries = mockQuery.mock.calls.map(([sql]) => sql);
    expect(queries.some((sql) => sql.includes('INSERT INTO cooperative_governance_policies'))).toBe(true);
    const historyCall = mockQuery.mock.calls.find(([sql]) => sql.includes('INSERT INTO cooperative_governance_history'));
    expect(historyCall).toBeTruthy();
    expect(historyCall[1]).toEqual([5, 1, JSON.stringify(['1']), 1, JSON.stringify(['1', '2']), 2, 501]);
  });
});

describe('GET /api/cooperatives/:id/governance/history', () => {
  it('returns policy changes in order with parsed signer sets', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ user_id: 1, is_admin: true, stellar_public_key: 'G1' }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 1,
            cooperative_id: 5,
            changed_by: 1,
            old_signers: JSON.stringify(['1']),
            old_threshold: 1,
            new_signers: JSON.stringify(['1', '2']),
            new_threshold: 2,
            effective_ledger: 501,
            created_at: '2026-12-23T11:00:00Z',
          },
        ],
        rowCount: 1,
      });

    const res = await request(app)
      .get('/api/cooperatives/5/governance/history')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].new_signers).toEqual(['1', '2']);
    expect(res.body.data[0].new_threshold).toBe(2);
    expect(res.body.data[0].effective_ledger).toBe(501);
  });
});

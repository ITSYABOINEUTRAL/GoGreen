/**
 * Tests for issue #417 — cooperative proposals and voting history.
 */

process.env.ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET || 'test-encryption-secret-for-jest';

const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');
const {
  computeQuorumProgress,
  deriveProposalState,
  approvalsRequired,
} = require('../src/utils/cooperativeProposals');

const SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
const memberToken = jwt.sign({ id: 1, role: 'farmer' }, SECRET);
const member2Token = jwt.sign({ id: 2, role: 'farmer' }, SECRET);
const outsiderToken = jwt.sign({ id: 9, role: 'farmer' }, SECRET);

const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
const past = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

function proposalRow(overrides = {}) {
  return {
    id: 1,
    cooperative_id: 5,
    title: 'New storage roof',
    description: 'Repair the shared warehouse',
    proposal_type: 'general',
    payload_json: '{}',
    proposed_by: 1,
    status: 'pending',
    quorum_required: 2,
    approval_threshold_bps: 5000,
    final_outcome: null,
    ledger_reference: null,
    expires_at: future,
    decided_at: null,
    executed_at: null,
    created_at: '2026-12-18T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockReset();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

// ── Pure read model ──────────────────────────────────────────────────────────
describe('cooperative proposal read model', () => {
  it('counts quorum progress from distinct authorized members only', () => {
    const progress = computeQuorumProgress({
      votes: [
        { voter_id: 1, vote: 'for' },
        { voter_id: 1, vote: 'against' }, // duplicate row is not double counted
        { voter_id: 2, vote: 'against' },
        { voter_id: 9, vote: 'for' }, // non-member is ignored
      ],
      memberIds: [1, 2, 3],
    });

    expect(progress).toEqual({
      distinctVoters: 2,
      for: 1,
      against: 1,
      authorizedMembers: 3,
      percent: 67,
    });
  });

  it('requires an approval share of the quorum threshold', () => {
    expect(approvalsRequired(2, 5000)).toBe(1);
    expect(approvalsRequired(3, 6000)).toBe(2);
    expect(approvalsRequired(4, 5000)).toBe(2);
  });

  it('keeps a proposal pending until quorum is reached', () => {
    const state = deriveProposalState({
      proposal: proposalRow(),
      votes: [{ voter_id: 1, vote: 'for' }],
      memberIds: [1, 2],
    });
    expect(state.status).toBe('pending');
    expect(state.finalized).toBe(false);
    expect(state.quorum.distinctVoters).toBe(1);
    expect(state.quorum.required).toBe(2);
  });

  it('approves once quorum is reached with enough approvals', () => {
    const state = deriveProposalState({
      proposal: proposalRow(),
      votes: [
        { voter_id: 1, vote: 'for' },
        { voter_id: 2, vote: 'for' },
      ],
      memberIds: [1, 2],
    });
    expect(state.status).toBe('approved');
    expect(state.finalized).toBe(true);
    expect(state.finalOutcome).toBe('approved');
  });

  it('rejects once quorum is reached without enough approvals', () => {
    const state = deriveProposalState({
      proposal: proposalRow(),
      votes: [
        { voter_id: 1, vote: 'for' },
        { voter_id: 2, vote: 'against' },
      ],
      memberIds: [1, 2],
    });
    expect(state.status).toBe('rejected');
  });

  it('marks pending proposals past expiry as expired', () => {
    const state = deriveProposalState({
      proposal: proposalRow({ expires_at: past }),
      votes: [],
      memberIds: [1, 2],
    });
    expect(state.status).toBe('expired');
  });

  it('preserves the executed outcome and ledger reference', () => {
    const state = deriveProposalState({
      proposal: proposalRow({ status: 'executed', ledger_reference: 'tx-ledger-42' }),
      votes: [],
      memberIds: [1, 2],
    });
    expect(state.status).toBe('executed');
    expect(state.ledgerReference).toBe('tx-ledger-42');
  });
});

// ── Route access control ────────────────────────────────────────────────────
describe('cooperative proposal routes', () => {
  it('requires authentication', async () => {
    const res = await request(app).get('/api/cooperatives/5/proposals');
    expect(res.status).toBe(401);
  });

  it('blocks non-members from listing proposals', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 }); // not a member
    const res = await request(app)
      .get('/api/cooperatives/5/proposals')
      .set('Authorization', `Bearer ${outsiderToken}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('forbidden');
  });

  it('blocks non-members from viewing proposal vote details', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 }); // not a member
    const res = await request(app)
      .get('/api/cooperatives/5/proposals/1')
      .set('Authorization', `Bearer ${outsiderToken}`);
    expect(res.status).toBe(403);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it('rejects an unknown status filter', async () => {
    const res = await request(app)
      .get('/api/cooperatives/5/proposals?status=bogus')
      .set('Authorization', `Bearer ${memberToken}`);
    expect(res.status).toBe(400);
  });

  it('lists proposals filtered by derived status with counts', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ is_admin: 0 }], rowCount: 1 }) // membership
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // expire sweep
      .mockResolvedValueOnce({
        rows: [proposalRow({ id: 1 }), proposalRow({ id: 2, title: 'Approved plan' })],
        rowCount: 2,
      })
      .mockResolvedValueOnce({
        rows: [
          { id: 1, proposal_id: 2, voter_id: 1, vote: 'for' },
          { id: 2, proposal_id: 2, voter_id: 2, vote: 'for' },
        ],
        rowCount: 2,
      })
      .mockResolvedValueOnce({
        rows: [{ user_id: 1 }, { user_id: 2 }],
        rowCount: 2,
      });

    const res = await request(app)
      .get('/api/cooperatives/5/proposals?status=approved')
      .set('Authorization', `Bearer ${memberToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toEqual(expect.objectContaining({
      id: 2,
      status: 'approved',
      finalOutcome: 'approved',
      finalized: true,
    }));
    expect(res.body.data[0].quorum).toEqual(expect.objectContaining({
      required: 2,
      distinctVoters: 2,
      reached: true,
    }));
    expect(res.body.counts.approved).toBe(1);
    expect(res.body.counts.pending).toBe(1);
  });

  it('shows current votes, finalized outcome, and ledger reference in detail', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ is_admin: 0 }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [proposalRow({
          status: 'executed',
          final_outcome: 'executed',
          ledger_reference: 'ledger-123',
        })],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [
          { id: 1, proposal_id: 1, voter_id: 1, vote: 'for', voter_name: 'Ada', created_at: '2026-12-19' },
          { id: 2, proposal_id: 1, voter_id: 2, vote: 'for', voter_name: 'Ben', created_at: '2026-12-20' },
        ],
        rowCount: 2,
      })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 });

    const res = await request(app)
      .get('/api/cooperatives/5/proposals/1')
      .set('Authorization', `Bearer ${memberToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('executed');
    expect(res.body.data.ledgerReference).toBe('ledger-123');
    expect(res.body.data.votes).toHaveLength(2);
    expect(res.body.data.votes[0].voterName).toBe('Ada');
    expect(res.body.data.myVote).toBe('for');
  });

  it('blocks non-members from voting', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const res = await request(app)
      .post('/api/cooperatives/5/proposals/1/vote')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ vote: 'for' });
    expect(res.status).toBe(403);
  });

  it('rejects duplicate votes from the same member', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ is_admin: 0 }], rowCount: 1 }) // membership
      .mockResolvedValueOnce({ rows: [proposalRow()], rowCount: 1 }) // proposal
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // ON CONFLICT DO NOTHING

    const res = await request(app)
      .post('/api/cooperatives/5/proposals/1/vote')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ vote: 'for' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('already_voted');
  });

  it('finalizes a proposal when quorum approvals are reached', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ is_admin: 0 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow()], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [{ id: 3, proposal_id: 1, voter_id: 2, vote: 'for', created_at: '2026-12-20' }],
        rowCount: 1,
      }) // insert vote
      .mockResolvedValueOnce({
        rows: [
          { id: 1, proposal_id: 1, voter_id: 1, vote: 'for', created_at: '2026-12-19' },
          { id: 3, proposal_id: 1, voter_id: 2, vote: 'for', created_at: '2026-12-20' },
        ],
        rowCount: 2,
      }) // votes
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 }) // members
      .mockResolvedValueOnce({
        rows: [proposalRow({ status: 'approved', final_outcome: 'approved', ledger_reference: 'vote-tx-1' })],
        rowCount: 1,
      }); // update

    const res = await request(app)
      .post('/api/cooperatives/5/proposals/1/vote')
      .set('Authorization', `Bearer ${member2Token}`)
      .send({ vote: 'for', ledger_reference: 'vote-tx-1' });

    expect(res.status).toBe(200);
    expect(res.body.finalized).toBe(true);
    expect(res.body.data.status).toBe('approved');
    expect(res.body.data.ledgerReference).toBe('vote-tx-1');
  });

  it('requires a ledger reference to execute an approved proposal', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ is_admin: 1 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [proposalRow({ status: 'approved' })], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 });

    const missing = await request(app)
      .post('/api/cooperatives/5/proposals/1/execute')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({});
    expect(missing.status).toBe(400);
  });

  it('records execution status and ledger reference for an approved proposal', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ is_admin: 1 }], rowCount: 1 }) // membership
      .mockResolvedValueOnce({ rows: [proposalRow({ status: 'approved' })], rowCount: 1 }) // proposal
      .mockResolvedValueOnce({
        rows: [
          { id: 1, proposal_id: 1, voter_id: 1, vote: 'for' },
          { id: 2, proposal_id: 1, voter_id: 2, vote: 'for' },
        ],
        rowCount: 2,
      }) // votes
      .mockResolvedValueOnce({ rows: [{ user_id: 1 }, { user_id: 2 }], rowCount: 2 }) // members
      .mockResolvedValueOnce({
        rows: [proposalRow({
          status: 'executed',
          final_outcome: 'executed',
          ledger_reference: 'ledger-999',
          executed_at: '2026-12-21T00:00:00Z',
        })],
        rowCount: 1,
      }); // update

    const res = await request(app)
      .post('/api/cooperatives/5/proposals/1/execute')
      .set('Authorization', `Bearer ${memberToken}`)
      .send({ ledger_reference: 'ledger-999' });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('executed');
    expect(res.body.data.ledgerReference).toBe('ledger-999');
    expect(res.body.data.finalOutcome).toBe('executed');
  });
});

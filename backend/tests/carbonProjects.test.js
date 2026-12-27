'use strict';

const jwt = require('jsonwebtoken');
const { request, app, mockQuery, mockDb } = require('./setup');

const SECRET = process.env.JWT_SECRET;
const farmerToken = jwt.sign({ id: 1, role: 'farmer' }, SECRET);
const buyerToken = jwt.sign({ id: 2, role: 'buyer' }, SECRET);
const adminToken = jwt.sign({ id: 9, role: 'admin' }, SECRET);

const validProject = {
  name: 'Agroforestry plot A',
  description: 'Twenty hectares of mixed fruit trees planted in 2024.',
  methodology: 'agroforestry_v1',
  estimated_kg_co2: 1200,
  evidence_refs: ['https://example.com/evidence/plot-a'],
};

describe('POST /api/carbon-projects', () => {
  it('rejects an invalid description', async () => {
    const res = await request(app)
      .post('/api/carbon-projects')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ ...validProject, description: 'short' });
    expect(res.status).toBe(400);
  });

  it('rejects a listing owned by another farmer', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const res = await request(app)
      .post('/api/carbon-projects')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ ...validProject, product_id: 5 });
    expect(res.status).toBe(404);
  });

  it('creates a submitted project', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 3, ...validProject, status: 'submitted', evidence_refs: '[]' }],
      rowCount: 1,
    });
    const res = await request(app)
      .post('/api/carbon-projects')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send(validProject);
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('submitted');
    expect(mockQuery.mock.calls[0][0]).toContain("'submitted'");
  });

  it('returns 403 for buyers', async () => {
    const res = await request(app)
      .post('/api/carbon-projects')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send(validProject);
    expect(res.status).toBe(403);
  });
});

describe('public project view', () => {
  it('does not expose an unreviewed project', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 3, farmer_id: 1, status: 'submitted', farmer_name: 'Ada' }],
      rowCount: 1,
    });
    const res = await request(app).get('/api/carbon-projects/3');
    expect(res.status).toBe(404);
  });

  it('returns public fields and hides reviewer notes for an approved project', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: 3,
            farmer_id: 1,
            name: 'Plot A',
            description: 'A project',
            methodology: 'agroforestry_v1',
            status: 'approved',
            buyer_visible_rationale: 'Evidence checked',
            private_review_notes: 'internal only',
            evidence_refs: JSON.stringify(['https://example.com/a']),
            farmer_name: 'Ada',
            product_name: 'Mangoes',
          },
        ],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [
          {
            decision: 'approve',
            new_status: 'approved',
            buyer_visible_rationale: 'Evidence checked',
            created_at: '2026-12-20T10:00:00Z',
          },
        ],
        rowCount: 1,
      });

    const res = await request(app).get('/api/carbon-projects/3');
    expect(res.status).toBe(200);
    expect(res.body.data.buyerVisibleRationale).toBe('Evidence checked');
    expect(res.body.data.private_review_notes).toBeUndefined();
    expect(res.body.data.evidenceRefs).toBeUndefined();
    expect(res.body.data.reviews).toHaveLength(1);
  });
});

describe('admin carbon project review', () => {
  it('rejects non-admins', async () => {
    const res = await request(app)
      .get('/api/admin/carbon-projects')
      .set('Authorization', `Bearer ${farmerToken}`);
    expect(res.status).toBe(403);
  });

  it('returns the private review detail to admins', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [{ id: 3, evidence_refs: '["https://example.com/a"]', private_review_notes: 'internal' }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .get('/api/admin/carbon-projects/3')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.evidenceRefs).toHaveLength(1);
    expect(res.body.data.private_review_notes).toBe('internal');
  });

  it('requires a rationale for suspension', async () => {
    const res = await request(app)
      .post('/api/admin/carbon-projects/3/review')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'suspend' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/rationale is required/);
  });

  it('records the decision and keeps the private note out of the project row logic', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // requireAdmin audit
      .mockResolvedValueOnce({
        rows: [{ id: 3, status: 'approved', evidence_refs: '[]' }],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // route audit

    let txQuery;
    mockDb.withTransaction.mockImplementationOnce(async (work) => {
      txQuery = jest.fn(async (sql) => {
        if (sql.includes('UPDATE carbon_projects')) {
          return { rows: [{ id: 3, status: 'suspended', evidence_refs: '[]' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      });
      return work({ query: txQuery });
    });

    const res = await request(app)
      .post('/api/admin/carbon-projects/3/review')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        decision: 'suspend',
        buyer_visible_rationale: 'Evidence could not be verified.',
        private_notes: 'Follow up with the farmer.',
      });

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('suspended');
    expect(txQuery.mock.calls[0][0]).toContain('INSERT INTO carbon_project_reviews');
    expect(txQuery.mock.calls[0][1][5]).toBe('Evidence could not be verified.');
    expect(txQuery.mock.calls[0][1][6]).toBe('Follow up with the farmer.');
  });

  it('rejects a repeated status change', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 3, status: 'approved' }], rowCount: 1 });
    const res = await request(app)
      .post('/api/admin/carbon-projects/3/review')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'approve' });
    expect(res.status).toBe(409);
  });
});

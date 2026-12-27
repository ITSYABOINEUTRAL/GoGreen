'use strict';

const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');
const { METHODOLOGY_VERSION } = require('../src/utils/carbon');

const SECRET = process.env.JWT_SECRET;
const farmerToken = jwt.sign({ id: 1, role: 'farmer' }, SECRET);
const buyerToken = jwt.sign({ id: 2, role: 'buyer' }, SECRET);
const adminToken = jwt.sign({ id: 9, role: 'admin' }, SECRET);

describe('PUT /api/carbon-inputs', () => {
  it('rejects unsupported production methods', async () => {
    const res = await request(app)
      .put('/api/carbon-inputs')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ production_method: 'magic' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_production_method');
  });

  it('rejects a listing owned by another farmer', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const res = await request(app)
      .put('/api/carbon-inputs')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ product_id: 5, production_method: 'organic' });
    expect(res.status).toBe(404);
  });

  it('creates a pending submission for the farmer', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 5 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{ id: 11, review_status: 'pending', production_method: 'organic' }],
        rowCount: 1,
      });
    const res = await request(app)
      .put('/api/carbon-inputs')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ product_id: 5, production_method: 'organic', evidence_url: 'https://example.com/a' });
    expect(res.status).toBe(200);
    expect(res.body.data.review_status).toBe('pending');
    expect(mockQuery.mock.calls[2][0]).toContain('INSERT INTO carbon_production_inputs');
  });

  it('returns 403 for buyers', async () => {
    const res = await request(app)
      .put('/api/carbon-inputs')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ production_method: 'organic' });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/carbon-inputs', () => {
  it('returns the farmer own records', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1, product_name: 'Tomatoes' }], rowCount: 1 });
    const res = await request(app)
      .get('/api/carbon-inputs')
      .set('Authorization', `Bearer ${farmerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(mockQuery.mock.calls[0][1]).toEqual([1]);
  });
});

describe('admin carbon input review', () => {
  it('rejects non-admins', async () => {
    const res = await request(app)
      .get('/api/admin/carbon-inputs')
      .set('Authorization', `Bearer ${farmerToken}`);
    expect(res.status).toBe(403);
  });

  it('verifies a submission and writes an audit entry', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // requireAdmin audit
      .mockResolvedValueOnce({ rows: [{ id: 3, review_status: 'pending' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 3, review_status: 'verified' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    const res = await request(app)
      .patch('/api/admin/carbon-inputs/3/review')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'verify', note: 'Evidence checked' });
    expect(res.status).toBe(200);
    expect(res.body.data.review_status).toBe('verified');
    expect(mockQuery.mock.calls[3][1][1]).toBe('review_carbon_inputs');
  });

  it('requires a valid decision', async () => {
    const res = await request(app)
      .patch('/api/admin/carbon-inputs/3/review')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'approve' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/products/:id/carbon', () => {
  it('marks the estimate as default when there is no verified record', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: 5,
            name: 'Tomatoes',
            category: 'vegetables',
            carbon_kg_per_unit: 0.4,
            farmer_id: 1,
            location: null,
          },
        ],
        rowCount: 1,
      })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app).get('/api/products/5/carbon');
    expect(res.status).toBe(200);
    expect(res.body.data.dataQuality).toBe('default');
    expect(res.body.data.verifiedFarmData).toBe(false);
    expect(res.body.data.fallbackMethodology).toBe(METHODOLOGY_VERSION);
  });

  it('uses verified factors and reports them per factor', async () => {
    mockQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: 5,
            name: 'Tomatoes',
            category: 'vegetables',
            carbon_kg_per_unit: 0.4,
            farmer_id: 1,
            location: null,
          },
        ],
        rowCount: 1,
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 7,
            production_method: 'organic',
            packaging: 'paper',
            transport_distance_km: 20,
            review_status: 'verified',
            declined: false,
          },
        ],
        rowCount: 1,
      });

    const res = await request(app).get('/api/products/5/carbon');
    expect(res.status).toBe(200);
    expect(res.body.data.dataQuality).toBe('verified');
    expect(res.body.data.factors.productionMethod.source).toBe('verified');
    expect(res.body.data.factors.packaging.source).toBe('verified');
  });
});

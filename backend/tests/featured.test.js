'use strict';

const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');

const SECRET = process.env.JWT_SECRET;
const adminToken = jwt.sign({ id: 9, role: 'admin' }, SECRET);
const farmerToken = jwt.sign({ id: 1, role: 'farmer' }, SECRET);
const buyerToken = jwt.sign({ id: 2, role: 'buyer' }, SECRET);

beforeEach(() => {
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

function setupFeatureUpdate(product, updated) {
  mockQuery
    .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // admin audit log
    .mockResolvedValueOnce({ rows: product ? [product] : [], rowCount: product ? 1 : 0 });
  if (updated) mockQuery.mockResolvedValueOnce({ rows: [updated], rowCount: 1 });
}

describe('PATCH /api/admin/products/:id/feature', () => {
  it('admin can feature a product', async () => {
    setupFeatureUpdate({ id: 1, is_featured: false }, { id: 1, is_featured: true });
    const res = await request(app)
      .patch('/api/admin/products/1/feature')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ featured: true });
    expect(res.status).toBe(200);
    expect(res.body.is_featured).toBe(true);
  });

  it('admin can unfeature a product', async () => {
    setupFeatureUpdate({ id: 1, is_featured: true }, { id: 1, is_featured: false });
    const res = await request(app)
      .patch('/api/admin/products/1/feature')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ featured: false });
    expect(res.status).toBe(200);
    expect(res.body.is_featured).toBe(false);
  });

  it('toggles featured when no body value is provided', async () => {
    setupFeatureUpdate({ id: 1, is_featured: false }, { id: 1, is_featured: true });
    const res = await request(app)
      .patch('/api/admin/products/1/feature')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.is_featured).toBe(true);
  });

  it.each([farmerToken, buyerToken])('returns 403 for non-admin users', async (token) => {
    const res = await request(app)
      .patch('/api/admin/products/1/feature')
      .set('Authorization', `Bearer ${token}`)
      .send({ featured: true });
    expect(res.status).toBe(403);
  });

  it('returns 401 without auth', async () => {
    const res = await request(app).patch('/api/admin/products/1/feature').send({ featured: true });
    expect(res.status).toBe(401);
  });

  it('returns 404 for an unknown product', async () => {
    setupFeatureUpdate(null, null);
    const res = await request(app)
      .patch('/api/admin/products/9999/feature')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ featured: true });
    expect(res.status).toBe(404);
  });
});

describe('GET /api/admin/products', () => {
  it('admin can list all products', async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [
        { id: 1, name: 'Apples', is_featured: true, farmer_name: 'Alice' },
        { id: 2, name: 'Beans', is_featured: false, farmer_name: 'Bob' },
      ],
      rowCount: 2,
    });
    const res = await request(app)
      .get('/api/admin/products')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].is_featured).toBe(true);
  });

  it('returns 403 for non-admins', async () => {
    const res = await request(app)
      .get('/api/admin/products')
      .set('Authorization', `Bearer ${farmerToken}`);
    expect(res.status).toBe(403);
  });
});

describe('GET /api/products — featured sort', () => {
  it('returns featured products first', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ count: '2' }], rowCount: 1 })
      .mockResolvedValueOnce({
        rows: [
          { id: 1, name: 'Apples', is_featured: true },
          { id: 2, name: 'Beans', is_featured: false },
        ],
        rowCount: 2,
      });
    const res = await request(app).get('/api/products');
    expect(res.status).toBe(200);
    expect(res.body.data[0].is_featured).toBe(true);
    expect(res.body.data[1].is_featured).toBe(false);
    expect(mockQuery.mock.calls[1][0]).toContain('ORDER BY p.is_featured DESC');
  });
});

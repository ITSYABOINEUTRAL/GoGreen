jest.mock('../src/services/WaitlistService', () => jest.fn());

const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');
const mailer = jest.requireMock('../src/utils/mailer');
const WaitlistService = jest.requireMock('../src/services/WaitlistService');

beforeEach(() => {
  jest.clearAllMocks();
  WaitlistService.mockImplementation(() => ({
    joinWaitlist: jest.fn().mockResolvedValue({
      success: true,
      position: 1,
      totalWaiting: 1,
      entry: { id: 1, product_id: 10, position: 1 },
    }),
    leaveWaitlist: jest.fn().mockResolvedValue({ success: true, message: 'Left waitlist' }),
  }));
});

const SECRET      = process.env.JWT_SECRET || 'secret';
const farmerToken = jwt.sign({ id: 1, role: 'farmer' }, SECRET);
const buyerToken  = jwt.sign({ id: 2, role: 'buyer'  }, SECRET);

// ── Favourites ───────────────────────────────────────────────────────────────

describe('POST /api/favorites', () => {
  it('adds a product to favourites', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 10 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    const res = await request(app)
      .post('/api/favorites')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ product_id: 10 });
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/favorites/i);
  });

  it('returns 401 without auth', async () => {
    const res = await request(app).post('/api/favorites').send({ product_id: 10 });
    expect(res.status).toBe(401);
  });
});

describe('DELETE /api/favorites/:productId', () => {
  it('removes a product from favourites', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    const res = await request(app)
      .delete('/api/favorites/10')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(res.status).toBe(200);
  });
});

describe('GET /api/favorites', () => {
  it('lists user favourites', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ count: '1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ id: 10, name: 'Tomatoes' }], rowCount: 1 });
    const res = await request(app)
      .get('/api/favorites')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });
});

// ── Waitlist ──────────────────────────────────────────────────────────────────

describe('POST /api/products/:id/waitlist', () => {
  it('joins a waitlist', async () => {
    const res = await request(app)
      .post('/api/products/10/waitlist')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(res.status).toBe(201);
    expect(res.body.message).toMatch(/waitlist/i);
    expect(res.body.position).toBe(1);
  });
});

describe('DELETE /api/products/:id/waitlist', () => {
  it('leaves a waitlist', async () => {
    const res = await request(app)
      .delete('/api/products/10/waitlist')
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(res.status).toBe(200);
  });
});

// ── Restock notifications ─────────────────────────────────────────────────────

describe('POST /api/products/:id/restock compatibility alias', () => {
  const outOfStockProduct = {
    id: 10, name: 'Tomatoes', quantity: 0, farmer_id: 1,
  };

  function setupRestockMocks(product = outOfStockProduct) {
    mockQuery
      .mockResolvedValueOnce({ rows: [product], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 });
    if (product.quantity === 0) mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  }

  it('returns 403 for buyers', async () => {
    const res = await request(app)
      .post('/api/products/10/restock')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ quantity: 5 });
    expect(res.status).toBe(403);
  });

  it('returns 400 for invalid quantity', async () => {
    const res = await request(app)
      .post('/api/products/10/restock')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ quantity: 0 });
    expect(res.status).toBe(400);
  });

  it('returns 404 for unknown product', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const res = await request(app)
      .post('/api/products/10/restock')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ quantity: 5 });
    expect(res.status).toBe(404);
  });

  it('uses the same restock workflow as PATCH', async () => {
    setupRestockMocks();

    const res = await request(app)
      .post('/api/products/10/restock')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ quantity: 5 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.waitlist.processed).toBe(0);
    expect(mockQuery.mock.calls.map(([sql]) => sql)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('SELECT * FROM products'),
        expect.stringContaining('UPDATE products SET quantity'),
        expect.stringContaining('SELECT u.email, u.name FROM stock_alerts'),
      ])
    );
  });

  it('returns the shared waitlist response for an out-of-stock product', async () => {
    setupRestockMocks();

    const res = await request(app)
      .post('/api/products/10/restock')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ quantity: 5 });

    expect(res.status).toBe(200);
    expect(res.body.waitlist.processed).toBe(0);
    expect(mailer.sendBackInStockEmail).not.toHaveBeenCalled();
  });

  it('does not send a stock alert email when there are no subscribers', async () => {
    setupRestockMocks();

    const res = await request(app)
      .post('/api/products/10/restock')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ quantity: 5 });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.waitlist.processed).toBe(0);

    expect(mailer.sendBackInStockEmail).not.toHaveBeenCalled();
  });

  it('does NOT notify when product was already in stock', async () => {
    const inStock = { ...outOfStockProduct, quantity: 5, restock_notified_at: null };
    setupRestockMocks(inStock);

    const res = await request(app)
      .post('/api/products/10/restock')
      .set('Authorization', `Bearer ${farmerToken}`)
      .send({ quantity: 5 });

    expect(res.status).toBe(200);
    await new Promise(r => setImmediate(r));
    expect(mailer.sendBackInStockEmail).not.toHaveBeenCalled();
  });
});

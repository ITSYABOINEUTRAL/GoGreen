'use strict';

/**
 * SSE endpoint correctness tests (#1026).
 *
 * Tests that the SSE endpoints return the correct headers,
 * enforce authentication, and handle disconnects cleanly.
 *
 * These are fast unit/integration tests (not load tests).
 * See sse-load-test.js for the concurrent-connection load test.
 */

const { request, app, mockQuery } = require('./setup');
const jwt = require('jsonwebtoken');
const http = require('http');

const JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';

async function openStream(urlPath) {
  const server = app.listen(0);
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const streamRequest = http.get({ hostname: '127.0.0.1', port, path: urlPath }, (res) => {
      const result = { status: res.statusCode, headers: res.headers };
      res.destroy();
      server.close();
      server.closeAllConnections?.();
      resolve(result);
    });
    streamRequest.on('error', (error) => {
      server.close();
      server.closeAllConnections?.();
      reject(error);
    });
  });
}

beforeEach(() => {
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

// ─── GET /api/orders/stream ───────────────────────────────────────────────

describe('GET /api/orders/stream — SSE', () => {
  it('returns 401 when no token is provided', async () => {
    const res = await request(app).get('/api/orders/stream');
    expect(res.status).toBe(401);
  });

  it('returns 401 for an invalid/expired token', async () => {
    const res = await request(app).get('/api/orders/stream?token=invalid-token');
    expect(res.status).toBe(401);
  });

  it('establishes SSE stream and returns event-stream content-type', async () => {
    const token = jwt.sign({ id: 10, scope: 'stream' }, JWT_SECRET, { expiresIn: '1h' });

    // Use a manual HTTP request to avoid supertest waiting for the stream to end
    const res = await openStream(`/api/orders/stream?token=${token}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch('text/event-stream');
  });
});

// ─── GET /api/products/:id/stock-stream ──────────────────────────────────

describe('GET /api/products/:id/stock-stream — SSE', () => {
  it('returns 404 when product does not exist', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 }); // product not found

    const res = await request(app).get('/api/products/999/stock-stream');
    expect(res.status).toBe(404);
  });

  it('establishes SSE stream for existing product', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ quantity: 50 }], rowCount: 1 });

    const res = await openStream('/api/products/1/stock-stream');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch('text/event-stream');
  });
});

// ─── GET /api/messages/events ─────────────────────────────────────────────

describe('GET /api/messages/events — SSE', () => {
  it('returns 401 without Authorization header', async () => {
    const res = await request(app).get('/api/messages/events');
    expect(res.status).toBe(401);
  });

  it('establishes SSE stream for authenticated user', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 10, active: true }], rowCount: 1 });
    const token = jwt.sign({ id: 10, scope: 'stream' }, JWT_SECRET, { expiresIn: '1h' });
    const res = await openStream(`/api/messages/events?token=${token}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch('text/event-stream');
  });
});

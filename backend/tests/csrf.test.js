const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { csrfProtect, csrfTokenHandler, EXEMPT_SUFFIXES } = require('../src/middleware/csrf');

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
process.env.NODE_ENV = 'development';

const app = express();
app.use(express.json());
app.get('/api/csrf-token', csrfTokenHandler);
app.use(csrfProtect);
app.post('/api/auth/register', (_req, res) => res.json({ success: true }));
app.post('/api/auth/login', (_req, res) => res.json({ success: true }));
app.post('/api/products', (_req, res) => res.status(201).json({ success: true }));
app.delete('/api/products/:id', (_req, res) => res.json({ success: true }));
app.post('/api/orders', (_req, res) => res.status(201).json({ success: true }));
app.post('/api/wallet/fund', (_req, res) => res.json({ success: true }));
app.get('/api/products', (_req, res) => res.json({ success: true }));
app.get('/api/wallet', (_req, res) => res.status(401).json({ error: 'unauthorized' }));

beforeEach(() => {
  process.env.NODE_ENV = 'development';
});

afterAll(() => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
});

async function fetchCsrfToken() {
  const res = await request(app).get('/api/csrf-token');
  expect(res.status).toBe(200);
  expect(res.body.csrfToken).toBeDefined();
  const cookie = (res.headers['set-cookie'] || []).find((value) => value.startsWith('csrf_token='));
  return {
    token: cookie.split(';')[0].split('=')[1],
    cookieStr: cookie.split(';')[0],
  };
}

describe('CSRF token endpoint', () => {
  it('returns a 64-character token and sets a readable, SameSite=Strict cookie', async () => {
    const res = await request(app).get('/api/csrf-token');
    expect(res.status).toBe(200);
    expect(res.body.csrfToken).toMatch(/^[a-f0-9]{64}$/);
    const cookie = (res.headers['set-cookie'] || []).find((value) => value.startsWith('csrf_token='));
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).not.toMatch(/HttpOnly/i);
  });
});

describe('CSRF exempt routes', () => {
  it.each(['/api/auth/register', '/api/auth/login'])('%s works without a CSRF token', async (route) => {
    const res = await request(app).post(route);
    expect(res.status).toBe(200);
  });

  it('matches the frontend CSRF_EXEMPT list', () => {
    const clientSource = fs.readFileSync(
      path.join(__dirname, '..', '..', 'frontend', 'src', 'api', 'client.js'),
      'utf8'
    );
    const declaration = clientSource.match(/export const CSRF_EXEMPT\s*=\s*\[([^\]]*)\]/);
    expect(declaration).not.toBeNull();
    const clientExempt = [...declaration[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(clientExempt).toEqual(EXEMPT_SUFFIXES);
  });
});

describe('CSRF protection', () => {
  it.each([
    ['POST', '/api/products'],
    ['DELETE', '/api/products/1'],
    ['POST', '/api/orders'],
    ['POST', '/api/wallet/fund'],
  ])('%s %s rejects a missing token', async (method, route) => {
    const res = await request(app)[method.toLowerCase()](route);
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/csrf/i);
  });

  it.each([
    ['POST', '/api/products'],
    ['POST', '/api/wallet/fund'],
  ])('%s %s rejects a mismatched token', async (method, route) => {
    const { cookieStr } = await fetchCsrfToken();
    const res = await request(app)[method.toLowerCase()](route)
      .set('Cookie', cookieStr)
      .set('X-CSRF-Token', 'not-the-cookie-token');
    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/invalid/i);
  });

  it('allows a matching token for state-changing routes', async () => {
    const { token, cookieStr } = await fetchCsrfToken();
    const res = await request(app)
      .post('/api/products')
      .set('Cookie', cookieStr)
      .set('X-CSRF-Token', token)
      .send({ name: 'Tomato' });
    expect(res.status).toBe(201);
  });

  it('never blocks GET routes', async () => {
    expect((await request(app).get('/api/products')).status).toBe(200);
    expect((await request(app).get('/api/wallet')).status).toBe(401);
  });
});

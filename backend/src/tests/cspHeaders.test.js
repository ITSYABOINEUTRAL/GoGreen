'use strict';

// CSP header delivery modes for the Helmet policy in backend/src/app.js.
// Validates: Requirements 4.1, 4.2, 4.8, 5.6 (design Property 5).

jest.mock('../logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const request = require('supertest');

const ORIGINAL_ENV = { ...process.env };
const UPLOADS_DIR = path.join(__dirname, '../../uploads');
const TEMP_FILENAME = 'test-csp-header-file.png';
const TEMP_FILE_PATH = path.join(UPLOADS_DIR, TEMP_FILENAME);

const PRODUCTION_SECRETS = {
  NODE_ENV: 'production',
  JWT_SECRET: 'a'.repeat(40),
  ENCRYPTION_SECRET: 'b'.repeat(40),
};

function setEnv(overrides) {
  process.env = { ...ORIGINAL_ENV, ...PRODUCTION_SECRETS, ...overrides };
  ['CSP_REPORT_URI', 'CSP_REPORT_ONLY'].forEach((key) => {
    if (overrides[key] === undefined) {
      delete process.env[key];
    }
  });
}

function loadApp(overrides = {}) {
  jest.resetModules();
  setEnv(overrides);
  // eslint-disable-next-line global-require
  return require('../app');
}

// The approved directive inventory that must stay identical across modes.
function expectApprovedDirectives(headerValue) {
  expect(headerValue).toContain("default-src 'self'");
  expect(headerValue).toContain("script-src 'self'");
  expect(headerValue).toContain("style-src 'self' 'unsafe-inline'");
  expect(headerValue).toContain("img-src 'self' data: blob:");
  expect(headerValue).toContain("connect-src 'self' https://stellar.expert https://horizon-testnet.stellar.org https://horizon.stellar.org");
  expect(headerValue).toContain("font-src 'self'");
  expect(headerValue).toContain("object-src 'none'");
  expect(headerValue).toContain("frame-ancestors 'none'");
}

describe('CSP delivery modes in backend/src/app.js', () => {
  beforeAll(() => {
    if (!fs.existsSync(UPLOADS_DIR)) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    }
    fs.writeFileSync(TEMP_FILE_PATH, 'dummy image content for csp header test');
  });

  afterAll(() => {
    try {
      if (fs.existsSync(TEMP_FILE_PATH)) {
        fs.unlinkSync(TEMP_FILE_PATH);
      }
    } catch (_err) {
      // Ignore cleanup error
    }
    process.env = { ...ORIGINAL_ENV };
    jest.resetModules();
  });

  it('emits report-only CSP with report-uri in production by default and no enforced CSP header', async () => {
    const app = loadApp();

    const res = await request(app)
      .get('/api/v1/health')
      .set('X-Forwarded-Proto', 'https');

    expect(res.headers['content-security-policy-report-only']).toBeDefined();
    expect(res.headers['content-security-policy']).toBeUndefined();

    const reportOnly = res.headers['content-security-policy-report-only'];
    expect(reportOnly).toContain('report-uri /api/csp-reports');
    expectApprovedDirectives(reportOnly);
    expect(reportOnly).toContain('upgrade-insecure-requests');
  });

  it('emits enforced CSP with the approved directives outside production and no report-only header', async () => {
    const app = loadApp({ NODE_ENV: 'test', CSP_REPORT_URI: '/api/csp-reports' });

    const res = await request(app).get('/api/v1/health');

    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['content-security-policy-report-only']).toBeUndefined();

    expectApprovedDirectives(res.headers['content-security-policy']);
    // Enforcement promotion path stays available: report-uri rides along.
    expect(res.headers['content-security-policy']).toContain('report-uri /api/csp-reports');
  });

  it('flips production back to enforced delivery when CSP_REPORT_ONLY=false', async () => {
    const app = loadApp({ CSP_REPORT_ONLY: 'false' });

    const res = await request(app)
      .get('/api/v1/health')
      .set('X-Forwarded-Proto', 'https');

    expect(res.headers['content-security-policy']).toBeDefined();
    expect(res.headers['content-security-policy-report-only']).toBeUndefined();
    expectApprovedDirectives(res.headers['content-security-policy']);
    expect(res.headers['content-security-policy']).toContain('report-uri /api/csp-reports');
  });

  it('honours a configured CSP_REPORT_URI override in the report-uri directive', async () => {
    const app = loadApp({ CSP_REPORT_URI: '/api/custom-csp-reports' });

    const res = await request(app)
      .get('/api/v1/health')
      .set('X-Forwarded-Proto', 'https');

    expect(res.headers['content-security-policy-report-only']).toContain(
      'report-uri /api/custom-csp-reports'
    );
  });

  it('keeps the restrictive per-file CSP on /uploads responses in non-production mode', async () => {
    const app = loadApp({ NODE_ENV: 'test', CSP_REPORT_URI: '/api/csp-reports' });

    const res = await request(app).get(`/uploads/${TEMP_FILENAME}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("img-src 'self'");
    expect(res.headers['content-security-policy']).toContain("media-src 'self'");
    expect(res.headers['content-security-policy-report-only']).toBeUndefined();
  });

  it('keeps the restrictive per-file CSP on /uploads responses in production report-only mode', async () => {
    const app = loadApp();

    const res = await request(app)
      .get(`/uploads/${TEMP_FILENAME}`)
      .set('X-Forwarded-Proto', 'https');

    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).not.toContain("default-src 'self'");
    // The per-file CSP stays enforced even while the global policy is report-only.
    expect(res.headers['content-security-policy-report-only']).toBeUndefined();
  });
});

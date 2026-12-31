/**
 * CSP header delivery-mode tests for backend/src/app.js.
 *
 * **Property 5: CSP header delivery modes**
 * **Validates: Requirements 4.1, 4.2, 4.8, 5.6**
 *
 * Production-mode responses carry exactly one report-only CSP header pointing
 * at the configured report-uri; non-production responses carry the enforced
 * CSP header with the same approved directive inventory; CSP_REPORT_ONLY=false
 * flips production back to enforced delivery; and /uploads static responses
 * keep their restrictive per-file CSP unchanged in every mode.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const request = require('supertest');

const APPROVED_DIRECTIVE_SNIPPETS = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://stellar.expert https://horizon-testnet.stellar.org https://horizon.stellar.org",
  "font-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
];

const UPLOADS_CSP = "default-src 'none'; img-src 'self'; media-src 'self'";

/**
 * Builds a fresh app instance with the given environment overrides applied
 * before app.js evaluates its CSP delivery-mode wiring. jest.setup.js restores
 * the baseline environment around every test, so overrides stay scoped.
 */
function buildApp(envOverrides) {
  jest.resetModules();
  Object.assign(process.env, envOverrides);
  return require('../src/app');
}

function getCsrfTokenPage(app) {
  // X-Forwarded-Proto keeps the production HTTPS-redirect middleware from
  // answering before Helmet attaches its headers.
  return request(app).get('/api/csrf-token').set('X-Forwarded-Proto', 'https');
}

describe('CSP header delivery modes in backend/src/app.js', () => {
  const uploadsDir = path.join(__dirname, '..', 'uploads');
  const tempFilename = 'csp-delivery-mode-fixture.png';
  const tempFilePath = path.join(uploadsDir, tempFilename);

  beforeAll(() => {
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    fs.writeFileSync(tempFilePath, 'dummy image content for csp delivery test');
  });

  afterAll(() => {
    try {
      if (fs.existsSync(tempFilePath)) {
        fs.unlinkSync(tempFilePath);
      }
    } catch (_err) {
      // Ignore cleanup error
    }
  });

  describe('production mode', () => {
    it('delivers the policy as Content-Security-Policy-Report-Only with report-uri and no enforced CSP header', async () => {
      const app = buildApp({ NODE_ENV: 'production' });
      const res = await getCsrfTokenPage(app).expect(200);

      const reportOnly = res.headers['content-security-policy-report-only'];
      expect(reportOnly).toBeDefined();
      expect(reportOnly).toContain('report-uri /api/csp-reports');
      for (const snippet of APPROVED_DIRECTIVE_SNIPPETS) {
        expect(reportOnly).toContain(snippet);
      }
      expect(reportOnly).toContain('upgrade-insecure-requests');

      expect(res.headers['content-security-policy']).toBeUndefined();
    });

    it('honours CSP_REPORT_URI for the report-uri directive value', async () => {
      const app = buildApp({
        NODE_ENV: 'production',
        CSP_REPORT_URI: '/api/csp-reports-custom',
      });
      const res = await getCsrfTokenPage(app).expect(200);

      expect(res.headers['content-security-policy-report-only']).toContain(
        'report-uri /api/csp-reports-custom'
      );
      expect(res.headers['content-security-policy']).toBeUndefined();
    });

    it('flips back to enforced delivery when CSP_REPORT_ONLY=false, proving the promotion path', async () => {
      const app = buildApp({
        NODE_ENV: 'production',
        CSP_REPORT_ONLY: 'false',
      });
      const res = await getCsrfTokenPage(app).expect(200);

      const enforced = res.headers['content-security-policy'];
      expect(enforced).toBeDefined();
      expect(enforced).toContain('report-uri /api/csp-reports');
      for (const snippet of APPROVED_DIRECTIVE_SNIPPETS) {
        expect(enforced).toContain(snippet);
      }
      expect(enforced).toContain('upgrade-insecure-requests');

      expect(res.headers['content-security-policy-report-only']).toBeUndefined();
    });
  });

  describe('non-production modes', () => {
    it.each(['test', 'development'])(
      'delivers the enforced CSP header with the approved directives and no report-only header (NODE_ENV=%s)',
      async (nodeEnv) => {
        const app = buildApp({ NODE_ENV: nodeEnv });
        const res = await getCsrfTokenPage(app).expect(200);

        const enforced = res.headers['content-security-policy'];
        expect(enforced).toBeDefined();
        expect(enforced).toContain('report-uri /api/csp-reports');
        for (const snippet of APPROVED_DIRECTIVE_SNIPPETS) {
          expect(enforced).toContain(snippet);
        }
        expect(enforced).not.toContain('upgrade-insecure-requests');

        expect(res.headers['content-security-policy-report-only']).toBeUndefined();
      }
    );

    it('respects an explicit CSP_REPORT_ONLY=true outside production', async () => {
      const app = buildApp({
        NODE_ENV: 'test',
        CSP_REPORT_ONLY: 'true',
      });
      const res = await getCsrfTokenPage(app).expect(200);

      expect(res.headers['content-security-policy-report-only']).toBeDefined();
      expect(res.headers['content-security-policy']).toBeUndefined();
    });
  });

  describe('/uploads static responses', () => {
    it.each([
      ['report-only production', { NODE_ENV: 'production' }],
      ['enforced production', { NODE_ENV: 'production', CSP_REPORT_ONLY: 'false' }],
      ['non-production', { NODE_ENV: 'test' }],
    ])('keeps the restrictive per-file CSP unchanged in %s mode', async (_label, envOverrides) => {
      const app = buildApp(envOverrides);
      const res = await request(app)
        .get(`/uploads/${tempFilename}`)
        .set('X-Forwarded-Proto', 'https')
        .expect(200);

      expect(res.headers['content-security-policy']).toBe(UPLOADS_CSP);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });
  });
});

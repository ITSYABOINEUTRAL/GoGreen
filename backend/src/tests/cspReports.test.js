'use strict';

// CSP violation report ingestion: sanitisation, redaction, rate limiting and
// bounded persistence.
// Validates: Requirements 4.3, 4.4, 4.5, 4.6, 4.7, 5.6 (design Property 6).

jest.mock('../logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const fs = require('fs');
const path = require('path');
const request = require('supertest');
const logger = require('../logger');
const {
  redactUrl,
  extractReport,
  extractReports,
  normalizeModernReport,
  sanitizeReport,
  SENSITIVE_PARAM_NAMES,
} = require('../utils/cspReportSanitize');

const ORIGINAL_ENV = { ...process.env };

const TEST_SECRETS = {
  NODE_ENV: 'test',
  JWT_SECRET: 'a'.repeat(40),
  ENCRYPTION_SECRET: 'b'.repeat(40),
};

function loadApp(overrides = {}) {
  jest.resetModules();
  process.env = { ...ORIGINAL_ENV, ...TEST_SECRETS, ...overrides };
  // eslint-disable-next-line global-require
  return require('../app');
}

function loggedReports() {
  return logger.warn.mock.calls.map((args) => args.join(' ')).join('\n');
}

afterEach(() => {
  jest.clearAllMocks();
});

afterAll(() => {
  process.env = { ...ORIGINAL_ENV };
  jest.resetModules();
});

describe('CSP report sanitisation helpers', () => {
  it('extracts both wrapped and bare report bodies', () => {
    const bare = { 'document-uri': 'https://a.example/' };
    const wrapped = { 'csp-report': bare };
    expect(extractReport(wrapped)).toBe(bare);
    expect(extractReport(bare)).toBe(bare);
    expect(extractReport([])).toBeNull();
    expect(extractReport('nope')).toBeNull();
    expect(extractReport(null)).toBeNull();
  });

  it('redacts every deny-listed query parameter value while preserving others', () => {
    for (const name of SENSITIVE_PARAM_NAMES) {
      const value = `secret-${name}-value`;
      const variant = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
      for (const used of new Set([name, variant])) {
        const url = `https://h.example/page?${used}=${value}&page=2`;
        const redacted = redactUrl(url);
        expect(redacted).toContain('[REDACTED]');
        expect(redacted).not.toContain(value);
        expect(redacted).toContain('page=2');
        expect(redacted).toContain(`${used}=`);
      }
    }
  });

  it('keeps non-sensitive query parameters across generated names', () => {
    const safeNames = ['page', 'q', 'offset', 'filter', 'category', 'sort', 'id', 'limit'];
    for (const name of safeNames) {
      const url = `https://h.example/list?${name}=7&token=abc`;
      const redacted = redactUrl(url);
      expect(redacted).toContain(`${name}=7`);
      expect(redacted).toContain('token=[REDACTED]');
    }
  });

  it('strips userinfo credentials from URL-bearing values', () => {
    const url = 'https://user:pass@evil.example/path?token=1&x=9#frag';
    const redacted = redactUrl(url);
    expect(redacted).not.toContain('user:pass@');
    expect(redacted).not.toContain('user:');
    expect(redacted).toContain('https://evil.example/path');
    expect(redacted).toContain('token=[REDACTED]');
    expect(redacted).toContain('x=9');
    expect(redacted).toContain('#frag');
  });

  it('drops unknown fields, truncates long strings and coerces numerics', () => {
    const report = {
      'document-uri': `https://a.example/p?token=zz&keep=1#${'z'.repeat(3000)}`,
      'violated-directive': 'd'.repeat(400),
      'effective-directive': 'img-src',
      'blocked-uri': 'https://cdn.example/img.png',
      'status-code': '200',
      'line-number': 12,
      'column-number': 3.9,
      'script-sample': 's'.repeat(300),
      'original-policy': 'p'.repeat(3000),
      disposition: 'report',
      evil: 'drop me',
      referrer: 'https://referrer.example/?session=xyz',
      'source-file': 'https://src.example/app.js',
    };
    const before = JSON.stringify(report);
    const sanitized = sanitizeReport(report);

    expect(sanitized).not.toHaveProperty('evil');
    expect(sanitized.violated_directive.length).toBe(256);
    expect(sanitized.script_sample.length).toBe(256);
    expect(sanitized.original_policy.length).toBe(2048);
    expect(sanitized.document_uri.length).toBeLessThanOrEqual(2048);
    expect(sanitized.document_uri).toContain('[REDACTED]');
    expect(sanitized.document_uri).toContain('keep=1');
    expect(sanitized.status_code).toBe(200);
    expect(sanitized.line_number).toBe(12);
    expect(sanitized.column_number).toBe(3);
    expect(sanitized.referrer).toContain('[REDACTED]');
    expect(sanitized.referrer).not.toContain('xyz');
    // Inputs stay untouched: sanitisation is display/persistence-only.
    expect(JSON.stringify(report)).toBe(before);

    expect(sanitizeReport({ random: 1 })).toBeNull();
    expect(sanitizeReport({})).toBeNull();
    expect(sanitizeReport(null)).toBeNull();
    expect(sanitizeReport(['document-uri'])).toBeNull();
  });

  it('flattens Reporting API reports onto the legacy kebab-case shape', () => {
    const modern = {
      type: 'csp-violation',
      url: 'https://top.example/landing',
      age: 12,
      body: {
        documentURL: 'https://app.example/page?token=zz&keep=3',
        effectiveDirective: 'img-src',
        violatedDirective: 'img-src-elem',
        disposition: 'enforce',
        blockedURL: 'https://cdn.example/x.png',
        statusCode: '200',
        sourceFile: 'https://app.example/static/app.js',
        lineNumber: 7,
        columnNumber: 3,
        sample: 'inline',
        originalPolicy: "default-src 'self'",
      },
    };
    const sanitized = sanitizeReport(normalizeModernReport(modern));

    expect(sanitized.document_uri).toContain('[REDACTED]');
    expect(sanitized.document_uri).toContain('keep=3');
    expect(sanitized.effective_directive).toBe('img-src');
    expect(sanitized.violated_directive).toBe('img-src-elem');
    expect(sanitized.disposition).toBe('enforce');
    expect(sanitized.blocked_uri).toBe('https://cdn.example/x.png');
    expect(sanitized.status_code).toBe(200);
    expect(sanitized.line_number).toBe(7);
    expect(sanitized.column_number).toBe(3);
    expect(sanitized.script_sample).toBe('inline');
    expect(sanitized.original_policy).toContain("default-src 'self'");
    expect(sanitized).not.toHaveProperty('age');
  });

  it('extracts candidates from legacy and modern bodies while ignoring other report types', () => {
    const legacyWrapped = { 'csp-report': { 'document-uri': 'https://a.example/' } };
    const legacyBare = { 'blocked-uri': 'inline' };
    const modernBare = { type: 'csp-violation', body: { documentURL: 'https://b.example/' } };
    const arrayBody = [
      { type: 'deprecation', body: { id: 'x' } },
      modernBare,
      legacyWrapped,
      'junk',
    ];

    expect(sanitizeReport(extractReports(legacyWrapped)[0])).not.toBeNull();
    expect(sanitizeReport(extractReports(legacyBare)[0])).not.toBeNull();

    const fromModernBare = extractReports(modernBare);
    expect(fromModernBare).toHaveLength(1);
    expect(sanitizeReport(fromModernBare[0]).document_uri).toBe('https://b.example/');

    const fromArray = extractReports(arrayBody);
    expect(fromArray).toHaveLength(2);
    expect(sanitizeReport(fromArray[0]).document_uri).toBe('https://b.example/');
    expect(sanitizeReport(fromArray[1]).document_uri).toBe('https://a.example/');

    expect(extractReports('nope')).toEqual([]);
    expect(extractReports(null)).toEqual([]);
    expect(
      extractReports([{ type: 'deprecation', body: {} }, { type: 'intervention', body: {} }])
    ).toEqual([]);
  });
});

describe('CSP report ingestion endpoint in backend/src/routes/cspReports.js', () => {
  it('accepts a wrapped csp-report body, responds 204 and logs a sanitized report', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .send({
        'csp-report': {
          'document-uri': 'https://app.example/products?token=topsecret&page=2',
          'violated-directive': 'img-src',
          'blocked-uri': 'https://evil.example/x.png',
          'status-code': 200,
          'source-file': 'https://app.example/static/app.js',
          referrer: 'https://app.example/?session=abc',
        },
      });

    expect(res.status).toBe(204);

    const logged = loggedReports();
    expect(logged).toContain('document_uri');
    expect(logged).toContain('violated_directive');
    expect(logged).toContain('[REDACTED]');
    expect(logged).toContain('page=2');
    expect(logged).not.toContain('topsecret');
    expect(logged).not.toContain('session=abc');
    expect(logger.warn).toHaveBeenCalled();
  });

  it('accepts a bare report body and responds 204', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .send({
        'document-uri': 'https://app.example/cart',
        'effective-directive': 'script-src',
        'blocked-uri': 'inline',
      });

    expect(res.status).toBe(204);
    expect(loggedReports()).toContain('script-src');
  });

  it('rejects malformed JSON with 400', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .set('Content-Type', 'application/json')
      .send('{"csp-report":');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('csp_report_malformed');
  });

  it('rejects an empty object body with 400', async () => {
    const app = loadApp();
    const res = await request(app).post('/api/csp-reports').send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('csp_report_malformed');
  });

  it('rejects oversized payloads with 400', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .send({
        'csp-report': { 'document-uri': 'https://app.example/' },
        junk: 'x'.repeat(40 * 1024),
      });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe('csp_report_too_large');
  });

  it('never logs deny-listed values or userinfo credentials across URL-bearing fields', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .send({
        'document-uri': 'https://user:pass@app.example/products?code=998877&filter=veg',
        'blocked-uri': 'https://cdn.example/b.png?key=k3yvalue',
        referrer: 'https://app.example/?email=user%40example.com&lang=ha',
        'source-file': 'https://app.example/static/a.js?auth=bearer123',
      });

    expect(res.status).toBe(204);
    const logged = loggedReports();
    expect(logged).not.toContain('998877');
    expect(logged).not.toContain('k3yvalue');
    expect(logged).not.toContain('bearer123');
    expect(logged).not.toContain('user:pass@');
    expect(logged).toContain('[REDACTED]');
    expect(logged).toContain('filter=veg');
    expect(logged).toContain('lang=ha');
  });

  it('drops unknown fields and truncates long strings in the logged output', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .send({
        'csp-report': {
          'document-uri': 'https://app.example/',
          'violated-directive': 'v'.repeat(400),
          'script-sample': 's'.repeat(400),
          injection: '<script>alert(1)</script>',
        },
      });

    expect(res.status).toBe(204);
    const logged = loggedReports();
    expect(logged).not.toContain('injection');
    expect(logged).not.toContain('alert(1)');
    const sanitized = sanitizeReport({
      'document-uri': 'https://app.example/',
      'violated-directive': 'v'.repeat(400),
      'script-sample': 's'.repeat(400),
    });
    expect(logged).toContain(JSON.stringify(sanitized.violated_directive));
    expect(logged).toContain(sanitized.script_sample);
  });

  it('returns 429 once the configured report limit is exceeded', async () => {
    const app = loadApp({ CSP_REPORT_RATE_LIMIT_MAX: '2' });

    const first = await request(app)
      .post('/api/csp-reports')
      .send({ 'csp-report': { 'document-uri': 'https://app.example/' } });
    const second = await request(app)
      .post('/api/csp-reports')
      .send({ 'csp-report': { 'blocked-uri': 'https://evil.example/' } });
    const third = await request(app)
      .post('/api/csp-reports')
      .send({ 'csp-report': { 'document-uri': 'https://app.example/' } });

    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
    expect(third.status).toBe(429);
    expect(third.body.code).toBe('rate_limited');
  });

  it.each([
    ['application/csp-report'],
    ['application/reports+json'],
    ['application/json'],
  ])('accepts browser reports posted with Content-Type %s', async (contentType) => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .set('Content-Type', contentType)
      .send(
        JSON.stringify({
          'csp-report': {
            'document-uri': 'https://app.example/orders?token=typedsecret&keep=4',
            'violated-directive': 'img-src',
            'blocked-uri': 'https://cdn.example/b.png',
          },
        })
      );

    expect(res.status).toBe(204);
    const logged = loggedReports();
    expect(logged).toContain('document_uri');
    expect(logged).toContain('[REDACTED]');
    expect(logged).toContain('keep=4');
    expect(logged).not.toContain('typedsecret');
  });

  it('accepts a Reporting API array payload, maps camelCase fields and ignores other report types', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .set('Content-Type', 'application/reports+json')
      .send(
        JSON.stringify([
          { type: 'deprecation', age: 1, body: { id: 'drop-me' } },
          {
            type: 'csp-violation',
            url: 'https://app.example/home',
            age: 5,
            body: {
              documentURL: 'https://app.example/home?session=modernsecret&lang=en',
              effectiveDirective: 'script-src',
              violatedDirective: 'script-src-elem',
              disposition: 'enforce',
              blockedURL: 'https://cdn.example/app.js?key=k3yvalue',
              statusCode: '200',
              sourceFile: 'https://app.example/static/app.js?auth=bearer123',
              lineNumber: 10,
              columnNumber: 4,
              sample: 'eval(',
              originalPolicy: 'p'.repeat(300),
              extraDropped: 'drop-me-too',
            },
          },
        ])
      );

    expect(res.status).toBe(204);
    const logged = loggedReports();
    expect(logged).toContain('document_uri');
    expect(logged).toContain('effective_directive');
    expect(logged).toContain('script-src');
    expect(logged).toContain('"status_code":200');
    expect(logged).toContain('"line_number":10');
    expect(logged).toContain('"column_number":4');
    expect(logged).toContain('[REDACTED]');
    expect(logged).toContain('lang=en');
    expect(logged).not.toContain('modernsecret');
    expect(logged).not.toContain('k3yvalue');
    expect(logged).not.toContain('bearer123');
    expect(logged).not.toContain('drop-me');
    expect(logged).not.toContain('deprecation');
  });

  it('accepts a bare Reporting API csp-violation report object', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .set('Content-Type', 'application/reports+json')
      .send(
        JSON.stringify({
          type: 'csp-violation',
          url: 'https://app.example/only-top-url?token=t1',
          body: { effectiveDirective: 'img-src', blockedURL: 'inline', statusCode: 204 },
        })
      );

    expect(res.status).toBe(204);
    const logged = loggedReports();
    expect(logged).toContain('https://app.example/only-top-url');
    expect(logged).toContain('[REDACTED]');
    expect(logged).toContain('img-src');
    expect(logged).toContain('"status_code":204');
  });

  it('rejects arrays carrying no usable csp-violation reports with 400', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .set('Content-Type', 'application/reports+json')
      .send(JSON.stringify([{ type: 'deprecation', body: {} }, { type: 'intervention', body: {} }]));

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('csp_report_malformed');
  });

  it('rejects bodies posted with an unsupported content type', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .set('Content-Type', 'text/plain')
      .send('{"document-uri":"https://app.example/"}');

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('csp_report_invalid');
  });
});

describe('CSP report persistence in backend/src/routes/cspReports.js', () => {
  function cspQueries(db) {
    return db.query.mock.calls.filter(([sql]) => typeof sql === 'string' && /csp_reports/i.test(sql));
  }

  function insertQueries(db) {
    return cspQueries(db).filter(([sql]) => /INSERT INTO csp_reports/i.test(sql));
  }

  it('persists only sanitized rows: redacted urls, coerced status_code, whitelisted report_json', async () => {
    const app = loadApp();
    const db = require('../db/schema');
    db.query.mockResolvedValue({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/csp-reports')
      .send({
        'csp-report': {
          'document-uri': 'https://user:pass@app.example/products?token=topsecret&keep=2',
          'violated-directive': 'img-src',
          'blocked-uri': 'https://cdn.example/b.png?key=k3yvalue',
          'status-code': '200',
          'source-file': 'https://app.example/static/a.js?auth=bearer123',
          referrer: 'https://app.example/?session=s1',
          injection: 'drop-me',
        },
      });

    expect(res.status).toBe(204);
    const inserts = insertQueries(db);
    expect(inserts).toHaveLength(1);
    const params = inserts[0][1];
    const joined = params.join(' ');
    expect(params[0]).toContain('[REDACTED]');
    expect(params[0]).toContain('keep=2');
    expect(params[1]).toBe('img-src');
    expect(params[4]).toBe(200);
    expect(joined).not.toContain('topsecret');
    expect(joined).not.toContain('user:pass@');
    expect(joined).not.toContain('k3yvalue');
    expect(joined).not.toContain('bearer123');
    expect(joined).not.toContain('s1"');
    expect(joined).not.toContain('drop-me');

    const stored = JSON.parse(params[5]);
    expect(stored).toHaveProperty('document_uri');
    expect(stored).toHaveProperty('source_file');
    expect(stored).toHaveProperty('status_code', 200);
    expect(stored).toHaveProperty('referrer');
    expect(stored).not.toHaveProperty('injection');
  });

  it('deletes the oldest stored rows beyond CSP_REPORT_MAX_ROWS', async () => {
    const app = loadApp({ CSP_REPORT_MAX_ROWS: '1' });
    const db = require('../db/schema');
    db.query.mockResolvedValue({ rows: [{ id: 42 }], rowCount: 1 });

    const first = await request(app)
      .post('/api/csp-reports')
      .send({ 'csp-report': { 'document-uri': 'https://app.example/1' } });
    const second = await request(app)
      .post('/api/csp-reports')
      .send({ 'csp-report': { 'document-uri': 'https://app.example/2' } });

    expect(first.status).toBe(204);
    expect(second.status).toBe(204);

    const capSelects = cspQueries(db).filter(([sql]) => /SELECT id FROM csp_reports/i.test(sql));
    const deletes = cspQueries(db).filter(([sql]) => /DELETE FROM csp_reports/i.test(sql));
    expect(capSelects).toHaveLength(2);
    expect(deletes).toHaveLength(2);
    expect(deletes[0][1]).toEqual([42]);
  });

  it('keeps answering 204 when persistence fails, logging the error instead', async () => {
    const app = loadApp();
    const db = require('../db/schema');
    db.query.mockRejectedValueOnce(new Error('csp storage down'));

    const res = await request(app)
      .post('/api/csp-reports')
      .send({ 'csp-report': { 'document-uri': 'https://app.example/' } });

    expect(res.status).toBe(204);
    expect(logger.warn).toHaveBeenCalled();
    expect(
      logger.error.mock.calls.some((args) => String(args[0]).includes('Failed to persist'))
    ).toBe(true);
  });
});

describe('CSP report route registration (#441)', () => {
  const APP_SOURCE = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
  const MIGRATIONS_DIR = path.join(__dirname, '../../migrations');

  it('mounts the scoped parser and the ingestion router before CSRF protection', () => {
    const parserIndex = APP_SOURCE.indexOf("'/api/csp-reports',");
    const routerIndex = APP_SOURCE.indexOf("routes/cspReports'");
    const csrfIndex = APP_SOURCE.indexOf('app.use(csrfProtect)');

    expect(parserIndex).toBeGreaterThan(-1);
    expect(routerIndex).toBeGreaterThan(parserIndex);
    expect(csrfIndex).toBeGreaterThan(routerIndex);
  });

  it('ships the csp_reports migration in both dialects plus an undo file', () => {
    for (const name of [
      '059_csp_reports.sql',
      '059_csp_reports.sqlite',
      '059_csp_reports.postgres',
      '059_csp_reports.undo.sql',
    ]) {
      expect(fs.existsSync(path.join(MIGRATIONS_DIR, name))).toBe(true);
    }
  });

  it('exposes POST /api/csp-reports in the test environment (CSRF disabled)', async () => {
    const app = loadApp();
    const res = await request(app)
      .post('/api/csp-reports')
      .send({ 'csp-report': { 'document-uri': 'https://app.example/csrf-off' } });

    expect(res.status).toBe(204);
  });

  it('accepts credential-less report POSTs while CSRF protection is active in production', async () => {
    const app = loadApp({ NODE_ENV: 'production', CSP_REPORT_ONLY: 'false' });
    const res = await request(app)
      .post('/api/csp-reports')
      .set('X-Forwarded-Proto', 'https')
      .send({ 'csp-report': { 'document-uri': 'https://app.example/prod' } });

    expect(res.status).toBe(204);
    expect(res.headers['content-security-policy']).toBeDefined();
  });
});

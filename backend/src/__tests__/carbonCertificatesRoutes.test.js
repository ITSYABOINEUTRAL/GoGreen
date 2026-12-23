/**
 * Public certificate routes (#422): no login, no buyer data.
 */

jest.mock('../utils/stellar-contracts', () => ({
  getCarbonOffset: jest.fn(),
  getCarbonRetirement: jest.fn(),
  retireCarbonOffset: jest.fn(),
}));

const request = require('supertest');
const app = require('../app');
const db = require('../db/schema');
const stellarContracts = require('../utils/stellar-contracts');
const { computeContentHash } = require('../services/carbonCertificate');

const row = {
  reference: 'GGC-0123456789ABCDEF',
  order_id: 42,
  project_name: 'Mangoes',
  kg_co2: 12,
  methodology_version: 'carbon-estimate-v1',
  retirement_tx_hash: 'RETIRE_TX',
  offset_tx_hash: 'PAYMENT_TX',
  retired_at: '2023-11-14T22:13:20.000Z',
  content_hash: computeContentHash({
    reference: 'GGC-0123456789ABCDEF',
    projectName: 'Mangoes',
    kgCo2: 12,
    methodologyVersion: 'carbon-estimate-v1',
    retirementTxHash: 'RETIRE_TX',
    retiredAt: '2023-11-14T22:13:20.000Z',
  }),
  status: 'issued',
  issued_at: '2026-12-23T00:00:00.000Z',
  buyer_name: 'Test Buyer',
  buyer_email: 'buyer@example.com',
};

beforeEach(() => {
  jest.clearAllMocks();
  db.query = jest.fn().mockResolvedValue({ rows: [row], rowCount: 1 });
  stellarContracts.getCarbonRetirement.mockResolvedValue({
    order_id: 42,
    kg_co2: 12,
    methodology: 'carbon-estimate-v1',
  });
});

describe('GET /api/certificates/:reference (#422)', () => {
  it('serves the certificate without a login', async () => {
    const res = await request(app).get('/api/certificates/GGC-0123456789ABCDEF');

    expect(res.status).toBe(200);
    expect(res.body.data.reference).toBe('GGC-0123456789ABCDEF');
    expect(res.body.data.project).toBe('Mangoes');
    expect(res.body.data.quantityKgCo2).toBe(12);
    expect(res.body.data.methodology).toBe('carbon-estimate-v1');
    expect(res.body.data.retirementTxHash).toBe('RETIRE_TX');
    expect(JSON.stringify(res.body)).not.toContain('buyer@example.com');
  });

  it('downloads the certificate as a text file', async () => {
    const res = await request(app).get('/api/certificates/GGC-0123456789ABCDEF/file');

    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.text).toContain('GGC-0123456789ABCDEF');
    expect(res.text).not.toContain('buyer@example.com');
  });

  it('verifies the certificate against the contract record', async () => {
    const res = await request(app).get('/api/certificates/GGC-0123456789ABCDEF/verify');

    expect(res.status).toBe(200);
    expect(res.body.data.valid).toBe(true);
    expect(res.body.data.checks.retiredOnChain).toBe(true);
  });

  it('returns 404 for an unknown reference', async () => {
    db.query.mockResolvedValue({ rows: [], rowCount: 0 });
    const res = await request(app).get('/api/certificates/GGC-MISSING/verify');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('certificate_not_found');
  });
});

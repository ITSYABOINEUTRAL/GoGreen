/**
 * Tests for the carbon offset retirement certificate service (#422).
 */

jest.mock('../utils/stellar-contracts', () => ({
  getCarbonOffset: jest.fn(),
  getCarbonRetirement: jest.fn(),
  retireCarbonOffset: jest.fn(),
}));

const db = require('../db/schema');
const stellarContracts = require('../utils/stellar-contracts');
const {
  issueCertificate,
  verifyCertificate,
  publicCertificate,
  certificateText,
  CertificateError,
} = require('../services/carbonCertificate');

const order = {
  id: 42,
  buyer_id: 2,
  farmer_id: 1,
  status: 'delivered',
  stellar_tx_hash: 'PAYMENT_TX',
  carbon_methodology_version: 'carbon-estimate-v1',
  product_name: 'Mangoes',
  farmer_name: 'Ada',
};

const retirement = {
  order_id: 42,
  kg_co2: 12,
  project: 'Mangoes',
  methodology: 'carbon-estimate-v1',
  retired_at: 1700000000,
};

const storedCertificate = {
  reference: 'GGC-ABCDEF0123456789',
  order_id: 42,
  project_name: 'Mangoes',
  kg_co2: 12,
  methodology_version: 'carbon-estimate-v1',
  retirement_tx_hash: 'RETIRE_TX',
  offset_tx_hash: 'PAYMENT_TX',
  retired_at: '2023-11-14T22:13:20.000Z',
  content_hash: 'hash',
  status: 'issued',
  issued_at: '2026-12-23T00:00:00.000Z',
};

beforeEach(() => {
  jest.clearAllMocks();
  db.query = jest.fn().mockResolvedValue({ rows: [], rowCount: 0 });
  stellarContracts.getCarbonOffset.mockResolvedValue({ order_id: 42, kg_co2: 12 });
  stellarContracts.getCarbonRetirement.mockResolvedValue(null);
  stellarContracts.retireCarbonOffset.mockResolvedValue({ txHash: 'RETIRE_TX' });
});

describe('issueCertificate (#422)', () => {
  it('retires a confirmed offset and stores a certificate', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [order], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({
        rows: [{ ...storedCertificate, reference: 'GGC-NEW', retirement_tx_hash: 'RETIRE_TX' }],
        rowCount: 1,
      });
    stellarContracts.getCarbonRetirement
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(retirement);

    const result = await issueCertificate(42, { id: 2, role: 'buyer' });

    expect(stellarContracts.retireCarbonOffset).toHaveBeenCalledWith({
      orderId: 42,
      project: 'Mangoes',
      methodology: 'carbon-estimate-v1',
    });
    expect(result.reference).toBe('GGC-NEW');

    const insert = db.query.mock.calls[2];
    expect(insert[0]).toContain('INSERT INTO carbon_offset_certificates');
    expect(insert[1][2]).toBe('Mangoes');
    expect(insert[1][3]).toBe(12);
    expect(insert[1][5]).toBe('RETIRE_TX');
    // The public certificate must not carry buyer data.
    expect(JSON.stringify(insert[1])).not.toContain('buyer@example.com');
  });

  it('returns the stored certificate instead of issuing a second one', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [order], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [storedCertificate], rowCount: 1 });

    const result = await issueCertificate(42, { id: 1, role: 'farmer' });

    expect(result).toBe(storedCertificate);
    expect(stellarContracts.getCarbonOffset).not.toHaveBeenCalled();
    expect(stellarContracts.retireCarbonOffset).not.toHaveBeenCalled();
  });

  it('refuses a certificate before the order is delivered', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ ...order, status: 'shipped' }], rowCount: 1 });

    await expect(issueCertificate(42, { id: 2, role: 'buyer' })).rejects.toMatchObject({
      code: 'order_not_delivered',
      status: 409,
    });
  });

  it('refuses a certificate when the offset is not confirmed on-chain', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [order], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });
    stellarContracts.getCarbonOffset.mockResolvedValueOnce(null);

    await expect(issueCertificate(42, { id: 2, role: 'buyer' })).rejects.toMatchObject({
      code: 'offset_not_confirmed',
    });
  });

  it('refuses a certificate for a stranger', async () => {
    db.query.mockResolvedValue({ rows: [order], rowCount: 1 });

    await expect(issueCertificate(42, { id: 99, role: 'buyer' })).rejects.toBeInstanceOf(CertificateError);
    await expect(issueCertificate(42, { id: 99, role: 'buyer' })).rejects.toMatchObject({ status: 403 });
  });
});

describe('public certificate content (#422)', () => {
  it('holds the reference, project, amount, methodology and transaction hashes', () => {
    const cert = publicCertificate(storedCertificate);
    expect(cert.reference).toBe('GGC-ABCDEF0123456789');
    expect(cert.project).toBe('Mangoes');
    expect(cert.quantityKgCo2).toBe(12);
    expect(cert.methodology).toBe('carbon-estimate-v1');
    expect(cert.retirementTxHash).toBe('RETIRE_TX');
    expect(cert.offsetTxHash).toBe('PAYMENT_TX');
  });

  it('omits buyer personal data', () => {
    const cert = publicCertificate({
      ...storedCertificate,
      buyer_name: 'Test Buyer',
      buyer_email: 'buyer@example.com',
      buyer_address: '1 Main Street',
    });
    const serialised = JSON.stringify(cert);
    expect(serialised).not.toContain('buyer');
    expect(serialised).not.toContain('Test Buyer');
    expect(serialised).not.toContain('@');
  });

  it('writes a text certificate without buyer data', () => {
    const text = certificateText(storedCertificate);
    expect(text).toContain('GGC-ABCDEF0123456789');
    expect(text).toContain('Mangoes');
    expect(text).toContain('12 kg CO2e');
    expect(text).not.toContain('buyer@example.com');
  });
});

describe('verifyCertificate (#422)', () => {
  it('reports a valid certificate when the hash and the chain record match', async () => {
    stellarContracts.getCarbonRetirement.mockResolvedValueOnce(retirement);

    const { computeContentHash } = require('../services/carbonCertificate');
    const contentHash = computeContentHash({
      reference: storedCertificate.reference,
      projectName: storedCertificate.project_name,
      kgCo2: storedCertificate.kg_co2,
      methodologyVersion: storedCertificate.methodology_version,
      retirementTxHash: storedCertificate.retirement_tx_hash,
      retiredAt: storedCertificate.retired_at,
    });
    db.query.mockResolvedValueOnce({ rows: [{ ...storedCertificate, content_hash: contentHash }], rowCount: 1 });

    const result = await verifyCertificate(storedCertificate.reference);

    expect(result.valid).toBe(true);
    expect(result.checks.retiredOnChain).toBe(true);
  });

  it('reports an invalid certificate when the amount no longer matches', async () => {
    const { computeContentHash } = require('../services/carbonCertificate');
    const contentHash = computeContentHash({
      reference: storedCertificate.reference,
      projectName: storedCertificate.project_name,
      kgCo2: storedCertificate.kg_co2,
      methodologyVersion: storedCertificate.methodology_version,
      retirementTxHash: storedCertificate.retirement_tx_hash,
      retiredAt: storedCertificate.retired_at,
    });
    db.query.mockResolvedValueOnce({ rows: [{ ...storedCertificate, content_hash: contentHash }], rowCount: 1 });
    stellarContracts.getCarbonRetirement.mockResolvedValueOnce({ ...retirement, kg_co2: 99 });

    const result = await verifyCertificate(storedCertificate.reference);

    expect(result.valid).toBe(false);
    expect(result.checks.amountMatches).toBe(false);
  });

  it('returns not found for an unknown reference', async () => {
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    const result = await verifyCertificate('GGC-MISSING');
    expect(result.valid).toBe(false);
    expect(result.checks.found).toBe(false);
  });
});

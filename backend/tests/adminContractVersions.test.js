/**
 * Tests for GET /api/admin/contract-versions — issue #412.
 *
 * The report is built from three read-only sources: the deployment manifest,
 * contracts_registry and the verification results log. These tests exercise the
 * route plus the manifest/registry comparison rules.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');
const { request, app, mockQuery } = require('./setup');

const SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
const adminToken = jwt.sign({ id: 1, role: 'admin' }, SECRET);
const farmerToken = jwt.sign({ id: 2, role: 'farmer' }, SECRET);

const MANIFEST_HASH = 'sha256:' + 'a'.repeat(64);

let tmpDir;
let manifestPath;
let verificationLogPath;

function writeManifest(content) {
  fs.writeFileSync(manifestPath, JSON.stringify(content));
}

beforeAll(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gogreen-412-'));
  manifestPath = path.join(tmpDir, 'deploy-manifest.json');
  verificationLogPath = path.join(tmpDir, 'verification-results.log');
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
  process.env.DEPLOYMENT_MANIFEST_PATH = manifestPath;
  process.env.CONTRACT_VERIFICATION_LOG = verificationLogPath;
  fs.writeFileSync(verificationLogPath, '');
});

describe('GET /api/admin/contract-versions', () => {
  it('requires authentication', async () => {
    const res = await request(app).get('/api/v1/admin/contract-versions');
    expect(res.status).toBe(401);
  });

  it('rejects non-admin users', async () => {
    const res = await request(app)
      .get('/api/v1/admin/contract-versions')
      .set('Authorization', `Bearer ${farmerToken}`);
    expect(res.status).toBe(403);
  });

  it('reports contract id, network, version, hash status and last check time', async () => {
    writeManifest({
      testnet: {
        contract_name: 'gogreen-escrow',
        contract_id: 'CESCROW',
        artifact_hash: MANIFEST_HASH,
        release_version: '1.2.0',
        deployment_ledger: 1,
        deployed_at: '2026-03-01T10:00:00Z',
      },
    });
    // A check within the staleness window keeps the row fresh.
    const checkedAt = new Date(Date.now() - 60 * 1000).toISOString();
    fs.writeFileSync(
      verificationLogPath,
      `${checkedAt} network=testnet contract=CESCROW version=1.2.0 status=PASS\n`,
    );
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          contract_id: 'CESCROW',
          name: 'gogreen-escrow',
          type: 'escrow',
          network: 'testnet',
          wasm_hash: MANIFEST_HASH.replace('sha256:', ''),
          deployed_at: '2026-03-01T10:00:00Z',
        },
      ],
      rowCount: 1,
    });

    const res = await request(app)
      .get('/api/v1/admin/contract-versions')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.manifest.available).toBe(true);

    const [contract] = res.body.data.contracts;
    expect(contract.contract_id).toBe('CESCROW');
    expect(contract.network).toBe('testnet');
    expect(contract.release_version).toBe('1.2.0');
    expect(contract.artifact_hash.status).toBe('match');
    expect(contract.last_checked_at).toBe(checkedAt);
    expect(contract.stale).toBe(false);
  });

  it('surfaces a manifest mismatch as a warning with a support reference', async () => {
    writeManifest({
      testnet: {
        contract_name: 'gogreen-rewards',
        contract_id: 'CREWARDS',
        artifact_hash: MANIFEST_HASH,
        release_version: '1.2.0',
      },
    });
    mockQuery.mockResolvedValueOnce({
      rows: [
        {
          contract_id: 'CREWARDS',
          name: 'gogreen-rewards',
          type: 'token',
          network: 'testnet',
          wasm_hash: 'b'.repeat(64),
        },
      ],
      rowCount: 1,
    });

    const res = await request(app)
      .get('/api/v1/admin/contract-versions')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const [contract] = res.body.data.contracts;
    expect(contract.artifact_hash.status).toBe('mismatch');

    const mismatch = contract.warnings.find((w) => w.type === 'manifest_mismatch');
    expect(mismatch).toBeDefined();
    expect(mismatch.severity).toBe('warning');
    expect(mismatch.support_reference).toBe('GG-CONTRACT-VERIFY-gogreen-rewards');

    // Also lifted to the report level so the dashboard can show it prominently.
    expect(res.body.data.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'manifest_mismatch', contract_id: 'CREWARDS' }),
      ]),
    );
  });

  it('marks contracts without a hash check as stale', async () => {
    writeManifest({
      testnet: {
        contract_name: 'gogreen-escrow',
        contract_id: 'CESCROW',
        artifact_hash: MANIFEST_HASH,
        release_version: '1.2.0',
      },
    });
    mockQuery.mockResolvedValueOnce({
      rows: [{ contract_id: 'CESCROW', name: 'gogreen-escrow', type: 'escrow', network: 'testnet', wasm_hash: MANIFEST_HASH }],
      rowCount: 1,
    });

    const res = await request(app)
      .get('/api/v1/admin/contract-versions')
      .set('Authorization', `Bearer ${adminToken}`);

    const [contract] = res.body.data.contracts;
    expect(contract.last_checked_at).toBeNull();
    expect(contract.stale).toBe(true);
    expect(contract.warnings.map((w) => w.type)).toContain('never_checked');
  });

  it('reports a missing manifest instead of failing', async () => {
    process.env.DEPLOYMENT_MANIFEST_PATH = path.join(tmpDir, 'does-not-exist.json');

    const res = await request(app)
      .get('/api/v1/admin/contract-versions')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.manifest.available).toBe(false);
    expect(res.body.data.manifest.reason).toBe('manifest_missing');
    expect(res.body.data.warnings[0].support_reference).toBe('GG-CONTRACT-VERIFY-manifest');
  });

  it('never returns secret-looking manifest fields', async () => {
    writeManifest({
      testnet: {
        contract_name: 'gogreen-escrow',
        contract_id: 'CESCROW',
        artifact_hash: MANIFEST_HASH,
        release_version: '1.2.0',
        secret_key: 'S' + 'A'.repeat(55),
        admin_secret: 'SUPERSECRET',
      },
    });
    mockQuery.mockResolvedValueOnce({
      rows: [{ contract_id: 'CESCROW', name: 'gogreen-escrow', type: 'escrow', network: 'testnet', wasm_hash: MANIFEST_HASH }],
      rowCount: 1,
    });

    const res = await request(app)
      .get('/api/v1/admin/contract-versions')
      .set('Authorization', `Bearer ${adminToken}`);

    const body = JSON.stringify(res.body);
    expect(body).not.toContain('SUPERSECRET');
    expect(body).not.toContain('secret_key');
    expect(body).not.toContain('admin_secret');
  });

  it('rejects an invalid network filter', async () => {
    const res = await request(app)
      .get('/api/v1/admin/contract-versions?network=devnet')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(400);
  });
});

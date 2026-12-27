/**
 * Tests for issue #420 — versioned carbon calculation methods and data sources.
 */

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';

const request = require('supertest');
const app = require('../app');
const db = require('../db/schema');
const {
  estimateCarbonFootprint,
  CARBON_METHODOLOGY,
  FACTOR_SOURCES,
  METHODOLOGY_VERSION,
  METHODOLOGY_UPDATED_AT,
} = require('../utils/carbon');
const {
  buildCarbonEstimateRecord,
  saveCarbonEstimate,
  findCarbonEstimate,
} = require('../utils/carbonEstimates');

describe('carbon methodology metadata', () => {
  it('publishes version, update date, inputs, exclusions, and factor sources', () => {
    expect(METHODOLOGY_VERSION).toBe('1.1.0');
    expect(METHODOLOGY_UPDATED_AT).toBe('2026-12-27');
    expect(CARBON_METHODOLOGY.version).toBe(METHODOLOGY_VERSION);
    expect(CARBON_METHODOLOGY.updatedAt).toBe(METHODOLOGY_UPDATED_AT);
    expect(CARBON_METHODOLOGY.includedInputs.length).toBeGreaterThan(0);
    expect(CARBON_METHODOLOGY.exclusions.length).toBeGreaterThan(0);
    expect(CARBON_METHODOLOGY.factors.categoryKgPerUnit).toHaveProperty('vegetables');
    expect(CARBON_METHODOLOGY.factors.productionMethodMultipliers).toHaveProperty('organic');
    expect(FACTOR_SOURCES.transport.version).toBe(METHODOLOGY_VERSION);
  });

  it('tags estimates that use the category factor table', () => {
    const estimate = estimateCarbonFootprint({ category: 'vegetables' }, 10, 0);

    expect(estimate.methodologyVersion).toBe(METHODOLOGY_VERSION);
    expect(estimate.factorSource).toBe(FACTOR_SOURCES.category.name);
    expect(estimate.inputs).toEqual(expect.objectContaining({
      category: 'vegetables',
      quantity: 10,
      usedCategoryDefault: true,
      suppliedCarbonKgPerUnit: null,
      baseCarbonKgPerUnit: 0.4,
    }));
    expect(estimate.factorSources.transport.name).toBe(FACTOR_SOURCES.transport.name);
  });

  it('tags estimates that use a farmer-supplied factor', () => {
    const estimate = estimateCarbonFootprint(
      { category: 'fruits', carbon_kg_per_unit: 0.3 },
      2,
      100
    );

    expect(estimate.factorSource).toBe(FACTOR_SOURCES.supplier.name);
    expect(estimate.inputs.usedCategoryDefault).toBe(false);
    expect(estimate.inputs.suppliedCarbonKgPerUnit).toBe(0.3);
    expect(estimate.inputs.distanceKm).toBe(100);
  });

  it('tags zero-quantity estimates with the methodology too', () => {
    const estimate = estimateCarbonFootprint({ category: 'meat' }, 0, 100);
    expect(estimate.carbonKg).toBe(0);
    expect(estimate.methodologyVersion).toBe(METHODOLOGY_VERSION);
    expect(estimate.factorSource).toBeTruthy();
  });
});

describe('carbon estimate persistence records', () => {
  afterEach(() => jest.clearAllMocks());

  it('builds a record containing version, factor source, and serialized inputs', () => {
    const estimate = estimateCarbonFootprint({ category: 'dairy' }, 2, 0);
    const record = buildCarbonEstimateRecord({ orderId: 42, productId: 7, estimate });

    expect(record).toEqual(expect.objectContaining({
      orderId: 42,
      productId: 7,
      category: 'dairy',
      carbonKg: 2.4,
      methodologyVersion: METHODOLOGY_VERSION,
      factorSource: FACTOR_SOURCES.category.name,
    }));
    expect(JSON.parse(record.inputsJson)).toEqual(estimate.inputs);
  });

  it('saves with ON CONFLICT DO NOTHING so earlier versions are retained', async () => {
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 1 });
    const estimate = estimateCarbonFootprint({ category: 'eggs' }, 1, 0);
    const record = buildCarbonEstimateRecord({ orderId: 5, estimate });

    await saveCarbonEstimate(db, record);

    const [sql, params] = db.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO carbon_estimates');
    expect(sql).toContain('ON CONFLICT (order_id) DO NOTHING');
    expect(params[8]).toBe(METHODOLOGY_VERSION);
  });

  it('returns stored methodology metadata and parsed inputs for an order', async () => {
    db.query.mockResolvedValueOnce({
      rows: [{
        order_id: 11,
        product_id: 3,
        category: 'fruits',
        quantity: 2,
        distance_km: 5,
        carbon_kg: 1.5,
        supermarket_carbon_kg: 3.75,
        savings_percent: 60,
        methodology_version: '1.0.0',
        factor_source: FACTOR_SOURCES.category.name,
        inputs_json: JSON.stringify({ category: 'fruits', quantity: 2 }),
        created_at: '2026-12-18T00:00:00Z',
      }],
      rowCount: 1,
    });

    const stored = await findCarbonEstimate(db, 11);
    expect(stored.methodologyVersion).toBe('1.0.0');
    expect(stored.factorSource).toBe(FACTOR_SOURCES.category.name);
    expect(stored.inputs).toEqual({ category: 'fruits', quantity: 2 });
  });

  it('returns null when no estimate is recorded for the order', async () => {
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
    await expect(findCarbonEstimate(db, 999)).resolves.toBeNull();
  });
});

describe('GET /api/carbon/methodology', () => {
  afterEach(() => jest.clearAllMocks());

  it('returns the published methodology metadata', async () => {
    const res = await request(app).get('/api/carbon/methodology');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.version).toBe(METHODOLOGY_VERSION);
    expect(res.body.data.updatedAt).toBe(METHODOLOGY_UPDATED_AT);
    expect(res.body.data.includedInputs.length).toBeGreaterThan(0);
    expect(res.body.data.exclusions.length).toBeGreaterThan(0);
    expect(res.body.data.documentation).toBe('docs/carbon-methodology.md');
  });

  it('returns metadata for a known version and 404 for an unknown version', async () => {
    const known = await request(app).get(`/api/carbon/methodology/${METHODOLOGY_VERSION}`);
    expect(known.status).toBe(200);
    expect(known.body.data.version).toBe(METHODOLOGY_VERSION);

    const archived = await request(app).get('/api/carbon/methodology/1.0.0');
    expect(archived.status).toBe(200);
    expect(archived.body.data.version).toBe('1.0.0');

    const unknown = await request(app).get('/api/carbon/methodology/9.9.9');
    expect(unknown.status).toBe(404);
  });
});

const {
  validateCarbonInputSubmission,
  resolveProductionInputs,
  PRODUCTION_METHODS,
  PACKAGING_TYPES,
  TRANSPORT_DISTANCE,
} = require('../utils/carbonInputs');
const {
  estimateCarbonFootprint,
  FACTOR_SOURCES,
  METHODOLOGY_VERSION,
} = require('../utils/carbon');

describe('carbonInputs — validation', () => {
  it('accepts supported values and normalizes the evidence URL', () => {
    const result = validateCarbonInputSubmission({
      production_method: 'organic',
      packaging: 'compostable',
      transport_distance_km: 40,
      evidence_url: 'https://example.com/evidence/1',
    });
    expect(result.error).toBeUndefined();
    expect(result.value.production_method).toBe('organic');
    expect(result.value.transport_distance_km).toBe(40);
    expect(result.value.evidence_url).toBe('https://example.com/evidence/1');
  });

  it('rejects an unknown production method', () => {
    const result = validateCarbonInputSubmission({ production_method: 'magic' });
    expect(result.code).toBe('invalid_production_method');
  });

  it('rejects an unknown packaging type', () => {
    const result = validateCarbonInputSubmission({ packaging: 'styrofoam' });
    expect(result.code).toBe('invalid_packaging');
  });

  it('rejects a transport distance outside the documented range', () => {
    expect(validateCarbonInputSubmission({ transport_distance_km: -1 }).code).toBe(
      'invalid_transport_distance',
    );
    expect(validateCarbonInputSubmission({ transport_distance_km: TRANSPORT_DISTANCE.max + 1 }).code).toBe(
      'invalid_transport_distance',
    );
    expect(validateCarbonInputSubmission({ transport_distance_km: 12.5 }).code).toBe(
      'invalid_transport_distance',
    );
  });

  it('rejects insecure or credentialed evidence URLs', () => {
    expect(validateCarbonInputSubmission({ evidence_url: 'http://example.com/a' }).code).toBe(
      'invalid_evidence_url',
    );
    expect(
      validateCarbonInputSubmission({ evidence_url: 'https://user:pass@example.com/a' }).code,
    ).toBe('invalid_evidence_url');
  });

  it('requires at least one value unless the farmer declines', () => {
    expect(validateCarbonInputSubmission({}).code).toBe('validation_error');
    const declined = validateCarbonInputSubmission({ declined: true });
    expect(declined.value.declined).toBe(true);
    expect(declined.value.production_method).toBeNull();
  });
});

describe('carbonInputs — factor resolution', () => {
  const product = { category: 'vegetables', carbon_kg_per_unit: 0.4 };

  it('uses only the published defaults when no record exists', () => {
    const resolved = resolveProductionInputs(product, null);
    expect(resolved.dataQuality).toBe('default');
    expect(resolved.baseFactorKgPerUnit).toBe(0.4);
    expect(resolved.packagingKgPerUnit).toBe(0);
    expect(resolved.transportDistanceKm).toBeNull();
  });

  it('ignores pending values until an admin verifies them', () => {
    const resolved = resolveProductionInputs(product, {
      production_method: 'hydroponic',
      packaging: 'plastic',
      transport_distance_km: 100,
      review_status: 'pending',
      declined: false,
    });
    expect(resolved.dataQuality).toBe('default');
    expect(resolved.factors.productionMethod.source).toBe('default');
  });

  it('uses verified farm values and marks unverified factors as defaults', () => {
    const resolved = resolveProductionInputs(product, {
      production_method: 'organic',
      packaging: null,
      transport_distance_km: null,
      review_status: 'verified',
      declined: false,
    });
    expect(resolved.dataQuality).toBe('partial');
    expect(resolved.baseFactorKgPerUnit).toBeCloseTo(0.4 * PRODUCTION_METHODS.organic.multiplier);
    expect(resolved.factors.productionMethod.source).toBe('verified');
    expect(resolved.factors.packaging.source).toBe('default');
  });

  it('reports fully verified data when every factor is verified', () => {
    const resolved = resolveProductionInputs(product, {
      production_method: 'open_field',
      packaging: 'paper',
      transport_distance_km: 10,
      review_status: 'verified',
      declined: false,
    });
    expect(resolved.dataQuality).toBe('verified');
    expect(resolved.packagingKgPerUnit).toBe(PACKAGING_TYPES.paper.kgPerUnit);
    expect(resolved.transportDistanceKm).toBe(10);
  });

  it('falls back to defaults when the farmer declined', () => {
    const resolved = resolveProductionInputs(product, {
      production_method: 'organic',
      review_status: 'verified',
      declined: true,
    });
    expect(resolved.declined).toBe(true);
    expect(resolved.dataQuality).toBe('default');
  });
});

describe('carbonInputs — estimate integration', () => {
  it('uses verified factors in the published estimate', () => {
    const estimate = estimateCarbonFootprint(
      { category: 'vegetables', carbon_kg_per_unit: 0.4 },
      2,
      0,
      {
        carbonInputs: {
          production_method: 'organic',
          packaging: 'compostable',
          transport_distance_km: 100,
          review_status: 'verified',
          declined: false,
        },
      },
    );
    // (0.4 * 0.9 + 0.02 + (100 * 0.1 / 2)) * 2 = 10.76
    expect(estimate.carbonKg).toBe(10.76);
    expect(estimate.methodologyVersion).toBe(METHODOLOGY_VERSION);
    expect(estimate.factorSource).toBe(FACTOR_SOURCES.production.name);
    expect(estimate.dataQuality).toBe('verified');
    expect(estimate.factors.transportDistanceKm.source).toBe('verified');
  });

  it('uses the fallback when the record is pending', () => {
    const estimate = estimateCarbonFootprint(
      { category: 'vegetables', carbon_kg_per_unit: 0.4 },
      2,
      0,
      { carbonInputs: { production_method: 'organic', review_status: 'pending' } },
    );
    expect(estimate.carbonKg).toBe(0.8);
    expect(estimate.dataQuality).toBe('default');
    expect(estimate.verifiedFarmData).toBe(false);
  });
});

const {
  validateProjectSubmission,
  validateReviewDecision,
  toPublicProject,
  projectCanAcceptOffsets,
  parseEvidenceRefs,
} = require('../utils/carbonProjects');

const validProject = {
  name: 'Agroforestry plot A',
  description: 'Twenty hectares of mixed fruit trees planted in 2024.',
  methodology: 'agroforestry_v1',
  location: 'Oyo, Nigeria',
  estimated_kg_co2: 1200,
  evidence_refs: ['https://example.com/evidence/plot-a'],
};

describe('carbonProjects — submission validation', () => {
  it('accepts a valid submission and stores evidence as JSON', () => {
    const result = validateProjectSubmission(validProject);
    expect(result.error).toBeUndefined();
    expect(result.value.name).toBe('Agroforestry plot A');
    expect(JSON.parse(result.value.evidence_refs)).toHaveLength(1);
  });

  it('requires a meaningful description', () => {
    expect(validateProjectSubmission({ ...validProject, description: 'short' }).error).toMatch(
      /at least 20/,
    );
  });

  it('rejects insecure evidence references', () => {
    const result = validateProjectSubmission({
      ...validProject,
      evidence_refs: ['http://example.com/a'],
    });
    expect(result.code).toBe('invalid_evidence_refs');
  });

  it('rejects a non-positive estimate', () => {
    const result = validateProjectSubmission({ ...validProject, estimated_kg_co2: 0 });
    expect(result.error).toMatch(/greater than 0/);
  });
});

describe('carbonProjects — review validation', () => {
  it('maps each decision to a project status', () => {
    expect(validateReviewDecision({ decision: 'approve' }).value.newStatus).toBe('approved');
    expect(validateReviewDecision({ decision: 'suspend', buyer_visible_rationale: 'Invalid data' }).value.newStatus).toBe('suspended');
  });

  it('requires a buyer-visible rationale for adverse decisions', () => {
    expect(validateReviewDecision({ decision: 'reject' }).error).toMatch(/rationale is required/);
    expect(validateReviewDecision({ decision: 'suspend' }).error).toMatch(/rationale is required/);
    expect(validateReviewDecision({ decision: 'request_changes' }).error).toMatch(/rationale is required/);
  });

  it('allows approval without a rationale', () => {
    expect(validateReviewDecision({ decision: 'approve' }).error).toBeUndefined();
  });

  it('rejects unknown decisions', () => {
    expect(validateReviewDecision({ decision: 'publish' }).error).toMatch(/decision must be one of/);
  });
});

describe('carbonProjects — public view', () => {
  it('omits private evidence and reviewer notes', () => {
    const view = toPublicProject({
      id: 4,
      name: 'Plot A',
      description: 'Description',
      methodology: 'agroforestry_v1',
      status: 'approved',
      estimated_kg_co2: '1200',
      evidence_refs: JSON.stringify(['https://example.com/a']),
      private_review_notes: 'internal',
      buyer_visible_rationale: 'Evidence checked',
    });
    expect(view.estimatedKgCo2).toBe(1200);
    expect(view.evidenceCount).toBe(1);
    expect(view).not.toHaveProperty('private_review_notes');
    expect(view).not.toHaveProperty('evidence_refs');
  });

  it('parses malformed evidence safely', () => {
    expect(parseEvidenceRefs('not json')).toEqual([]);
  });
});

describe('carbonProjects — offset gating', () => {
  it('blocks suspended and rejected projects', () => {
    expect(projectCanAcceptOffsets({ status: 'suspended' })).toBe(false);
    expect(projectCanAcceptOffsets({ status: 'rejected' })).toBe(false);
    expect(projectCanAcceptOffsets({ status: 'submitted' })).toBe(false);
  });

  it('allows approved projects and listings without a project', () => {
    expect(projectCanAcceptOffsets({ status: 'approved' })).toBe(true);
    expect(projectCanAcceptOffsets(null)).toBe(true);
  });
});

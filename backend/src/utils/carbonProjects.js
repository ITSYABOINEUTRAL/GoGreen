const PROJECT_STATUSES = [
  'submitted',
  'changes_requested',
  'approved',
  'suspended',
  'rejected',
];

// Decisions that a reviewer can record. Each maps to the new project status.
const REVIEW_DECISIONS = {
  approve: 'approved',
  request_changes: 'changes_requested',
  suspend: 'suspended',
  reject: 'rejected',
};

// A buyer-facing reason is required whenever the decision is adverse.
const DECISIONS_REQUIRING_RATIONALE = new Set(['request_changes', 'suspend', 'reject']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateText(value, { field, min = 0, max }) {
  if (value === undefined || value === null) return { value: null };
  if (typeof value !== 'string') return { error: `${field} must be a string` };
  const trimmed = value.trim();
  if (trimmed.length < min) return { error: `${field} must be at least ${min} characters` };
  if (trimmed.length > max) return { error: `${field} must be at most ${max} characters` };
  return { value: trimmed };
}

function validateEvidenceRefs(value) {
  if (value === undefined || value === null) return { value: [] };
  if (!Array.isArray(value)) return { error: 'evidence_refs must be an array of HTTPS URLs' };
  if (value.length > 10) return { error: 'evidence_refs must contain at most 10 URLs' };
  const refs = [];
  for (const raw of value) {
    if (typeof raw !== 'string') return { error: 'evidence_refs must contain only strings' };
    let url;
    try {
      url = new URL(raw.trim());
    } catch {
      return { error: 'Each evidence_ref must be a valid HTTPS URL' };
    }
    if (url.protocol !== 'https:') return { error: 'Each evidence_ref must use HTTPS' };
    if (url.username || url.password) {
      return { error: 'evidence_refs must not contain credentials' };
    }
    refs.push(url.toString());
  }
  return { value: refs };
}

/** Validate a farmer project submission. */
function validateProjectSubmission(body) {
  if (!isPlainObject(body)) {
    return { error: 'Request body must be an object', code: 'validation_error' };
  }

  const name = validateText(body.name, { field: 'name', min: 3, max: 120 });
  if (name.error) return { error: name.error, code: 'validation_error' };

  const description = validateText(body.description, { field: 'description', min: 20, max: 2000 });
  if (description.error) return { error: description.error, code: 'validation_error' };

  const methodology = validateText(body.methodology, { field: 'methodology', min: 3, max: 80 });
  if (methodology.error) return { error: methodology.error, code: 'validation_error' };

  const location = validateText(body.location, { field: 'location', max: 200 });
  if (location.error) return { error: location.error, code: 'validation_error' };

  const evidence = validateEvidenceRefs(body.evidence_refs);
  if (evidence.error) return { error: evidence.error, code: 'invalid_evidence_refs' };

  let estimatedKgCo2 = null;
  if (body.estimated_kg_co2 !== undefined && body.estimated_kg_co2 !== null && body.estimated_kg_co2 !== '') {
    estimatedKgCo2 = Number(body.estimated_kg_co2);
    if (!Number.isFinite(estimatedKgCo2) || estimatedKgCo2 <= 0 || estimatedKgCo2 > 1_000_000_000) {
      return {
        error: 'estimated_kg_co2 must be greater than 0 and at most 1000000000',
        code: 'validation_error',
      };
    }
  }

  if (!name.value || !description.value || !methodology.value) {
    return { error: 'name, description, and methodology are required', code: 'validation_error' };
  }

  return {
    value: {
      name: name.value,
      description: description.value,
      methodology: methodology.value,
      location: location.value,
      estimated_kg_co2: estimatedKgCo2,
      evidence_refs: JSON.stringify(evidence.value),
    },
  };
}

/** Validate an administrator review decision. */
function validateReviewDecision(body) {
  if (!isPlainObject(body)) {
    return { error: 'Request body must be an object', code: 'validation_error' };
  }
  const decision = body.decision;
  if (!Object.prototype.hasOwnProperty.call(REVIEW_DECISIONS, decision)) {
    return {
      error: `decision must be one of: ${Object.keys(REVIEW_DECISIONS).join(', ')}`,
      code: 'validation_error',
    };
  }

  const rationale = validateText(body.buyer_visible_rationale, {
    field: 'buyer_visible_rationale',
    max: 1000,
  });
  if (rationale.error) return { error: rationale.error, code: 'validation_error' };

  const notes = validateText(body.private_notes, { field: 'private_notes', max: 2000 });
  if (notes.error) return { error: notes.error, code: 'validation_error' };

  if (DECISIONS_REQUIRING_RATIONALE.has(decision) && !rationale.value) {
    return {
      error: 'buyer_visible_rationale is required for this decision',
      code: 'validation_error',
    };
  }

  return {
    value: {
      decision,
      newStatus: REVIEW_DECISIONS[decision],
      buyerVisibleRationale: rationale.value,
      privateNotes: notes.value,
    },
  };
}

function parseEvidenceRefs(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Buyer-visible project view. Reviewer notes, reviewer identity, and the
 * private evidence references are intentionally omitted.
 */
function toPublicProject(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    location: row.location,
    methodology: row.methodology,
    estimatedKgCo2: row.estimated_kg_co2 === null ? null : Number(row.estimated_kg_co2),
    status: row.status,
    buyerVisibleRationale: row.buyer_visible_rationale || null,
    reviewedAt: row.reviewed_at || null,
    evidenceCount: parseEvidenceRefs(row.evidence_refs).length,
  };
}

/** The project currently linked to a listing, if any. */
async function getProjectForProduct(db, productId) {
  if (!productId) return null;
  const { rows } = await db.query(
    `SELECT id, status, name FROM carbon_projects
      WHERE product_id = $1
      ORDER BY id DESC LIMIT 1`,
    [productId],
  );
  return rows[0] || null;
}

function projectCanAcceptOffsets(project) {
  return !project || project.status === 'approved';
}

module.exports = {
  PROJECT_STATUSES,
  REVIEW_DECISIONS,
  DECISIONS_REQUIRING_RATIONALE,
  validateProjectSubmission,
  validateReviewDecision,
  parseEvidenceRefs,
  toPublicProject,
  getProjectForProduct,
  projectCanAcceptOffsets,
};

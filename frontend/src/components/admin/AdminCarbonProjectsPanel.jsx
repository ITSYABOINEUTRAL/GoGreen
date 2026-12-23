import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';

const STATUS_FILTERS = ['', 'submitted', 'changes_requested', 'approved', 'suspended', 'rejected'];
const DECISIONS = [
  ['approve', 'Approve'],
  ['request_changes', 'Request changes'],
  ['suspend', 'Suspend'],
  ['reject', 'Reject'],
];
const RATIONALE_REQUIRED = new Set(['request_changes', 'suspend', 'reject']);

const s = {
  card: { background: '#fff', borderRadius: 12, padding: 24, boxShadow: '0 1px 8px #0001', marginTop: 32 },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 14 },
  th: { textAlign: 'left', padding: '10px 12px', borderBottom: '2px solid #eee', color: '#555', fontWeight: 600 },
  td: { padding: '10px 12px', borderBottom: '1px solid #f0f0f0', verticalAlign: 'top' },
  input: { width: '100%', padding: '8px 10px', border: '1px solid #ddd', borderRadius: 8, fontSize: 14, boxSizing: 'border-box' },
};

function statusColor(status) {
  if (status === 'approved') return '#2d6a4f';
  if (status === 'suspended' || status === 'rejected') return '#c0392b';
  if (status === 'changes_requested') return '#92400e';
  return '#555';
}

/**
 * Administrator review queue for carbon offset projects. Reviewers can inspect
 * public details, evidence references, and the decision history before they
 * approve, request changes, suspend, or reject a project.
 */
export default function AdminCarbonProjectsPanel() {
  const [status, setStatus] = useState('');
  const [projects, setProjects] = useState([]);
  const [selected, setSelected] = useState(null);
  const [decision, setDecision] = useState('approve');
  const [rationale, setRationale] = useState('');
  const [privateNotes, setPrivateNotes] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.adminGetCarbonProjects(status || undefined);
      setProjects(res.data ?? res);
    } catch (e) {
      setError(e.message || 'Could not load carbon projects.');
    }
  }, [status]);

  useEffect(() => {
    load();
  }, [load]);

  async function openProject(project) {
    setError('');
    setMessage('');
    try {
      const res = await api.adminGetCarbonProject(project.id);
      setSelected(res.data ?? res);
      setDecision('approve');
      setRationale('');
      setPrivateNotes('');
    } catch (e) {
      setError(e.message || 'Could not load project details.');
    }
  }

  async function submitReview(e) {
    e.preventDefault();
    if (RATIONALE_REQUIRED.has(decision) && !rationale.trim()) {
      setError('A buyer-visible rationale is required for this decision.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.adminReviewCarbonProject(selected.id, {
        decision,
        buyer_visible_rationale: rationale.trim() || null,
        private_notes: privateNotes.trim() || null,
      });
      setMessage('Review decision recorded.');
      await openProject(selected);
      await load();
    } catch (e) {
      setError(e.message || 'Could not record the review decision.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={s.card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ marginBottom: 16, color: '#333' }}>Carbon offset projects</h3>
        <label style={{ fontSize: 13, color: '#555' }}>
          Status{' '}
          <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ padding: 6 }}>
            {STATUS_FILTERS.map((value) => (
              <option key={value || 'all'} value={value}>{value || 'All'}</option>
            ))}
          </select>
        </label>
      </div>

      {error && <div role="alert" style={{ color: '#c0392b', fontSize: 13, marginBottom: 10 }}>{error}</div>}
      {message && <div role="status" style={{ color: '#2d6a4f', fontSize: 13, marginBottom: 10 }}>{message}</div>}

      {projects.length === 0 ? (
        <p style={{ color: '#666', fontSize: 14 }}>No carbon projects match this filter.</p>
      ) : (
        <table style={s.table}>
          <thead>
            <tr>
              <th style={s.th}>ID</th>
              <th style={s.th}>Project</th>
              <th style={s.th}>Farmer</th>
              <th style={s.th}>Listing</th>
              <th style={s.th}>Status</th>
              <th style={s.th}>Evidence</th>
              <th style={s.th} />
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => (
              <tr key={project.id}>
                <td style={s.td}>{project.id}</td>
                <td style={s.td}>{project.name}</td>
                <td style={s.td}>{project.farmer_name || project.farmer_id}</td>
                <td style={s.td}>{project.product_name || '—'}</td>
                <td style={{ ...s.td, color: statusColor(project.status), fontWeight: 600 }}>{project.status}</td>
                <td style={s.td}>{(project.evidenceRefs || []).length} reference(s)</td>
                <td style={s.td}>
                  <button
                    type="button"
                    onClick={() => openProject(project)}
                    style={{ padding: '5px 12px', borderRadius: 6, border: '1px solid #ddd', background: '#fff', cursor: 'pointer' }}
                  >
                    Review
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {selected && (
        <div style={{ marginTop: 20, borderTop: '1px solid #eee', paddingTop: 16 }}>
          <h4 style={{ marginBottom: 8, color: '#2d6a4f' }}>
            Project #{selected.id}: {selected.name}
          </h4>
          <div style={{ fontSize: 13, color: '#444', marginBottom: 6 }}>
            <strong>Status:</strong> {selected.status} · <strong>Methodology:</strong> {selected.methodology}
            {selected.estimated_kg_co2 != null && ` · ${selected.estimated_kg_co2} kg CO2e`}
          </div>
          <p style={{ fontSize: 13, color: '#444', whiteSpace: 'pre-wrap' }}>{selected.description}</p>
          {selected.location && <div style={{ fontSize: 13, color: '#555' }}>Location: {selected.location}</div>}
          <div style={{ fontSize: 13, color: '#555', marginTop: 10 }}>
            <strong>Evidence references (reviewer only)</strong>
            {(selected.evidenceRefs || []).length === 0 ? (
              <div style={{ color: '#92400e' }}>No evidence attached.</div>
            ) : (
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {selected.evidenceRefs.map((ref) => (
                  <li key={ref} style={{ wordBreak: 'break-all' }}>
                    <a href={ref} target="_blank" rel="noopener noreferrer">{ref}</a>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {selected.buyer_visible_rationale && (
            <div style={{ fontSize: 13, color: '#555', marginTop: 8 }}>
              <strong>Buyer-visible rationale:</strong> {selected.buyer_visible_rationale}
            </div>
          )}
          {selected.private_review_notes && (
            <div style={{ fontSize: 13, color: '#555', marginTop: 8 }}>
              <strong>Private reviewer notes:</strong> {selected.private_review_notes}
            </div>
          )}

          {(selected.reviews || []).length > 0 && (
            <div style={{ marginTop: 12 }}>
              <strong style={{ fontSize: 13 }}>Decision history</strong>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13, color: '#555' }}>
                {selected.reviews.map((review) => (
                  <li key={review.id}>
                    {new Date(review.created_at).toLocaleString()} · {review.reviewer_name || `admin #${review.reviewer_id}`} ·{' '}
                    {review.decision} → {review.new_status}
                    {review.buyer_visible_rationale ? ` — ${review.buyer_visible_rationale}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form onSubmit={submitReview} style={{ marginTop: 16 }}>
            <label style={{ display: 'block', fontSize: 13, color: '#555', marginBottom: 4 }}>Decision</label>
            <select value={decision} onChange={(e) => setDecision(e.target.value)} style={{ ...s.input, marginBottom: 10 }}>
              {DECISIONS.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>

            <label style={{ display: 'block', fontSize: 13, color: '#555', marginBottom: 4 }}>
              Buyer-visible rationale {RATIONALE_REQUIRED.has(decision) ? '(required)' : '(optional)'}
            </label>
            <textarea
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              maxLength={1000}
              rows={3}
              style={{ ...s.input, marginBottom: 10, resize: 'vertical' }}
            />

            <label style={{ display: 'block', fontSize: 13, color: '#555', marginBottom: 4 }}>
              Private reviewer notes (not shown to buyers)
            </label>
            <textarea
              value={privateNotes}
              onChange={(e) => setPrivateNotes(e.target.value)}
              maxLength={2000}
              rows={3}
              style={{ ...s.input, marginBottom: 10, resize: 'vertical' }}
            />

            <button
              type="submit"
              disabled={busy}
              style={{
                padding: '8px 16px',
                borderRadius: 8,
                border: 'none',
                background: busy ? '#ccc' : '#2d6a4f',
                color: '#fff',
                fontWeight: 600,
                cursor: busy ? 'not-allowed' : 'pointer',
              }}
            >
              {busy ? 'Recording…' : 'Record decision'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { api } from '../api/client';

const PRODUCTION_METHODS = [
  ['open_field', 'Open field'],
  ['greenhouse', 'Greenhouse'],
  ['hydroponic', 'Hydroponic'],
  ['regenerative', 'Regenerative'],
  ['organic', 'Organic'],
];

const PACKAGING_TYPES = [
  ['none', 'No packaging'],
  ['compostable', 'Compostable'],
  ['paper', 'Paper'],
  ['recycled_plastic', 'Recycled plastic'],
  ['plastic', 'Plastic'],
];

const emptyForm = {
  production_method: '',
  packaging: '',
  transport_distance_km: '',
  evidence_url: '',
  declined: false,
};

/**
 * Farmer form for optional production inputs. Values stay out of published
 * estimates until an administrator verifies them.
 */
export default function CarbonInputsEditor({ productId = null, onSaved }) {
  const [form, setForm] = useState(emptyForm);
  const [record, setRecord] = useState(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .getCarbonInputs()
      .then((res) => {
        if (!active) return;
        const rows = res.data ?? res;
        const match = (rows || []).find((row) =>
          productId ? Number(row.product_id) === Number(productId) : row.product_id == null,
        );
        setRecord(match || null);
        if (match) {
          setForm({
            production_method: match.production_method || '',
            packaging: match.packaging || '',
            transport_distance_km:
              match.transport_distance_km === null || match.transport_distance_km === undefined
                ? ''
                : String(match.transport_distance_km),
            evidence_url: match.evidence_url || '',
            declined: Boolean(match.declined),
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [productId]);

  function update(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function submit(e) {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');
    try {
      const body = {
        product_id: productId ?? undefined,
        declined: form.declined,
        production_method: form.declined ? null : form.production_method || null,
        packaging: form.declined ? null : form.packaging || null,
        transport_distance_km:
          form.declined || form.transport_distance_km === ''
            ? null
            : Number(form.transport_distance_km),
        evidence_url: form.declined ? null : form.evidence_url || null,
      };
      const res = await api.saveCarbonInputs(body);
      const saved = res.data ?? res;
      setRecord(saved);
      setMessage('Saved. An administrator will review these values.');
      onSaved?.(saved);
    } catch (e) {
      setError(e.message || 'Could not save the production inputs.');
    } finally {
      setLoading(false);
    }
  }

  const status = record?.review_status;

  return (
    <form onSubmit={submit} style={{ marginTop: 12, padding: 14, background: '#f8fdf9', borderRadius: 8 }}>
      <div style={{ fontWeight: 700, color: '#2d6a4f', marginBottom: 8 }}>
        {productId ? 'Carbon inputs for this listing' : 'Farm carbon inputs'}
      </div>
      {status && (
        <div style={{ fontSize: 12, marginBottom: 8, color: status === 'verified' ? '#2d6a4f' : '#666' }}>
          Review status: <strong>{status}</strong>
          {record?.review_note ? ` — ${record.review_note}` : ''}
        </div>
      )}

      <label style={{ display: 'block', fontSize: 13, marginBottom: 8 }}>
        <input
          type="checkbox"
          checked={form.declined}
          onChange={(e) => update('declined', e.target.checked)}
        />{' '}
        I decline to supply farm-specific values (use published defaults)
      </label>

      {!form.declined && (
        <>
          <label style={{ display: 'block', fontSize: 13, marginBottom: 4 }}>Production method</label>
          <select
            value={form.production_method}
            onChange={(e) => update('production_method', e.target.value)}
            style={{ width: '100%', padding: 8, marginBottom: 8 }}
          >
            <option value="">Not supplied</option>
            {PRODUCTION_METHODS.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>

          <label style={{ display: 'block', fontSize: 13, marginBottom: 4 }}>Packaging</label>
          <select
            value={form.packaging}
            onChange={(e) => update('packaging', e.target.value)}
            style={{ width: '100%', padding: 8, marginBottom: 8 }}
          >
            <option value="">Not supplied</option>
            {PACKAGING_TYPES.map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>

          <label style={{ display: 'block', fontSize: 13, marginBottom: 4 }}>
            Transport distance (0–20000 km)
          </label>
          <input
            type="number"
            min="0"
            max="20000"
            step="1"
            value={form.transport_distance_km}
            onChange={(e) => update('transport_distance_km', e.target.value)}
            style={{ width: '100%', padding: 8, marginBottom: 8, boxSizing: 'border-box' }}
          />

          <label style={{ display: 'block', fontSize: 13, marginBottom: 4 }}>Evidence URL (https)</label>
          <input
            type="url"
            value={form.evidence_url}
            onChange={(e) => update('evidence_url', e.target.value)}
            placeholder="https://example.com/evidence"
            style={{ width: '100%', padding: 8, marginBottom: 8, boxSizing: 'border-box' }}
          />
        </>
      )}

      {error && <div style={{ color: '#c0392b', fontSize: 13, marginBottom: 8 }}>{error}</div>}
      {message && <div style={{ color: '#2d6a4f', fontSize: 13, marginBottom: 8 }}>{message}</div>}

      <button
        type="submit"
        disabled={loading}
        style={{
          padding: '8px 16px',
          borderRadius: 8,
          border: 'none',
          background: loading ? '#ccc' : '#2d6a4f',
          color: '#fff',
          fontWeight: 600,
          cursor: loading ? 'not-allowed' : 'pointer',
        }}
      >
        {loading ? 'Saving…' : 'Submit for review'}
      </button>
    </form>
  );
}

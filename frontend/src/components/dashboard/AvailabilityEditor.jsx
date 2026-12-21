import React, { useState } from 'react';
import { api } from '../../api/client';
import { availabilityState } from '../../utils/availability';

/**
 * Set or clear the availability window of each listing. Dates are validated
 * on the server (the window must end in the future and open before it ends),
 * and orders are refused outside the window unless the listing is a pre-order.
 */

const s = {
  card: { background: '#fff', borderRadius: 12, padding: 24, boxShadow: '0 1px 8px #0001', marginBottom: 24 },
  input: { padding: '6px 8px', border: '1px solid #ddd', borderRadius: 8, fontSize: 14, minHeight: 36 },
  btn: { background: '#2d6a4f', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 14px', cursor: 'pointer', fontWeight: 600, minHeight: 36 },
  msg: { padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 14 },
  th: { textAlign: 'left', padding: '6px 8px', color: '#555' },
  td: { padding: '6px 8px' },
};

/** Value for a datetime-local input from a stored timestamp. */
export function toInputValue(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Returns { body } for PATCH /products/:id or { error }. */
export function buildWindowPatch(from, until, now = Date.now()) {
  const f = from ? new Date(from).getTime() : null;
  const u = until ? new Date(until).getTime() : null;
  if ((from && Number.isNaN(f)) || (until && Number.isNaN(u))) return { error: 'Enter valid dates.' };
  if (u !== null && u <= now) return { error: 'The end date must be in the future.' };
  if (f !== null && u !== null && f >= u) return { error: 'The window must open before it ends.' };
  return { body: { available_from: from ? new Date(from).toISOString() : null, available_until: until ? new Date(until).toISOString() : null } };
}

export default function AvailabilityEditor({ products = [], onUpdated }) {
  const [drafts, setDrafts] = useState({});
  const [msg, setMsg] = useState(null);

  const field = (p, key) => (drafts[p.id]?.[key] !== undefined ? drafts[p.id][key] : toInputValue(p[key]));
  const set = (p, key, value) => setDrafts((prev) => ({ ...prev, [p.id]: { ...prev[p.id], [key]: value } }));

  async function save(p) {
    setMsg(null);
    const built = buildWindowPatch(field(p, 'available_from'), field(p, 'available_until'));
    if (built.error) return setMsg({ type: 'err', text: `${p.name}: ${built.error}` });
    try {
      await api.updateProduct(p.id, built.body);
      setDrafts((prev) => ({ ...prev, [p.id]: undefined }));
      setMsg({ type: 'ok', text: `Availability saved for ${p.name}.` });
      onUpdated?.();
    } catch (e) {
      setMsg({ type: 'err', text: e.message || 'Could not save the dates' });
    }
  }

  return (
    <div style={s.card}>
      <h3 style={{ marginBottom: 6, color: '#333' }}>🗓 Availability dates</h3>
      <p style={{ fontSize: 13, color: '#666', marginTop: 0 }}>
        Buyers see whether a listing is upcoming, available or ended. Orders are refused outside the window unless the listing is a pre-order. Leave both blank for a listing that is always available.
      </p>
      {msg && (
        <div style={{ ...s.msg, background: msg.type === 'ok' ? '#d8f3dc' : '#fee', color: msg.type === 'ok' ? '#2d6a4f' : '#c0392b' }} role="status">{msg.text}</div>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #eee' }}>
            <th style={s.th}>Listing</th><th style={s.th}>State</th><th style={s.th}>Opens</th><th style={s.th}>Ends</th><th style={s.th} />
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
              <td style={s.td}>{p.name}</td>
              <td style={s.td}>{availabilityState(p)}</td>
              <td style={s.td}>
                <input style={s.input} type="datetime-local" aria-label={`Opens for ${p.name}`} value={field(p, 'available_from')} onChange={(e) => set(p, 'available_from', e.target.value)} />
              </td>
              <td style={s.td}>
                <input style={s.input} type="datetime-local" aria-label={`Ends for ${p.name}`} value={field(p, 'available_until')} onChange={(e) => set(p, 'available_until', e.target.value)} />
              </td>
              <td style={s.td}><button style={s.btn} onClick={() => save(p)}>Save</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

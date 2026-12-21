import React, { useState } from 'react';
import { api } from '../../api/client';

/**
 * Builds the request for POST /products/bulk-edit from the panel state.
 * Returns { payload } or { error }.
 */
export function buildBulkEditPayload({ ids, stockMode, stockValue, status }) {
  if (!ids.length) return { error: 'Select at least one listing.' };
  const payload = { ids };
  if (stockMode !== 'none') {
    const value = Number(stockValue);
    if (stockValue === '' || !Number.isInteger(value)) return { error: 'Enter stock as a whole number.' };
    if (stockMode === 'set' && value < 0) return { error: 'Stock cannot be negative.' };
    if (stockMode === 'adjust' && value === 0) return { error: 'Enter a non-zero adjustment.' };
    payload.stock = { mode: stockMode, value };
  }
  if (status !== 'none') payload.status = status;
  if (!payload.stock && !payload.status) return { error: 'Choose a stock change, a status change, or both.' };
  return { payload };
}

const s = {
  card: { background: '#fff', borderRadius: 12, padding: 24, boxShadow: '0 1px 8px #0001', marginBottom: 24 },
  input: { padding: '8px 10px', border: '1px solid #ddd', borderRadius: 8, fontSize: 15, minHeight: 40 },
  btn: { background: '#2d6a4f', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 20px', cursor: 'pointer', fontWeight: 600, minHeight: 44 },
  ghost: { background: '#fff', color: '#2d6a4f', border: '1px solid #2d6a4f', borderRadius: 8, padding: '10px 20px', cursor: 'pointer', fontWeight: 600, minHeight: 44 },
  msg: { padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 14 },
  th: { textAlign: 'left', padding: '6px 8px', color: '#555' },
  td: { padding: '6px 8px' },
};

function describe(state) {
  if (!state) return '—';
  return `${state.quantity} · ${state.status}`;
}

/**
 * Select several listings, choose a stock and/or status change, review the
 * server's per-listing summary, then confirm. Nothing is written until the
 * farmer confirms: the review step is a dry run of the same endpoint.
 */
export default function BulkEditPanel({ products = [], onUpdated }) {
  const [selected, setSelected] = useState({});
  const [stockMode, setStockMode] = useState('none');
  const [stockValue, setStockValue] = useState('');
  const [status, setStatus] = useState('none');
  const [review, setReview] = useState(null);
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  const ids = products.filter((p) => selected[p.id]).map((p) => p.id);
  const names = new Map(products.map((p) => [p.id, p.name]));

  function reset() {
    setReview(null);
  }

  async function runReview() {
    setMsg(null);
    const built = buildBulkEditPayload({ ids, stockMode, stockValue, status });
    if (built.error) return setMsg({ type: 'err', text: built.error });
    setBusy(true);
    try {
      const res = await api.bulkEditListings({ ...built.payload, dry_run: true });
      setReview({ payload: built.payload, ...res.data });
    } catch (e) {
      setMsg({ type: 'err', text: e.message || 'Could not check the changes' });
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!review) return;
    setBusy(true);
    try {
      const res = await api.bulkEditListings(review.payload);
      const { applied, rejected } = res.data;
      setMsg({
        type: rejected ? 'err' : 'ok',
        text: `Updated ${applied} listing(s)${rejected ? `; ${rejected} not changed (see below)` : ''}.`,
      });
      setReview({ ...review, ...res.data, done: true });
      setSelected({});
      onUpdated?.();
    } catch (e) {
      setMsg({ type: 'err', text: e.message || 'Bulk edit failed' });
    } finally {
      setBusy(false);
    }
  }

  const okCount = review ? review.rows.filter((r) => r.result === 'ok').length : 0;

  return (
    <div style={s.card}>
      <h3 style={{ marginBottom: 12, color: '#333' }}>📦 Bulk edit stock and status</h3>
      {msg && (
        <div style={{ ...s.msg, background: msg.type === 'ok' ? '#d8f3dc' : '#fee', color: msg.type === 'ok' ? '#2d6a4f' : '#c0392b' }} role="status">
          {msg.text}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 12 }}>
        <label>
          Stock{' '}
          <select style={s.input} value={stockMode} onChange={(e) => { setStockMode(e.target.value); reset(); }} aria-label="Stock change">
            <option value="none">No change</option>
            <option value="set">Set to</option>
            <option value="adjust">Add / remove</option>
          </select>
        </label>
        {stockMode !== 'none' && (
          <input
            style={{ ...s.input, width: 110 }}
            type="number"
            step="1"
            value={stockValue}
            placeholder={stockMode === 'set' ? 'e.g. 40' : 'e.g. -5'}
            onChange={(e) => { setStockValue(e.target.value); reset(); }}
            aria-label="Stock value"
          />
        )}
        <label>
          Status{' '}
          <select style={s.input} value={status} onChange={(e) => { setStatus(e.target.value); reset(); }} aria-label="Status change">
            <option value="none">No change</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
          </select>
        </label>
      </div>

      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, marginBottom: 12 }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #eee' }}>
            <th style={s.th}>
              <input
                type="checkbox"
                aria-label="Select all listings"
                checked={products.length > 0 && ids.length === products.length}
                onChange={(e) => { setSelected(e.target.checked ? Object.fromEntries(products.map((p) => [p.id, true])) : {}); reset(); }}
              />
            </th>
            <th style={s.th}>Listing</th>
            <th style={s.th}>Stock</th>
            <th style={s.th}>Status</th>
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
              <td style={s.td}>
                <input
                  type="checkbox"
                  aria-label={`Select ${p.name}`}
                  checked={!!selected[p.id]}
                  onChange={(e) => { setSelected((prev) => ({ ...prev, [p.id]: e.target.checked })); reset(); }}
                />
              </td>
              <td style={s.td}>{p.name}</td>
              <td style={s.td}>{p.quantity}</td>
              <td style={s.td}>{p.active === false || p.active === 0 ? 'paused' : 'active'}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {!review && (
        <button style={s.btn} onClick={runReview} disabled={busy || ids.length === 0}>
          Review changes ({ids.length})
        </button>
      )}

      {review && (
        <div aria-label="Bulk edit summary">
          <h4 style={{ margin: '8px 0' }}>{review.done ? 'Result' : 'Review before saving'}</h4>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, marginBottom: 12 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #eee' }}>
                <th style={s.th}>Listing</th>
                <th style={s.th}>Now</th>
                <th style={s.th}>After</th>
                <th style={s.th}>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {review.rows.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                  <td style={s.td}>{r.name || names.get(r.id) || `#${r.id}`}</td>
                  <td style={s.td}>{describe(r.before)}</td>
                  <td style={s.td}>{r.result === 'ok' ? describe(r.after) : '—'}</td>
                  <td style={{ ...s.td, color: r.result === 'ok' ? '#2d6a4f' : '#c0392b' }}>
                    {r.result === 'ok' ? (review.done ? 'Saved' : 'Will change') : `Not changed: ${r.reason}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!review.done && (
            <div style={{ display: 'flex', gap: 10 }}>
              <button style={s.btn} onClick={confirm} disabled={busy || okCount === 0}>
                Confirm and save {okCount} listing(s)
              </button>
              <button style={s.ghost} onClick={reset} disabled={busy}>Cancel</button>
            </div>
          )}
          {review.done && <button style={s.ghost} onClick={reset}>Close</button>}
        </div>
      )}
    </div>
  );
}

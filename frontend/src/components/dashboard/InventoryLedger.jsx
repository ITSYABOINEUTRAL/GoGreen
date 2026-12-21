import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../../api/client';

const s = {
  card: { background: '#fff', borderRadius: 12, padding: 24, boxShadow: '0 1px 8px #0001', marginBottom: 24 },
  input: { padding: '8px 10px', border: '1px solid #ddd', borderRadius: 8, fontSize: 15, minHeight: 40 },
  btn: { background: '#2d6a4f', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 16px', cursor: 'pointer', fontWeight: 600, minHeight: 40 },
  msg: { padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 14 },
  th: { textAlign: 'left', padding: '6px 8px', color: '#555' },
  td: { padding: '6px 8px' },
};

/** Inventory adjustment ledger: record a manual correction and browse the history. */
export default function InventoryLedger({ products = [], onUpdated }) {
  const [productId, setProductId] = useState('');
  const [delta, setDelta] = useState('');
  const [reason, setReason] = useState('');
  const [page, setPage] = useState(1);
  const [history, setHistory] = useState(null);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async (id, p) => {
    if (!id) return setHistory(null);
    try {
      setHistory(await api.getInventoryAdjustments(id, p));
    } catch (e) {
      setMsg({ type: 'err', text: e.message });
    }
  }, []);

  useEffect(() => { load(productId, page); }, [productId, page, load]);

  async function submit() {
    setMsg(null);
    const n = Number(delta);
    if (!productId) return setMsg({ type: 'err', text: 'Choose a listing.' });
    if (!Number.isInteger(n) || n === 0) return setMsg({ type: 'err', text: 'Enter a non-zero whole number (negative removes stock).' });
    if (!reason.trim()) return setMsg({ type: 'err', text: 'A reason is required.' });
    try {
      await api.adjustStock(productId, { delta: n, reason: reason.trim() });
      setDelta(''); setReason(''); setPage(1);
      setMsg({ type: 'ok', text: 'Adjustment recorded.' });
      await load(productId, 1);
      onUpdated?.();
    } catch (e) {
      setMsg({ type: 'err', text: e.message });
    }
  }

  return (
    <div style={s.card}>
      <h3 style={{ marginBottom: 12, color: '#333' }}>📒 Inventory ledger</h3>
      {msg && <div style={{ ...s.msg, background: msg.type === 'ok' ? '#d8f3dc' : '#fee', color: msg.type === 'ok' ? '#2d6a4f' : '#c0392b' }} role="status">{msg.text}</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
        <select style={s.input} value={productId} onChange={(e) => { setProductId(e.target.value); setPage(1); }} aria-label="Listing">
          <option value="">Choose a listing</option>
          {products.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.quantity})</option>)}
        </select>
        <input style={{ ...s.input, width: 100 }} type="number" step="1" placeholder="+/- units" value={delta} onChange={(e) => setDelta(e.target.value)} aria-label="Change in units" />
        <input style={{ ...s.input, flex: 1, minWidth: 160 }} placeholder="Reason (spoilage, recount, ...)" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
        <button style={s.btn} onClick={submit}>Record</button>
      </div>
      {history && (
        <>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead><tr style={{ borderBottom: '2px solid #eee' }}>
              <th style={s.th}>When</th><th style={s.th}>Change</th><th style={s.th}>Stock after</th><th style={s.th}>Reason</th>
            </tr></thead>
            <tbody>
              {history.data.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                  <td style={s.td}>{new Date(r.created_at).toLocaleString()}</td>
                  <td style={{ ...s.td, color: r.delta < 0 ? '#c0392b' : '#2d6a4f' }}>{r.delta > 0 ? `+${r.delta}` : r.delta}</td>
                  <td style={s.td}>{r.quantity_after}</td>
                  <td style={s.td}>{r.reason}{r.source === 'manual' ? ' (manual)' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10 }}>
            <button style={s.btn} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span style={{ fontSize: 13 }}>Page {history.page} of {Math.max(1, history.totalPages)}</span>
            <button style={s.btn} disabled={page >= history.totalPages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        </>
      )}
    </div>
  );
}

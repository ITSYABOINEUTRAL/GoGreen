import React, { useEffect, useState, useCallback } from 'react';
import { api } from '../../api/client';

/**
 * Link harvest batches to the listings they supply.
 *
 * A farmer records how many units a batch yielded, then sets aside units of it
 * for a listing. The listing's remaining sellable quantity is derived from its
 * allocations; units already sold stay on the allocation for traceability.
 */

const s = {
  card: { background: '#fff', borderRadius: 12, padding: 24, boxShadow: '0 1px 8px #0001', marginBottom: 24 },
  input: { padding: '8px 10px', border: '1px solid #ddd', borderRadius: 8, fontSize: 15, minHeight: 40 },
  btn: { background: '#2d6a4f', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 16px', cursor: 'pointer', fontWeight: 600, minHeight: 40 },
  ghost: { background: '#fff', color: '#c0392b', border: '1px solid #c0392b', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', minHeight: 36 },
  msg: { padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 14 },
  th: { textAlign: 'left', padding: '6px 8px', color: '#555' },
  td: { padding: '6px 8px' },
};

export function batchUnallocated(batch) {
  if (batch.quantity === null || batch.quantity === undefined) return null;
  return Number(batch.quantity) - Number(batch.allocated_quantity || 0);
}

export default function BatchAllocationPanel({ products = [], harvestBatches = [], onChanged }) {
  const [productId, setProductId] = useState('');
  const [batchId, setBatchId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [summary, setSummary] = useState(null);
  const [msg, setMsg] = useState(null);
  const [batchQty, setBatchQty] = useState({});

  const load = useCallback(async (id) => {
    if (!id) return setSummary(null);
    try {
      const res = await api.getBatchAllocations(id);
      setSummary(res.data);
    } catch (e) {
      setMsg({ type: 'err', text: e.message || 'Could not load allocations' });
    }
  }, []);

  useEffect(() => { load(productId); }, [productId, load]);

  const batch = harvestBatches.find((b) => String(b.id) === String(batchId));
  const free = batch ? batchUnallocated(batch) : null;

  async function allocate() {
    setMsg(null);
    const n = Number(quantity);
    if (!productId || !batchId) return setMsg({ type: 'err', text: 'Choose a listing and a batch.' });
    if (!Number.isInteger(n) || n < 1) return setMsg({ type: 'err', text: 'Enter a positive whole number of units.' });
    try {
      const res = await api.setBatchAllocation({ product_id: Number(productId), batch_id: Number(batchId), quantity: n });
      setSummary((prev) => ({ ...(prev || {}), sellable_quantity: res.data.sellable_quantity, allocations: res.data.allocations }));
      setMsg({ type: 'ok', text: 'Allocation saved.' });
      setQuantity('');
      onChanged?.();
    } catch (e) {
      setMsg({ type: 'err', text: e.message });
    }
  }

  async function release(row) {
    setMsg(null);
    try {
      const res = await api.releaseBatchAllocation(Number(productId), row.batch_id);
      setSummary((prev) => ({ ...(prev || {}), sellable_quantity: res.data.sellable_quantity, allocations: res.data.allocations }));
      setMsg({ type: 'ok', text: 'Unsold units released.' });
      onChanged?.();
    } catch (e) {
      setMsg({ type: 'err', text: e.message });
    }
  }

  async function saveBatchQuantity(b) {
    setMsg(null);
    const n = Number(batchQty[b.id]);
    if (!Number.isInteger(n) || n < 0) return setMsg({ type: 'err', text: 'Enter the batch quantity as a whole number.' });
    try {
      await api.setBatchQuantity(b.id, n);
      setBatchQty((prev) => ({ ...prev, [b.id]: '' }));
      setMsg({ type: 'ok', text: `Batch ${b.batch_code} quantity saved.` });
      onChanged?.();
    } catch (e) {
      setMsg({ type: 'err', text: e.message });
    }
  }

  return (
    <div style={s.card}>
      <h3 style={{ marginBottom: 12, color: '#333' }}>🌾 Harvest batches and listings</h3>
      {msg && (
        <div style={{ ...s.msg, background: msg.type === 'ok' ? '#d8f3dc' : '#fee', color: msg.type === 'ok' ? '#2d6a4f' : '#c0392b' }} role="status">{msg.text}</div>
      )}

      <h4 style={{ margin: '4px 0' }}>Batch quantities</h4>
      {harvestBatches.length === 0 && <p style={{ color: '#666', fontSize: 14 }}>No batches yet. Create one in the product form.</p>}
      {harvestBatches.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14, marginBottom: 16 }}>
          <thead>
            <tr style={{ borderBottom: '2px solid #eee' }}>
              <th style={s.th}>Batch</th><th style={s.th}>Harvested</th><th style={s.th}>Unallocated</th><th style={s.th}>Set quantity</th>
            </tr>
          </thead>
          <tbody>
            {harvestBatches.map((b) => (
              <tr key={b.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                <td style={s.td}>{b.batch_code} <span style={{ color: '#666' }}>({b.harvest_date})</span></td>
                <td style={s.td}>{b.quantity ?? 'not set'}</td>
                <td style={s.td}>{batchUnallocated(b) ?? '—'}</td>
                <td style={s.td}>
                  <input
                    style={{ ...s.input, width: 90 }} type="number" min="0" step="1"
                    aria-label={`Quantity for batch ${b.batch_code}`}
                    value={batchQty[b.id] ?? ''}
                    onChange={(e) => setBatchQty((prev) => ({ ...prev, [b.id]: e.target.value }))}
                  />{' '}
                  <button style={s.btn} onClick={() => saveBatchQuantity(b)}>Save</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h4 style={{ margin: '4px 0' }}>Supply a listing</h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 12 }}>
        <select style={s.input} value={productId} onChange={(e) => setProductId(e.target.value)} aria-label="Listing">
          <option value="">Choose a listing</option>
          {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select style={s.input} value={batchId} onChange={(e) => setBatchId(e.target.value)} aria-label="Harvest batch">
          <option value="">Choose a batch</option>
          {harvestBatches.filter((b) => b.quantity !== null && b.quantity !== undefined).map((b) => (
            <option key={b.id} value={b.id}>{b.batch_code} — {batchUnallocated(b)} free</option>
          ))}
        </select>
        <input style={{ ...s.input, width: 110 }} type="number" min="1" step="1" placeholder="Units" value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-label="Units to allocate" />
        <button style={s.btn} onClick={allocate}>Allocate</button>
        {free !== null && <span style={{ fontSize: 13, color: '#666' }}>{free} unit(s) of this batch are unallocated</span>}
      </div>

      {summary && (
        <div>
          <div style={{ fontSize: 14, marginBottom: 6 }}>
            Sellable from batches:{' '}
            <strong>{summary.sellable_quantity === null || summary.sellable_quantity === undefined ? 'no batches linked' : summary.sellable_quantity}</strong>
            {' '}· listing stock: {summary.listing_quantity ?? '—'}
          </div>
          {summary.allocations?.length > 0 && (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid #eee' }}>
                  <th style={s.th}>Batch</th><th style={s.th}>Allocated</th><th style={s.th}>Sold</th><th style={s.th}>Remaining</th><th style={s.th} />
                </tr>
              </thead>
              <tbody>
                {summary.allocations.map((a) => (
                  <tr key={a.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
                    <td style={s.td}>{a.batch_code}</td>
                    <td style={s.td}>{a.quantity}</td>
                    <td style={s.td}>{a.sold_quantity}</td>
                    <td style={s.td}>{a.remaining}</td>
                    <td style={s.td}><button style={s.ghost} onClick={() => release(a)} disabled={a.remaining === 0}>Release unsold</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

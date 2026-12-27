import React, { useState } from 'react';
import { api } from '../../api/client';

/**
 * Low-stock alert thresholds, one per listing.
 *
 * A farmer sets the quantity at which they want to be told, or turns alerts
 * off (a threshold of 0). The server sends one alert when stock falls to or
 * below the threshold and sends the next only after stock has been back above
 * it, so repeated stock updates do not repeat the alert.
 */

const s = {
  card: { background: '#fff', borderRadius: 12, padding: 24, boxShadow: '0 1px 8px #0001', marginBottom: 24 },
  input: { padding: '6px 8px', border: '1px solid #ddd', borderRadius: 8, fontSize: 15, minHeight: 36, width: 90 },
  btn: { background: '#2d6a4f', color: '#fff', border: 'none', borderRadius: 8, padding: '6px 14px', cursor: 'pointer', fontWeight: 600, minHeight: 36 },
  msg: { padding: '10px 14px', borderRadius: 8, marginBottom: 12, fontSize: 14 },
  th: { textAlign: 'left', padding: '6px 8px', color: '#555' },
  td: { padding: '6px 8px' },
};

/** Returns { value } for a valid threshold, or { error }. 0 turns alerts off. */
export function parseThreshold(text) {
  const n = Number(text);
  if (text === '' || !Number.isInteger(n) || n < 0) return { error: 'Enter a whole number, 0 or more (0 turns alerts off).' };
  return { value: n };
}

export function alertState(product) {
  const threshold = Number(product.low_stock_threshold) || 0;
  if (threshold <= 0) return 'Off';
  if (Number(product.quantity) <= threshold) return product.low_stock_alerted ? 'Alert sent' : 'Low';
  return 'Armed';
}

export default function LowStockSettings({ products = [], onUpdated }) {
  const [drafts, setDrafts] = useState({});
  const [msg, setMsg] = useState(null);

  async function save(product) {
    setMsg(null);
    const parsed = parseThreshold(drafts[product.id] ?? String(product.low_stock_threshold ?? 5));
    if (parsed.error) return setMsg({ type: 'err', text: parsed.error });
    try {
      await api.updateProduct(product.id, { low_stock_threshold: parsed.value });
      setDrafts((prev) => ({ ...prev, [product.id]: undefined }));
      setMsg({ type: 'ok', text: parsed.value === 0 ? `Alerts off for ${product.name}.` : `Alert for ${product.name} set to ${parsed.value}.` });
      onUpdated?.();
    } catch (e) {
      setMsg({ type: 'err', text: e.message || 'Could not save the threshold' });
    }
  }

  return (
    <div style={s.card}>
      <h3 style={{ marginBottom: 6, color: '#333' }}>🔔 Low-stock alerts</h3>
      <p style={{ fontSize: 13, color: '#666', marginTop: 0 }}>
        You are notified once when a listing&apos;s stock falls to its threshold. The next alert is sent only after stock has been back above it. Set 0 to turn alerts off.
      </p>
      {msg && (
        <div style={{ ...s.msg, background: msg.type === 'ok' ? '#d8f3dc' : '#fee', color: msg.type === 'ok' ? '#2d6a4f' : '#c0392b' }} role="status">{msg.text}</div>
      )}
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
        <thead>
          <tr style={{ borderBottom: '2px solid #eee' }}>
            <th style={s.th}>Listing</th><th style={s.th}>Stock</th><th style={s.th}>Alert at</th><th style={s.th}>State</th><th style={s.th} />
          </tr>
        </thead>
        <tbody>
          {products.map((p) => (
            <tr key={p.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
              <td style={s.td}>{p.name}</td>
              <td style={s.td}>{p.quantity}</td>
              <td style={s.td}>
                <input
                  style={s.input} type="number" min="0" step="1"
                  aria-label={`Low-stock threshold for ${p.name}`}
                  value={drafts[p.id] ?? String(p.low_stock_threshold ?? 5)}
                  onChange={(e) => setDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                />
              </td>
              <td style={s.td}>{alertState(p)}</td>
              <td style={s.td}><button style={s.btn} onClick={() => save(p)}>Save</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

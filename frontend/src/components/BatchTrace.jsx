import React, { useEffect, useState } from 'react';
import { api } from '../api/client';

const STATE_STYLE = {
  active: { background: '#d8f3dc', color: '#2d6a4f', label: 'Active batch' },
  recalled: { background: '#fee2e2', color: '#b42318', label: 'RECALLED: do not consume' },
  withdrawn: { background: '#fff3cd', color: '#856404', label: 'Withdrawn from sale' },
};

/** Buyer-facing origin of a product's harvest batch. Renders nothing without a batch. */
export default function BatchTrace({ productId }) {
  const [trace, setTrace] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api.getProductTrace(productId).then((res) => { if (!cancelled) setTrace(res.data); }).catch(() => {});
    return () => { cancelled = true; };
  }, [productId]);

  if (!trace) return null;
  const st = STATE_STYLE[trace.state] || STATE_STYLE.active;
  return (
    <section aria-label="Origin and batch" style={{ border: '1px solid #eee', borderRadius: 8, padding: 12, margin: '12px 0', fontSize: 14 }}>
      <strong>Origin</strong>
      <div>Farm: {trace.farm_name}</div>
      <div>Harvested: {new Date(trace.harvest_date).toLocaleDateString()}{trace.location ? ` · ${trace.location}` : ''}</div>
      <div style={{ color: '#666', fontSize: 12 }}>Batch reference: {trace.batch_ref}</div>
      <div data-testid={`trace-${trace.state}`} style={{ ...st, marginTop: 6, padding: '4px 8px', borderRadius: 6, display: 'inline-block', fontWeight: 600 }}>{st.label}</div>
    </section>
  );
}

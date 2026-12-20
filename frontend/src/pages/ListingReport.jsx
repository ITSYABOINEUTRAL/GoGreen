import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import Spinner from '../components/Spinner';

const s = {
  page:  { maxWidth: 900, margin: '0 auto', padding: 24 },
  title: { fontSize: 24, fontWeight: 700, color: '#2d6a4f', marginBottom: 4 },
  sub:   { color: '#666', fontSize: 14, marginBottom: 20 },
  card:  { background: '#fff', borderRadius: 12, padding: 20, boxShadow: '0 1px 8px #0001', marginBottom: 20, overflowX: 'auto' },
  input: { padding: '8px 10px', border: '1px solid #ccc', borderRadius: 6, fontSize: 14 },
  label: { fontSize: 12, color: '#555', display: 'block', marginBottom: 3 },
  btn:   { padding: '8px 14px', border: 'none', borderRadius: 6, cursor: 'pointer', fontWeight: 600, background: '#2d6a4f', color: '#fff' },
  th:    { textAlign: 'right', padding: '8px 10px', fontSize: 12, color: '#555', borderBottom: '2px solid #eee' },
  td:    { textAlign: 'right', padding: '8px 10px', borderBottom: '1px solid #f0f0f0', fontSize: 14 },
};

function isoDay(d) {
  return d.toISOString().slice(0, 10);
}

export default function ListingReport() {
  const today = new Date();
  const [range, setRange] = useState({ from: isoDay(new Date(today.getTime() - 29 * 86400000)), to: isoDay(today) });
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getListingReport(range);
      setReport(res.data);
    } catch (e) {
      setError(e.message || 'Could not load the report');
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => { load(); }, [load]);

  return (
    <div style={s.page}>
      <h1 style={s.title}>Listing performance</h1>
      <p style={s.sub}>A private report: only you can see it, and it never includes buyer details.</p>

      <div style={{ ...s.card, display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div><label style={s.label} htmlFor="lr-from">From</label>
          <input id="lr-from" type="date" style={s.input} value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></div>
        <div><label style={s.label} htmlFor="lr-to">To</label>
          <input id="lr-to" type="date" style={s.input} value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>
        <button style={s.btn} onClick={load}>Refresh</button>
      </div>

      {loading ? <Spinner /> : error ? (
        <div role="alert" style={{ color: '#c0392b' }}>{error}</div>
      ) : report && (
        <div style={s.card}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ ...s.th, textAlign: 'left' }}>Listing</th>
                <th style={s.th} title="Times the listing was shown in marketplace results">Impressions</th>
                <th style={s.th} title="Times the listing page was opened">Views</th>
                <th style={s.th} title="Orders placed for the listing. GoGreen has no separate cart, so placing an order is the add-to-cart step.">Cart additions</th>
                <th style={s.th} title="Orders that were paid (paid, processing, shipped or delivered)">Completed orders</th>
              </tr>
            </thead>
            <tbody>
              {report.listings.length === 0 ? (
                <tr><td style={{ ...s.td, textAlign: 'left' }} colSpan={5}>You have no listings yet.</td></tr>
              ) : report.listings.map((l) => (
                <tr key={l.product_id}>
                  <td style={{ ...s.td, textAlign: 'left' }}>{l.name}</td>
                  <td style={s.td}>{l.impressions}</td>
                  <td style={s.td}>{l.views}</td>
                  <td style={s.td}>{l.cart_additions}</td>
                  <td style={s.td}>{l.completed_orders}</td>
                </tr>
              ))}
              {report.listings.length > 0 && (
                <tr style={{ fontWeight: 700 }}>
                  <td style={{ ...s.td, textAlign: 'left' }}>Total</td>
                  <td style={s.td}>{report.totals.impressions}</td>
                  <td style={s.td}>{report.totals.views}</td>
                  <td style={s.td}>{report.totals.cart_additions}</td>
                  <td style={s.td}>{report.totals.completed_orders}</td>
                </tr>
              )}
            </tbody>
          </table>

          <h2 style={{ fontSize: 15, marginTop: 20 }}>What the numbers mean</h2>
          <ul style={{ fontSize: 13, color: '#555', lineHeight: 1.6 }}>
            <li><strong>Impressions:</strong> times the listing was shown in marketplace results.</li>
            <li><strong>Views:</strong> times the listing page was opened.</li>
            <li><strong>Cart additions:</strong> orders placed for the listing (there is no separate cart).</li>
            <li><strong>Completed orders:</strong> those orders that were paid.</li>
            <li>The range runs from the start of <strong>{report.from}</strong> to the end of <strong>{report.to}</strong>, in UTC.</li>
            <li>Counts are de-duplicated: refreshing a page or a retried request does not count twice in the same browser session.</li>
          </ul>
        </div>
      )}
    </div>
  );
}

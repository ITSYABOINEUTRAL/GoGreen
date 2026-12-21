import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import Spinner from '../components/Spinner';

const s = {
  page: { maxWidth: 1000, margin: '0 auto', padding: 24 },
  title: { fontSize: 24, fontWeight: 700, color: '#2d6a4f', marginBottom: 4 },
  sub: { color: '#666', fontSize: 14, marginBottom: 20 },
  card: { background: '#fff', borderRadius: 12, padding: 20, boxShadow: '0 1px 8px #0001', marginBottom: 20, overflowX: 'auto' },
  input: { padding: '8px 10px', border: '1px solid #ccc', borderRadius: 6, fontSize: 14 },
  label: { fontSize: 12, color: '#555', display: 'block', marginBottom: 3 },
  btn: { padding: '8px 14px', border: 'none', borderRadius: 6, cursor: 'pointer', fontWeight: 600, background: '#2d6a4f', color: '#fff' },
  th: { textAlign: 'right', padding: '8px 10px', fontSize: 12, color: '#555', borderBottom: '2px solid #eee' },
  td: { textAlign: 'right', padding: '8px 10px', borderBottom: '1px solid #f0f0f0', fontSize: 14 },
};

const isoDay = (d) => d.toISOString().slice(0, 10);

export default function Reconciliation() {
  const today = new Date();
  const [range, setRange] = useState({
    from: isoDay(new Date(today.getTime() - 29 * 86400000)),
    to: isoDay(today),
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  });
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport((await api.getReconciliation(range)).data);
    } catch (e) {
      setError(e.message || 'Could not load the report');
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => { load(); }, [load]);

  return (
    <div style={s.page}>
      <h1 style={s.title}>Revenue reconciliation</h1>
      <p style={s.sub}>
        Completed and refunded orders of your listings, with fees and payout status. Dates are calendar days in the
        time zone you choose, both ends included. Only you can see this.
      </p>
      <div style={{ ...s.card, display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div><label style={s.label} htmlFor="rc-from">From</label>
          <input id="rc-from" type="date" style={s.input} value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></div>
        <div><label style={s.label} htmlFor="rc-to">To</label>
          <input id="rc-to" type="date" style={s.input} value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} /></div>
        <div><label style={s.label} htmlFor="rc-tz">Time zone</label>
          <input id="rc-tz" style={s.input} value={range.tz} onChange={(e) => setRange({ ...range, tz: e.target.value })} placeholder="Africa/Lagos" /></div>
        <button style={s.btn} onClick={() => api.downloadReconciliationCsv(range).catch((e) => setError(e.message))}>Download CSV</button>
      </div>
      {error && <div role="alert" style={{ color: '#c0392b', marginBottom: 12 }}>{error}</div>}
      {loading && <Spinner />}
      {report && !loading && (
        <div style={s.card}>
          <p style={{ fontSize: 13, color: '#555' }}>
            {report.from} to {report.to} ({report.timezone}), amounts in {report.currency}.
            Gross {report.totals.gross} - fees {report.totals.fees} - refunds {report.totals.refunds} = net <strong>{report.totals.net}</strong>
          </p>
          {report.rows.length === 0 ? <p>No orders in this period.</p> : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                {['Order', 'Date', 'Product', 'Gross', 'Fee', 'Refund', 'Net', 'Payout', 'Transaction'].map((h) => <th key={h} style={s.th}>{h}</th>)}
              </tr></thead>
              <tbody>
                {report.rows.map((r) => (
                  <tr key={r.order_id}>
                    <td style={s.td}><Link to={`/dashboard?order=${r.order_id}`}>#{r.order_id}</Link></td>
                    <td style={s.td}>{r.date}</td>
                    <td style={s.td}>{r.product_name}</td>
                    <td style={s.td}>{r.gross}</td>
                    <td style={s.td}>{r.platform_fee}</td>
                    <td style={s.td}>{r.refund}</td>
                    <td style={s.td}>{r.net}</td>
                    <td style={s.td}>{r.payout_status}</td>
                    <td style={s.td} title={r.stellar_tx_hash}>{r.stellar_tx_hash ? `${r.stellar_tx_hash.slice(0, 8)}…` : ''}</td>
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

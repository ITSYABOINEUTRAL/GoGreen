import React, { useEffect, useState } from 'react';
import {
  LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import { api } from '../api/client';
import ChartLegend from './charts/ChartLegend';
import ChartDataTable from './charts/ChartDataTable';
import { describeTrend } from './charts/chartStyles';

const RANGES = [
  { label: '7D', value: '7d' },
  { label: '30D', value: '30d' },
  { label: 'All', value: 'all' },
];

const RANGE_PERIOD = {
  '7d': 'last 7 days',
  '30d': 'last 30 days',
  all: 'all available dates',
};

const PRICE_SERIES = [
  {
    key: 'price',
    label: 'Price',
    unit: 'XLM',
    marker: '●',
    color: '#2d6a4f',
    description: 'solid line with circle markers',
  },
];

const PRICE_COLUMNS = [
  { key: 'date', label: 'Date' },
  { key: 'price', label: 'Price', unit: 'XLM' },
];

export default function PriceHistoryChart({ productId, data: initialData, locale }) {
  const [range, setRange] = useState('30d');
  const [data, setData] = useState(initialData ?? null);
  const [loading, setLoading] = useState(false);

  const activeLocale = locale || (typeof navigator !== 'undefined' ? navigator.language : 'en');

  useEffect(() => {
    if (!productId) return;
    setLoading(true);
    api.getPriceHistory(productId, range)
      .then(res => setData(res.data ?? res))
      .catch(() => setData([]))
      .finally(() => setLoading(false));
  }, [productId, range]);

  if (!data || data.length < 2) {
    return (
      <div style={{ marginBottom: 24 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: '#2d6a4f' }}>📈 Price History</div>
          <RangeToggle range={range} onRange={setRange} />
        </div>
        <div
          data-testid="price-history-empty"
          style={{
            height: 160, display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', gap: 4, background: '#fafafa', borderRadius: 8,
            color: '#666', fontSize: 13,
          }}
        >
          <div style={{ fontSize: 22 }}>📉</div>
          <div>Not enough price history yet.</div>
        </div>
      </div>
    );
  }

  const formatted = data.map(d => ({
    date: new Date(d.recorded_at).toLocaleDateString(activeLocale, { month: 'short', day: 'numeric' }),
    price: parseFloat(d.price),
  }));

  const prices = formatted.map(d => d.price);
  const trend = describeTrend(prices);
  const directionWord = trend.direction === 'up' ? 'rose' : trend.direction === 'down' ? 'fell' : 'stayed flat';
  const lowest = Math.min(...prices);
  const highest = Math.max(...prices);
  const period = RANGE_PERIOD[range] || range;
  const summary =
    `Price summary for the ${period} (${formatted[0].date} to ${formatted[formatted.length - 1].date}): ` +
    `the price ${directionWord} from ${prices[0]} XLM to ${prices[prices.length - 1]} XLM. ` +
    `The lowest price was ${lowest} XLM and the highest was ${highest} XLM.`;
  const tableRows = formatted.map(d => ({ date: d.date, price: d.price.toFixed(2) }));

  return (
    <div style={{ marginBottom: 24 }} data-testid="price-history-chart">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: '#2d6a4f' }}>📈 Price History</div>
        <RangeToggle range={range} onRange={setRange} />
      </div>
      {loading ? (
        <div style={{ fontSize: 13, color: '#666', height: 160, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Loading…</div>
      ) : (
        <>
          <p data-testid="price-history-summary" style={{ fontSize: 13, color: '#333', lineHeight: 1.5, margin: '0 0 8px' }}>
            {summary}
          </p>
          <ChartLegend series={PRICE_SERIES} ariaLabel="Price history series" />
          <div aria-hidden="true">
            <ResponsiveContainer width="100%" height={160}>
              <LineChart data={formatted} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} unit=" XLM" />
                <Tooltip formatter={v => [`${v} XLM`, 'Price']} />
                <Line type="monotone" dataKey="price" stroke="#2d6a4f" strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <ChartDataTable
            caption={`Price values for the ${period}`}
            columns={PRICE_COLUMNS}
            rows={tableRows}
            rowKey="date"
          />
        </>
      )}
    </div>
  );
}

function RangeToggle({ range, onRange }) {
  return (
    <div style={{ display: 'flex', gap: 4 }} role="group" aria-label="Price history range">
      {RANGES.map(r => (
        <button
          key={r.value}
          type="button"
          aria-pressed={range === r.value}
          onClick={() => onRange(r.value)}
          style={{
            padding: '3px 10px', fontSize: 12, borderRadius: 4, border: '1px solid #ddd', cursor: 'pointer',
            background: range === r.value ? '#2d6a4f' : '#fff',
            color: range === r.value ? '#fff' : '#333',
            fontWeight: range === r.value ? 700 : 400,
          }}
        >
          {r.label}
        </button>
      ))}
    </div>
  );
}

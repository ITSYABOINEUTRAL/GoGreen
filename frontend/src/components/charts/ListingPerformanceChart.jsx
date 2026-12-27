import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import AccessibleChart from './AccessibleChart';
import ChartPatternDefs from './ChartPatternDefs';
import { patternFill, seriesStyle } from './chartStyles';

const LISTING_SERIES = [
  { key: 'impressions', label: 'Impressions', unit: 'count', ...seriesStyle(0) },
  { key: 'views', label: 'Views', unit: 'count', ...seriesStyle(1) },
  { key: 'cart_additions', label: 'Cart additions', unit: 'count', ...seriesStyle(2) },
  { key: 'completed_orders', label: 'Completed orders', unit: 'count', ...seriesStyle(3) },
];

const COLUMNS = [
  { key: 'name', label: 'Listing' },
  { key: 'impressions', label: 'Impressions' },
  { key: 'views', label: 'Views' },
  { key: 'cart_additions', label: 'Cart additions' },
  { key: 'completed_orders', label: 'Completed orders' },
];

const s = {
  dateLabel: { fontSize: 12, color: '#555', display: 'block', marginBottom: 3 },
  input: { padding: '7px 9px', border: '1px solid #ccc', borderRadius: 6, fontSize: 13 },
};

export default function ListingPerformanceChart({
  report,
  loading = false,
  error = null,
  range,
  onRangeChange,
}) {
  const listings = report?.listings ?? [];
  const totals = report?.totals ?? {
    impressions: 0,
    views: 0,
    cart_additions: 0,
    completed_orders: 0,
  };
  const from = report?.from ?? range?.from ?? '';
  const to = report?.to ?? range?.to ?? '';

  const topByCompleted = listings.reduce(
    (best, item) => (!best || item.completed_orders > best.completed_orders ? item : best),
    null
  );
  const cartConversion = totals.cart_additions > 0
    ? Math.round((totals.completed_orders / totals.cart_additions) * 100)
    : 0;

  let summary;
  if (loading) {
    summary = 'Loading listing performance for the selected date range.';
  } else if (listings.length === 0) {
    summary = `Listing performance from ${from} to ${to} (UTC): no listings to show for this period.`;
  } else {
    summary =
      `Listing performance from ${from} to ${to} (UTC) across ${listings.length} listing${listings.length === 1 ? '' : 's'}: ` +
      `${totals.impressions} impressions, ${totals.views} views, ${totals.cart_additions} cart additions, and ` +
      `${totals.completed_orders} completed orders. ` +
      (totals.cart_additions > 0
        ? `Completed orders are ${cartConversion}% of cart additions. `
        : 'There were no cart additions in this period. ') +
      (topByCompleted
        ? `The top listing by completed orders is ${topByCompleted.name} with ${topByCompleted.completed_orders}.`
        : '');
  }

  const rows = listings.length > 0
    ? [
        ...listings,
        { product_id: 'total', name: 'Total', ...totals },
      ]
    : [];

  const filters = range && onRangeChange ? (
    <>
      <div>
        <label htmlFor="insights-listing-from" style={s.dateLabel}>From</label>
        <input
          id="insights-listing-from"
          type="date"
          style={s.input}
          value={range.from}
          max={range.to}
          onChange={(e) => onRangeChange({ ...range, from: e.target.value })}
        />
      </div>
      <div>
        <label htmlFor="insights-listing-to" style={s.dateLabel}>To</label>
        <input
          id="insights-listing-to"
          type="date"
          style={s.input}
          value={range.to}
          min={range.from}
          onChange={(e) => onRangeChange({ ...range, to: e.target.value })}
        />
      </div>
    </>
  ) : null;

  return (
    <AccessibleChart
      title="Listing performance"
      testId="listing-performance-chart"
      period={`Period: ${from} to ${to} (UTC calendar days)`}
      summary={summary}
      series={LISTING_SERIES}
      columns={COLUMNS}
      rows={rows}
      rowKey="product_id"
      filters={filters}
      loading={loading}
      error={error}
      empty={!loading && !error && listings.length === 0}
      emptyMessage="No listing activity for this period."
      emptyTableMessage="No listing activity for this period."
      tableCaption={`Listing performance values from ${from} to ${to} (UTC)`}
    >
      <ResponsiveContainer width="100%" height={Math.max(220, listings.length * 64)}>
        <BarChart
          data={listings}
          layout="vertical"
          margin={{ top: 8, right: 24, left: 8, bottom: 8 }}
        >
          <ChartPatternDefs idPrefix="listing" />
          <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
          <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
          <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 11 }} />
          <Tooltip />
          {LISTING_SERIES.map((series, index) => (
            <Bar
              key={series.key}
              dataKey={series.key}
              name={series.label}
              fill={patternFill('listing', index)}
              stroke={series.color}
              strokeWidth={1}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </AccessibleChart>
  );
}

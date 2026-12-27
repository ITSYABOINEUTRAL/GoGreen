import React from 'react';
import {
  ComposedChart, Bar, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import AccessibleChart from './AccessibleChart';
import ChartPatternDefs from './ChartPatternDefs';
import {
  patternFill, seriesStyle, formatXlm, describeTrend, trendText,
} from './chartStyles';

const SALES_SERIES = [
  {
    key: 'revenue',
    label: 'Revenue',
    unit: 'XLM',
    ...seriesStyle(0),
    description: 'bar with dotted pattern (left axis)',
  },
  {
    key: 'orders',
    label: 'Paid orders',
    unit: 'count',
    ...seriesStyle(1),
    description: 'dashed line with triangle markers (right axis)',
  },
];

const COLUMNS = [
  { key: 'month', label: 'Month' },
  { key: 'revenue', label: 'Revenue', unit: 'XLM' },
  { key: 'orders', label: 'Paid orders' },
];

const PERIOD_BUTTONS = [
  { value: '3', label: '3M' },
  { value: '6', label: '6M' },
];

const s = {
  btn: {
    padding: '6px 12px',
    fontSize: 12,
    borderRadius: 6,
    border: '1px solid #ddd',
    cursor: 'pointer',
    background: '#fff',
    color: '#333',
    fontWeight: 600,
    minHeight: 36,
  },
  btnActive: {
    background: '#2d6a4f',
    border: '1px solid #2d6a4f',
    color: '#fff',
  },
};

function MarkerDot({ cx, cy, marker, color }) {
  if (cx == null || cy == null) return null;
  if (marker === '▲') {
    return (
      <polygon
        points={`${cx},${cy - 5} ${cx - 5},${cy + 4} ${cx + 5},${cy + 4}`}
        fill={color}
      />
    );
  }
  if (marker === '■') {
    return <rect x={cx - 4} y={cy - 4} width={8} height={8} fill={color} />;
  }
  if (marker === '◆') {
    return (
      <polygon
        points={`${cx},${cy - 5} ${cx + 5},${cy} ${cx},${cy + 5} ${cx - 5},${cy}`}
        fill={color}
      />
    );
  }
  return <circle cx={cx} cy={cy} r={4} fill={color} />;
}

export default function SalesTrendChart({
  analytics,
  loading = false,
  error = null,
  months = '6',
  onMonthsChange,
}) {
  const allMonths = analytics?.monthly ?? [];
  const selectedMonths = allMonths.slice(months === '3' ? -3 : -6);
  const rows = selectedMonths.map((item) => ({
    month: item.month,
    revenue: Number(item.revenue) || 0,
    orders: Number(item.orders) || 0,
  }));

  const totalRevenue = rows.reduce((sum, row) => sum + row.revenue, 0);
  const totalOrders = rows.reduce((sum, row) => sum + row.orders, 0);
  const first = rows[0];
  const last = rows[rows.length - 1];
  const revenueTrend = describeTrend(rows.map((row) => row.revenue));
  const peak = rows.reduce(
    (best, row) => (!best || row.revenue > best.revenue ? row : best),
    null
  );
  const periodLabel = months === '3' ? 'last 3 months' : 'last 6 months';

  let summary;
  if (loading) {
    summary = 'Loading sales for the selected period.';
  } else if (rows.length === 0) {
    summary = `Sales over the ${periodLabel}: no paid orders yet.`;
  } else {
    summary =
      `Sales over the ${periodLabel}: ${formatXlm(totalRevenue)} XLM from ${totalOrders} paid order${totalOrders === 1 ? '' : 's'}. ` +
      `Monthly revenue ${trendText(revenueTrend)} from ${first.month} to ${last.month}. ` +
      (peak ? `The highest month was ${peak.month} with ${formatXlm(peak.revenue)} XLM.` : '');
  }

  const filters = onMonthsChange ? (
    <div role="group" aria-label="Sales chart period">
      {PERIOD_BUTTONS.map((button) => (
        <button
          key={button.value}
          type="button"
          aria-pressed={months === button.value}
          style={{
            ...s.btn,
            ...(months === button.value ? s.btnActive : {}),
            marginRight: 6,
          }}
          onClick={() => onMonthsChange(button.value)}
        >
          {button.label}
        </button>
      ))}
    </div>
  ) : null;

  return (
    <AccessibleChart
      title="Sales trend"
      testId="sales-trend-chart"
      period={`Period: ${periodLabel}`}
      summary={summary}
      series={SALES_SERIES}
      columns={COLUMNS}
      rows={rows}
      rowKey="month"
      filters={filters}
      loading={loading}
      error={error}
      empty={!loading && !error && rows.length === 0}
      emptyMessage="No paid orders in this period."
      emptyTableMessage="No paid orders in this period."
      tableCaption={`Monthly sales values for the ${periodLabel}`}
    >
      <ResponsiveContainer width="100%" height={240}>
        <ComposedChart data={rows} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
          <ChartPatternDefs idPrefix="sales" />
          <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
          <XAxis dataKey="month" tick={{ fontSize: 11 }} />
          <YAxis yAxisId="left" tick={{ fontSize: 11 }} />
          <YAxis yAxisId="right" orientation="right" allowDecimals={false} tick={{ fontSize: 11 }} />
          <Tooltip />
          <Bar
            yAxisId="left"
            dataKey="revenue"
            name="Revenue (XLM)"
            fill={patternFill('sales', 0)}
            stroke={seriesStyle(0).color}
            strokeWidth={1}
          />
          <Line
            yAxisId="right"
            type="monotone"
            dataKey="orders"
            name="Paid orders"
            stroke={seriesStyle(1).color}
            strokeWidth={2}
            strokeDasharray={seriesStyle(1).dash}
            dot={<MarkerDot marker={seriesStyle(1).marker} color={seriesStyle(1).color} />}
            activeDot={{ r: 5 }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </AccessibleChart>
  );
}

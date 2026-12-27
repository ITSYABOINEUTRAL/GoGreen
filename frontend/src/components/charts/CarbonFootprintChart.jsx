import React from 'react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid,
} from 'recharts';
import AccessibleChart from './AccessibleChart';
import ChartPatternDefs from './ChartPatternDefs';
import { patternFill, seriesStyle, formatNumber } from './chartStyles';

const CARBON_SERIES = [
  {
    key: 'gogreen',
    label: 'GoGreen estimate',
    unit: 'kg CO2',
    ...seriesStyle(0),
  },
  {
    key: 'supermarket',
    label: 'Supermarket equivalent',
    unit: 'kg CO2',
    ...seriesStyle(1),
  },
];

const COLUMNS = [
  { key: 'name', label: 'Listing' },
  { key: 'gogreen', label: 'GoGreen estimate', unit: 'kg CO2' },
  { key: 'supermarket', label: 'Supermarket equivalent', unit: 'kg CO2' },
  { key: 'savings', label: 'Savings', unit: '%' },
];

const VIEW_BUTTONS = [
  { value: 'unit', label: 'Per unit' },
  { value: 'stock', label: 'Current stock' },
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

export default function CarbonFootprintChart({
  carbon,
  loading = false,
  error = null,
  view = 'unit',
  onViewChange,
}) {
  const listings = carbon?.listings ?? [];
  const rows = listings.map((item) => ({
    name: item.name,
    gogreen: Number(view === 'stock' ? item.stock_carbon_kg : item.carbon_kg_per_unit) || 0,
    supermarket:
      Number(view === 'stock' ? item.stock_supermarket_carbon_kg : item.supermarket_carbon_kg_per_unit) || 0,
    savings: Number(item.savings_percent) || 0,
  }));

  const totalGoGreen = rows.reduce((sum, row) => sum + row.gogreen, 0);
  const totalSupermarket = rows.reduce((sum, row) => sum + row.supermarket, 0);
  const totalSavings = totalSupermarket > 0
    ? Math.round(((totalSupermarket - totalGoGreen) / totalSupermarket) * 100)
    : 0;
  const highest = rows.reduce(
    (best, row) => (!best || row.gogreen > best.gogreen ? row : best),
    null
  );
  const viewLabel = view === 'stock' ? 'current stock quantities' : 'one unit of each listing';

  let summary;
  if (loading) {
    summary = 'Loading carbon estimates for your listings.';
  } else if (rows.length === 0) {
    summary = 'Carbon footprint summary: no listings yet.';
  } else {
    summary =
      `Carbon footprint summary for ${viewLabel} across ${rows.length} listing${rows.length === 1 ? '' : 's'}: ` +
      `GoGreen estimated ${formatNumber(totalGoGreen)} kg CO2, compared with ${formatNumber(totalSupermarket)} kg CO2 ` +
      `for the supermarket equivalent (${totalSavings}% lower). ` +
      (highest ? `The highest footprint listing is ${highest.name} with ${formatNumber(highest.gogreen)} kg CO2.` : '');
  }

  const filters = onViewChange ? (
    <div role="group" aria-label="Carbon chart view">
      {VIEW_BUTTONS.map((button) => (
        <button
          key={button.value}
          type="button"
          aria-pressed={view === button.value}
          style={{
            ...s.btn,
            ...(view === button.value ? s.btnActive : {}),
            marginRight: 6,
          }}
          onClick={() => onViewChange(button.value)}
        >
          {button.label}
        </button>
      ))}
    </div>
  ) : null;

  return (
    <AccessibleChart
      title="Carbon footprint"
      testId="carbon-footprint-chart"
      period={`Period: current listings — ${view === 'stock' ? 'current stock quantities' : 'per unit'}`}
      summary={summary}
      series={CARBON_SERIES}
      columns={COLUMNS}
      rows={rows}
      rowKey="name"
      filters={filters}
      loading={loading}
      error={error}
      empty={!loading && !error && rows.length === 0}
      emptyMessage="Add a listing to see its carbon footprint estimate."
      emptyTableMessage="No listings yet."
      tableCaption={`Carbon footprint values for ${viewLabel}`}
    >
      <ResponsiveContainer width="100%" height={Math.max(220, rows.length * 64)}>
        <BarChart
          data={rows}
          layout="vertical"
          margin={{ top: 8, right: 24, left: 8, bottom: 8 }}
        >
          <ChartPatternDefs idPrefix="carbon" />
          <CartesianGrid strokeDasharray="3 3" stroke="#eee" />
          <XAxis type="number" tick={{ fontSize: 11 }} />
          <YAxis type="category" dataKey="name" width={130} tick={{ fontSize: 11 }} />
          <Tooltip formatter={(value, name) => [`${formatNumber(value)} kg CO2`, name]} />
          {CARBON_SERIES.map((series, index) => (
            <Bar
              key={series.key}
              dataKey={series.key}
              name={series.label}
              fill={patternFill('carbon', index)}
              stroke={seriesStyle(index).color}
              strokeWidth={1}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </AccessibleChart>
  );
}

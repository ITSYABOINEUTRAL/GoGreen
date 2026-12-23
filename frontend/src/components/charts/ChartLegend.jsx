import React from 'react';

/**
 * Chart legend. Each item shows the series marker symbol and a text label, so
 * a series is identified by more than its colour.
 */
export default function ChartLegend({ series = [], ariaLabel = 'Chart series' }) {
  if (!series.length) return null;

  return (
    <ul
      aria-label={ariaLabel}
      style={{
        listStyle: 'none',
        padding: 0,
        margin: '0 0 12px',
        display: 'flex',
        flexWrap: 'wrap',
        gap: '8px 16px',
        fontSize: 12,
        color: '#333',
      }}
    >
      {series.map((item) => (
        <li key={item.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <span aria-hidden="true" style={{ color: item.color, fontWeight: 700, fontSize: 14 }}>
            {item.marker}
          </span>
          <span>
            {item.label}
            {item.unit ? ` (${item.unit})` : ''}
            {item.description ? ` — ${item.description}` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

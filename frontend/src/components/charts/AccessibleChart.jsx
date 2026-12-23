import React, { useId } from 'react';
import ChartLegend from './ChartLegend';
import ChartDataTable from './ChartDataTable';

const s = {
  section: {
    background: '#fff',
    borderRadius: 12,
    padding: 20,
    boxShadow: '0 1px 8px #0001',
    marginBottom: 20,
  },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
    flexWrap: 'wrap',
    marginBottom: 4,
  },
  title: {
    fontSize: 18,
    fontWeight: 700,
    color: '#2d6a4f',
    margin: 0,
  },
  period: {
    fontSize: 12,
    color: '#666',
    margin: '4px 0 0',
  },
  summary: {
    fontSize: 14,
    color: '#333',
    lineHeight: 1.5,
    margin: '8px 0 12px',
  },
  filters: {
    display: 'flex',
    gap: 8,
    alignItems: 'flex-end',
    flexWrap: 'wrap',
  },
  empty: {
    fontSize: 13,
    color: '#666',
    background: '#fafafa',
    borderRadius: 8,
    padding: '24px 12px',
    textAlign: 'center',
  },
};

/**
 * Accessible chart shell.
 *
 * - A concise text summary states the metric, period and key trend.
 * - A legend shows text labels and marker symbols for every series.
 * - The SVG chart is hidden from assistive technology and the same values are
 *   exposed in an accessible data table.
 * - Filter controls sit next to the chart and update the summary and table.
 */
export default function AccessibleChart({
  title,
  summary,
  period,
  series = [],
  columns = [],
  rows = [],
  rowKey = 'name',
  filters = null,
  chart = null,
  children = null,
  loading = false,
  error = null,
  empty = false,
  emptyMessage = 'No data for this selection.',
  emptyTableMessage = 'No data for this selection.',
  testId,
  tableCaption,
}) {
  const generatedId = useId();
  const titleId = `${generatedId}-title`;

  return (
    <section aria-labelledby={titleId} data-testid={testId} style={s.section}>
      <div style={s.header}>
        <div>
          <h2 id={titleId} style={s.title}>{title}</h2>
          {period && <p style={s.period}>{period}</p>}
        </div>
        {filters && <div style={s.filters}>{filters}</div>}
      </div>

      {summary && (
        <p data-testid={testId ? `${testId}-summary` : undefined} style={s.summary}>
          {summary}
        </p>
      )}

      {series.length > 0 && (
        <ChartLegend series={series} ariaLabel={`${title} series`} />
      )}

      {loading ? (
        <div role="status" style={s.empty}>Loading chart…</div>
      ) : error ? (
        <div role="alert" style={{ ...s.empty, color: '#c0392b' }}>{error}</div>
      ) : empty ? (
        <div style={s.empty}>{emptyMessage}</div>
      ) : (
        <div aria-hidden="true" style={{ width: '100%' }}>
          {chart || children}
        </div>
      )}

      {columns.length > 0 && (
        <ChartDataTable
          caption={tableCaption || `${title} data${period ? ` — ${period}` : ''}`}
          columns={columns}
          rows={rows}
          rowKey={rowKey}
          emptyMessage={emptyTableMessage}
        />
      )}
    </section>
  );
}

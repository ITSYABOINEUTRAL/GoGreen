import React from 'react';

const s = {
  wrapper: {
    marginTop: 12,
    overflowX: 'auto',
    border: '1px solid #eee',
    borderRadius: 8,
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    fontSize: 13,
  },
  caption: {
    textAlign: 'left',
    padding: '8px 10px',
    fontSize: 12,
    color: '#555',
    background: '#f8fdf9',
    borderBottom: '1px solid #eee',
  },
  headCell: {
    textAlign: 'left',
    padding: '8px 10px',
    fontSize: 12,
    color: '#333',
    background: '#f8fdf9',
    borderBottom: '2px solid #ddd',
    whiteSpace: 'nowrap',
  },
  rowHead: {
    textAlign: 'left',
    padding: '8px 10px',
    fontSize: 13,
    fontWeight: 600,
    color: '#222',
    borderBottom: '1px solid #f0f0f0',
    whiteSpace: 'nowrap',
  },
  cell: {
    padding: '8px 10px',
    fontSize: 13,
    color: '#444',
    borderBottom: '1px solid #f0f0f0',
    whiteSpace: 'nowrap',
  },
};

/**
 * Accessible table for the data behind a chart. The first column is rendered
 * as a row header so screen reader users can move between rows and values.
 */
export default function ChartDataTable({
  caption,
  columns = [],
  rows = [],
  rowKey = 'label',
  emptyMessage = 'No data for this selection.',
}) {
  if (!columns.length) return null;

  return (
    <div style={s.wrapper}>
      <table style={s.table}>
        <caption style={s.caption}>{caption}</caption>
        <thead>
          <tr>
            {columns.map((col) => (
              <th key={col.key} scope="col" style={s.headCell}>
                {col.label}
                {col.unit ? ` (${col.unit})` : ''}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td style={s.cell} colSpan={columns.length}>{emptyMessage}</td>
            </tr>
          ) : (
            rows.map((row, index) => (
              <tr key={row[rowKey] ?? index}>
                {columns.map((col, colIndex) =>
                  colIndex === 0 ? (
                    <th key={col.key} scope="row" style={s.rowHead}>
                      {row[col.key] ?? '—'}
                    </th>
                  ) : (
                    <td key={col.key} style={s.cell}>
                      {row[col.key] ?? '—'}
                    </td>
                  )
                )}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

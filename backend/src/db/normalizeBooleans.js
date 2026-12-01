const BOOLEAN_COLUMNS = ['active', 'fee_bumped', 'is_preorder', 'low_stock_alerted', 'acknowledged', 'success'];

function normalizeBooleans(row) {
  if (!row || typeof row !== 'object') return row;

  const normalized = { ...row };
  for (const column of BOOLEAN_COLUMNS) {
    if (!(column in normalized)) continue;

    const value = normalized[column];
    if (value === null || value === undefined) {
      normalized[column] = null;
    } else if (typeof value === 'boolean') {
      normalized[column] = value;
    } else if (typeof value === 'number') {
      normalized[column] = value !== 0;
    } else if (typeof value === 'string') {
      normalized[column] = value === 'true' || value === '1';
    }
  }

  return normalized;
}

module.exports = normalizeBooleans;

// Shared series styles for accessible charts.
// Every series has a marker symbol and a distinct SVG bar pattern so colour is
// never the only way to tell series apart.

export const SERIES_STYLES = [
  {
    color: '#2d6a4f',
    pattern: 0,
    marker: '●',
    dash: '0',
    description: 'bar with dotted pattern',
  },
  {
    color: '#1d4ed8',
    pattern: 1,
    marker: '▲',
    dash: '6 3',
    description: 'bar with diagonal stripes',
  },
  {
    color: '#b45309',
    pattern: 2,
    marker: '■',
    dash: '2 2',
    description: 'bar with horizontal stripes',
  },
  {
    color: '#7c3aed',
    pattern: 3,
    marker: '◆',
    dash: '8 2 2 2',
    description: 'bar with crosshatch pattern',
  },
];

export function seriesStyle(index) {
  return SERIES_STYLES[index % SERIES_STYLES.length];
}

export function patternFill(idPrefix, index) {
  return `url(#${idPrefix}-pattern-${seriesStyle(index).pattern})`;
}

export function formatNumber(value, digits = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : num.toFixed(digits);
}

export function formatXlm(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0.00';
  return num.toFixed(2);
}

/**
 * Compare the first and last numeric values in a series.
 * Returns a direction ('up', 'down' or 'flat') and the percentage change.
 */
export function describeTrend(values) {
  const nums = (values || []).map(Number).filter(Number.isFinite);
  if (nums.length < 2) {
    return { direction: 'flat', percent: 0, first: nums[0] ?? 0, last: nums[0] ?? 0 };
  }
  const first = nums[0];
  const last = nums[nums.length - 1];
  if (first === 0 && last === 0) {
    return { direction: 'flat', percent: 0, first, last };
  }
  if (first === 0) {
    return { direction: last > 0 ? 'up' : 'down', percent: null, first, last };
  }
  const percent = Math.round(((last - first) / Math.abs(first)) * 100);
  const direction = percent > 0 ? 'up' : percent < 0 ? 'down' : 'flat';
  return { direction, percent, first, last };
}

export function trendText(trend) {
  if (trend.direction === 'up') {
    return trend.percent == null
      ? 'increased'
      : `increased by ${Math.abs(trend.percent)}%`;
  }
  if (trend.direction === 'down') {
    return trend.percent == null
      ? 'decreased'
      : `decreased by ${Math.abs(trend.percent)}%`;
  }
  return 'stayed stable';
}

const normalizeBooleans = require('../db/normalizeBooleans');

describe('Database boolean normalization', () => {
  test('normalizes SQLite integer values for supported boolean columns', () => {
    expect(normalizeBooleans({
      active: 1,
      fee_bumped: 0,
      is_preorder: 1,
      low_stock_alerted: 0,
      acknowledged: 1,
      success: 0,
    })).toEqual({
      active: true,
      fee_bumped: false,
      is_preorder: true,
      low_stock_alerted: false,
      acknowledged: true,
      success: false,
    });
  });

  test('normalizes PostgreSQL string representations', () => {
    expect(normalizeBooleans({ active: 'true', success: '0' })).toEqual({
      active: true,
      success: false,
    });
  });

  test('preserves null values and non-boolean columns', () => {
    expect(normalizeBooleans({ active: null, name: '1', quantity: 1 })).toEqual({
      active: null,
      name: '1',
      quantity: 1,
    });
  });

  test('returns null and non-object values unchanged', () => {
    expect(normalizeBooleans(null)).toBeNull();
    expect(normalizeBooleans('true')).toBe('true');
  });
});

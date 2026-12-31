import { describe, it, expect } from 'vitest';
import {
  formatQuantity,
  formatQuantityWithUnit,
  formatDate,
  formatCurrencyForLocale,
} from '../localeFormat';
import { formatXlm, formatFiat } from '../money';

/**
 * Shared locale formatter property tests.
 * Property 3: Display formatting purity — Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6
 * Property 4: Currency formatting precision — Validates: Requirements 3.3, 5.5
 */

// Bundled locales exercised by the properties below. Every assertion is
// written against the same Intl constructors the module uses, so locales the
// runtime ICU data does not distinguish still validate the delegation itself.
const LOCALES = ['en', 'sw', 'ha', 'ig'];

const QUANTITY_OPTIONS = {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
};

const DATE_OPTIONS = { year: 'numeric', month: 'short', day: 'numeric' };

/** Property 3: display formatting purity — Validates: Requirements 3.2, 3.6 */
describe('localeFormat input immutability', () => {
  const numericInputs = [
    12.5,
    0,
    -3.25,
    1234567.891,
    '42.75',
    '-0.5',
    25000000n,
    1n,
    -7000000n,
  ];

  it('leaves number, string and BigInt quantity inputs untouched', () => {
    for (const original of numericInputs) {
      const valueBefore = String(original);
      const typeBefore = typeof original;
      formatQuantity(original, 'en');
      formatQuantityWithUnit(original, 'kg', 'en');
      formatCurrencyForLocale(original, 'en', 'XLM');
      expect(String(original)).toBe(valueBefore);
      expect(typeof original).toBe(typeBefore);
      expect(original).toBe(original);
    }
  });

  it('keeps BigInt stroops values bit-identical after currency formatting', () => {
    for (const stroops of [25000000n, 1n, -7000000n, 12345678901234n]) {
      const snapshot = stroops;
      formatCurrencyForLocale(stroops, 'sw', 'XLM');
      expect(stroops).toBe(snapshot);
      expect(typeof stroops).toBe('bigint');
    }
  });

  it('leaves Date objects referentially and temporally unchanged', () => {
    const date = new Date('2024-03-05T10:20:30.000Z');
    const timeBefore = date.getTime();
    for (const locale of LOCALES) {
      formatDate(date, locale);
    }
    expect(date).toBe(date);
    expect(date instanceof Date).toBe(true);
    expect(date.getTime()).toBe(timeBefore);
  });

  it('does not mutate inputs when handed invalid values', () => {
    const invalid = [null, undefined, NaN, '', 'abc', Infinity];
    for (const value of invalid) {
      expect(() => {
        formatQuantity(value, 'en');
        formatQuantityWithUnit(value, 'kg', 'en');
        formatDate(value, 'en');
        formatCurrencyForLocale(value, 'en', 'XLM');
      }).not.toThrow();
      expect(value).toBe(value);
    }
  });
});

/** Locale-aware quantity rendering — Validates: Requirements 3.1, 3.4 */
describe('formatQuantity', () => {
  it('matches Intl.NumberFormat grouping for every bundled locale', () => {
    for (const locale of LOCALES) {
      for (const value of [1234567.5, 0.125, 12.5, 300]) {
        expect(formatQuantity(value, locale)).toBe(
          new Intl.NumberFormat(locale, QUANTITY_OPTIONS).format(value)
        );
      }
    }
  });

  it('trims trailing fraction zeros down to at most three fraction digits', () => {
    expect(formatQuantity(12.5, 'en')).toBe('12.5');
    expect(formatQuantity(12.5, 'en')).not.toContain('12.500');
    expect(formatQuantity(300, 'en')).toBe('300');
    expect(formatQuantity(0.125, 'en')).toBe('0.125');
  });

  it('groups whole-number quantities per locale', () => {
    expect(formatQuantity(1234567, 'en')).toBe('1,234,567');
  });

  it('accepts numeric strings and BigInt quantities', () => {
    expect(formatQuantity('42.75', 'en')).toBe('42.75');
    expect(formatQuantity(25000000n, 'en')).toBe(formatQuantity(25000000, 'en'));
  });

  it('returns the empty-string fallback for unusable inputs', () => {
    for (const value of [null, undefined, NaN, '', 'abc', Infinity, -Infinity, {}]) {
      expect(formatQuantity(value, 'en')).toBe('');
    }
  });

  it('falls back to runtime default formatting for unknown locale tags', () => {
    expect(formatQuantity(1234.5, 'xx-INVALID')).toBe(
      new Intl.NumberFormat(undefined, QUANTITY_OPTIONS).format(1234.5)
    );
  });
});

/** Locale-aware quantity-with-unit rendering — Validates: Requirements 3.1, 3.4 */
describe('formatQuantityWithUnit', () => {
  it('joins the formatted quantity and unit with a single space', () => {
    expect(formatQuantityWithUnit(12.5, 'kg', 'en')).toBe(
      `${formatQuantity(12.5, 'en')} kg`
    );
    expect(formatQuantityWithUnit(3, 'unit', 'en')).toBe('3 unit');
  });

  it('returns the bare quantity when the unit is missing or blank', () => {
    expect(formatQuantityWithUnit(12.5, undefined, 'en')).toBe('12.5');
    expect(formatQuantityWithUnit(12.5, '', 'en')).toBe('12.5');
    expect(formatQuantityWithUnit(12.5, '   ', 'en')).toBe('12.5');
  });

  it('returns the empty-string fallback when the quantity is unusable', () => {
    expect(formatQuantityWithUnit(null, 'kg', 'en')).toBe('');
    expect(formatQuantityWithUnit(NaN, 'kg', 'en')).toBe('');
  });

  it('formats per locale for every bundled locale', () => {
    for (const locale of LOCALES) {
      expect(formatQuantityWithUnit(1234567.5, 'kg', locale)).toBe(
        `${formatQuantity(1234567.5, locale)} kg`
      );
    }
  });
});

/** Locale-aware date rendering — Validates: Requirements 3.4, 3.5 */
describe('formatDate', () => {
  const TIMESTAMP = Date.UTC(2024, 2, 5, 10, 20, 30);

  it('matches Intl.DateTimeFormat output for every bundled locale', () => {
    const date = new Date(TIMESTAMP);
    for (const locale of LOCALES) {
      expect(formatDate(date, locale)).toBe(
        new Intl.DateTimeFormat(locale, DATE_OPTIONS).format(date)
      );
      expect(formatDate(TIMESTAMP, locale)).toBe(
        new Intl.DateTimeFormat(locale, DATE_OPTIONS).format(new Date(TIMESTAMP))
      );
    }
  });

  it('produces non-empty distinct-from-raw display strings', () => {
    for (const locale of LOCALES) {
      const out = formatDate(new Date(TIMESTAMP), locale);
      expect(typeof out).toBe('string');
      expect(out.length).toBeGreaterThan(0);
      expect(out).toContain('2024');
    }
  });

  it('renders at least one locale differently from English where ICU supports it', () => {
    const en = formatDate(new Date(TIMESTAMP), 'en');
    const others = ['sw', 'ha', 'ig'].map((l) => formatDate(new Date(TIMESTAMP), l));
    expect(others.some((out) => out !== en)).toBe(true);
  });

  it('returns the em-dash fallback for null, undefined and invalid dates', () => {
    expect(formatDate(null, 'en')).toBe('—');
    expect(formatDate(undefined, 'en')).toBe('—');
    expect(formatDate(new Date('not-a-date'), 'en')).toBe('—');
    expect(formatDate('garbage', 'en')).toBe('—');
    expect(formatDate(NaN, 'en')).toBe('—');
  });

  it('never throws for any invalid input shape', () => {
    for (const value of [null, undefined, NaN, '', {}, [], '2024-13-45']) {
      expect(() => formatDate(value, 'en')).not.toThrow();
    }
  });
});

/** Property 4: currency formatting precision — Validates: Requirements 3.3, 3.6 */
describe('formatCurrencyForLocale', () => {
  it('returns exactly the formatXlm output for XLM amounts in every locale', () => {
    const amounts = ['12.34567', '0.0000001', '1000000', 42.5, '0', 25000000n, -0.5];
    for (const locale of LOCALES) {
      for (const amount of amounts) {
        expect(formatCurrencyForLocale(amount, locale, 'XLM')).toBe(
          formatXlm(amount, locale)
        );
      }
    }
  });

  it('defaults to XLM rendering when no currency is given', () => {
    for (const locale of LOCALES) {
      expect(formatCurrencyForLocale('12.34567', locale)).toBe(
        formatXlm('12.34567', locale)
      );
    }
  });

  it('treats BigInt inputs as stroops exactly like formatXlm does', () => {
    for (const locale of LOCALES) {
      expect(formatCurrencyForLocale(25000000n, locale, 'XLM')).toBe(
        formatXlm(25000000n, locale)
      );
      expect(formatCurrencyForLocale(25000000n, locale)).toBe('2.5');
    }
  });

  it('returns exactly the formatFiat output for fiat currencies', () => {
    for (const locale of LOCALES) {
      expect(formatCurrencyForLocale(19.99, locale, 'USD')).toBe(
        formatFiat(19.99, locale, 'USD')
      );
      expect(formatCurrencyForLocale('1234.5', locale, 'EUR')).toBe(
        formatFiat('1234.5', locale, 'EUR')
      );
    }
  });

  it('returns the empty-string fallback for malformed amounts and fiat strings', () => {
    for (const value of [null, undefined, NaN, '', 'abc', '12.34.56', {}, Infinity]) {
      expect(formatCurrencyForLocale(value, 'en', 'XLM')).toBe('');
      expect(formatCurrencyForLocale(value, 'en', 'USD')).toBe('');
      expect(formatCurrencyForLocale('not-a-number', 'en', 'USD')).toBe('');
    }
  });

  it('never throws, including for unusable currency codes', () => {
    expect(() => formatCurrencyForLocale(5, 'en', 'NOPE')).not.toThrow();
    expect(() => formatCurrencyForLocale('bad', 'en', 'XLM')).not.toThrow();
  });
});

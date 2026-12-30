import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

// The hook only consumes react-i18next to read the active language; the
// mocked useTranslation keeps the suite pure and lets each case pin the
// language the bound formatters must resolve.
const language = vi.hoisted(() => ({ current: 'en' }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: language.current } }),
}));

import { useLocaleFormatters } from '../useLocaleFormat';
import {
  formatQuantity,
  formatQuantityWithUnit,
  formatDate,
  formatCurrencyForLocale,
} from '../../utils/localeFormat';
import { formatXlm } from '../../utils/money';

/** Hook binding of shared formatters to the active locale — Validates: Requirements 3.1, 3.3, 5.5 */
describe('useLocaleFormatters', () => {
  beforeEach(() => {
    language.current = 'en';
  });

  it('exposes the active locale and the four bound formatters', () => {
    const { result } = renderHook(() => useLocaleFormatters());
    expect(result.current.locale).toBe('en');
    expect(typeof result.current.formatQuantity).toBe('function');
    expect(typeof result.current.formatQuantityWithUnit).toBe('function');
    expect(typeof result.current.formatDate).toBe('function');
    expect(typeof result.current.formatCurrencyForLocale).toBe('function');
  });

  it('binds every formatter to the active language', () => {
    language.current = 'sw';
    const { result } = renderHook(() => useLocaleFormatters());
    expect(result.current.locale).toBe('sw');
    let quantity;
    let withUnit;
    let date;
    let currency;
    act(() => {
      quantity = result.current.formatQuantity(1234567.5);
      withUnit = result.current.formatQuantityWithUnit(12.5, 'kg');
      date = result.current.formatDate(new Date(Date.UTC(2024, 2, 5)));
      currency = result.current.formatCurrencyForLocale('12.34567', 'XLM');
    });
    expect(quantity).toBe(formatQuantity(1234567.5, 'sw'));
    expect(withUnit).toBe(formatQuantityWithUnit(12.5, 'kg', 'sw'));
    expect(date).toBe(formatDate(new Date(Date.UTC(2024, 2, 5)), 'sw'));
    expect(currency).toBe(formatXlm('12.34567', 'sw'));
  });

  it('renders locale-appropriate output for each bundled locale', () => {
    for (const locale of ['en', 'sw', 'ha', 'ig']) {
      language.current = locale;
      const { result } = renderHook(() => useLocaleFormatters());
      expect(result.current.locale).toBe(locale);
      let quantity;
      let currency;
      act(() => {
        quantity = result.current.formatQuantity(1234567.5);
        currency = result.current.formatCurrencyForLocale('12.34567', 'XLM');
      });
      expect(quantity).toBe(formatQuantity(1234567.5, locale));
      expect(currency).toBe(formatCurrencyForLocale('12.34567', locale, 'XLM'));
    }
  });

  it('keeps the documented fallbacks through the bound formatters', () => {
    language.current = 'ha';
    const { result } = renderHook(() => useLocaleFormatters());
    let missingDate;
    let missingQuantity;
    act(() => {
      missingDate = result.current.formatDate(null);
      missingQuantity = result.current.formatQuantity(NaN);
    });
    expect(missingDate).toBe('—');
    expect(missingQuantity).toBe('');
  });

  it('defaults to the English locale when the language is missing', () => {
    language.current = undefined;
    const { result } = renderHook(() => useLocaleFormatters());
    expect(result.current.locale).toBe('en');
    let quantity;
    act(() => {
      quantity = result.current.formatQuantity(1234567);
    });
    expect(quantity).toBe(formatQuantity(1234567, 'en'));
  });
});

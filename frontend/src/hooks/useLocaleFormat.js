import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatQuantity,
  formatQuantityWithUnit,
  formatDate,
  formatDateTime,
  formatCurrencyForLocale,
} from '../utils/localeFormat';

/**
 * Resolve the active i18next language to a concrete locale code for Intl.
 * i18next may expose region-qualified tags ('en-US'); Intl accepts them as-is,
 * so only a missing/empty language needs the 'en' default.
 * @param {string} language
 * @returns {string}
 */
function resolveLocale(language) {
  const code = String(language ?? '').trim();
  return code || 'en';
}

/**
 * React adapter binding the pure locale formatters to the active i18next
 * language. Consumers re-render with the new locale on language change
 * without a page reload, because useTranslation() subscribes them to
 * languageChanged and every bound formatter depends on the resolved locale.
 *
 * @returns {{
 *   locale: string,
 *   formatQuantity: (value: number|string|bigint) => string,
 *   formatQuantityWithUnit: (value: number|string|bigint, unit?: string) => string,
 *   formatDate: (value: Date|string|number) => string,
 *   formatDateTime: (value: Date|string|number) => string,
 *   formatCurrencyForLocale: (value: number|string|bigint, currency?: string) => string,
 * }}
 */
export function useLocaleFormatters() {
  const { i18n } = useTranslation();
  const locale = resolveLocale(i18n?.language);

  const boundFormatQuantity = useCallback((value) => formatQuantity(value, locale), [locale]);
  const boundFormatQuantityWithUnit = useCallback(
    (value, unit) => formatQuantityWithUnit(value, unit, locale),
    [locale]
  );
  const boundFormatDate = useCallback((value) => formatDate(value, locale), [locale]);
  const boundFormatDateTime = useCallback((value) => formatDateTime(value, locale), [locale]);
  const boundFormatCurrencyForLocale = useCallback(
    (value, currency) => formatCurrencyForLocale(value, locale, currency),
    [locale]
  );

  return {
    locale,
    formatQuantity: boundFormatQuantity,
    formatQuantityWithUnit: boundFormatQuantityWithUnit,
    formatDate: boundFormatDate,
    formatDateTime: boundFormatDateTime,
    formatCurrencyForLocale: boundFormatCurrencyForLocale,
  };
}

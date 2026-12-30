import { describe, it, expect, beforeAll } from 'vitest';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import ha from '../i18n/ha.json';

/**
 * Hausa locale bundle property tests.
 * Property 1: Locale bundle parity and placeholder preservation — Validates: Requirements 1.1, 1.7, 5.1
 * Property 2: Plural rendering across new locales — Validates: Requirements 1.6, 5.2
 */

const { getKeys, getMissingKeys } = require('../../scripts/i18n-sync-utils');

function getNestedValue(bundle, path) {
  return path
    .split('.')
    .reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), bundle);
}

function getPlaceholderNames(value) {
  if (typeof value !== 'string') return [];
  const names = [];
  const pattern = /\{\{\s*(\w+)\s*\}\}/g;
  let match;
  while ((match = pattern.exec(value)) !== null) names.push(match[1]);
  return [...new Set(names)].sort();
}

let testI18n;

beforeAll(async () => {
  testI18n = i18n.createInstance();
  await testI18n.use(initReactI18next).init({
    resources: {
      en: { translation: en },
      ha: { translation: ha },
    },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
  });
});

describe('Hausa locale bundle (#440)', () => {
  describe('key parity', () => {
    it('ha.json has every key present in en.json', () => {
      expect(getMissingKeys(en, ha)).toEqual([]);
    });

    it('ha.json introduces no keys absent from en.json', () => {
      const enKeys = new Set(getKeys(en));
      const extra = getKeys(ha).filter((key) => !enKeys.has(key));
      expect(extra).toEqual([]);
    });

    it('ha.json provides both plural suffixes for each English plural family', () => {
      const families = [
        ...new Set(
          getKeys(en)
            .filter((key) => key.endsWith('_one') || key.endsWith('_other'))
            .map((key) => key.replace(/_(one|other)$/, ''))
        ),
      ];
      expect(families).toEqual(['pagination.resultCount', 'deliveryWindow.remaining']);
      for (const family of families) {
        expect(getNestedValue(ha, `${family}_one`)).toBeDefined();
        expect(getNestedValue(ha, `${family}_other`)).toBeDefined();
      }
    });
  });

  describe('placeholder parity', () => {
    it('every shared key keeps the exact English {{placeholder}} token set', () => {
      const mismatches = getKeys(en).flatMap((key) => {
        const enTokens = getPlaceholderNames(getNestedValue(en, key));
        const haTokens = getPlaceholderNames(getNestedValue(ha, key));
        return enTokens.join(',') === haTokens.join(',') ? [] : [key];
      });
      expect(mismatches).toEqual([]);
    });
  });

  describe('plural rendering in Hausa', () => {
    it('renders singular (sakamako) for count=1', () => {
      testI18n.changeLanguage('ha');
      expect(testI18n.t('pagination.resultCount', { count: 1 })).toBe('sakamako 1');
    });

    it('renders plural (sakamakoni) for count=0', () => {
      testI18n.changeLanguage('ha');
      expect(testI18n.t('pagination.resultCount', { count: 0 })).toBe('sakamakoni 0');
    });

    it('renders plural (sakamakoni) for a many count', () => {
      testI18n.changeLanguage('ha');
      expect(testI18n.t('pagination.resultCount', { count: 10 })).toBe('sakamakoni 10');
    });

    it('never renders the raw key path for plural counts', () => {
      testI18n.changeLanguage('ha');
      expect(testI18n.t('pagination.resultCount', { count: 3 })).not.toBe('pagination.resultCount');
    });
  });

  describe('interpolation in Hausa', () => {
    it('substitutes provided values into a Hausa string with placeholders', () => {
      testI18n.changeLanguage('ha');
      const rendered = testI18n.t('dashboard.myListings', { count: 7 });
      expect(rendered).toContain('7');
      expect(rendered).not.toContain('{{count}}');
    });

    it('substitutes multiple distinct placeholders', () => {
      testI18n.changeLanguage('ha');
      const rendered = testI18n.t('dashboard.productPhotos', { count: 2, max: 6 });
      expect(rendered).toContain('2');
      expect(rendered).toContain('6');
      expect(rendered).not.toContain('{{count}}');
      expect(rendered).not.toContain('{{max}}');
    });

    it('substitutes a string placeholder', () => {
      testI18n.changeLanguage('ha');
      const rendered = testI18n.t('marketplace.by', { name: 'Amina' });
      expect(rendered).toContain('Amina');
      expect(rendered).not.toContain('{{name}}');
    });
  });

  describe('fallback to English', () => {
    it('falls back to the English value for a key missing from a partial Hausa bundle', async () => {
      const partialHa = JSON.parse(JSON.stringify(ha));
      delete partialHa.common.loading;

      const fallbackI18n = i18n.createInstance();
      await fallbackI18n.use(initReactI18next).init({
        resources: { en: { translation: en }, ha: { translation: partialHa } },
        lng: 'ha',
        fallbackLng: 'en',
        interpolation: { escapeValue: false },
      });

      expect(fallbackI18n.t('common.loading')).toBe(en.common.loading);
      expect(fallbackI18n.t('common.loading')).not.toBe('common.loading');
    });
  });
});

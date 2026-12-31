import { describe, it, expect } from 'vitest';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import sw from '../i18n/sw.json';
import ar from '../i18n/ar.json';
import ha from '../i18n/ha.json';
import ig from '../i18n/ig.json';
const { getKeys, getMissingKeys } = require('../../scripts/i18n-sync-utils');

// Every bundled locale except the English source bundle, mirroring the list
// validated by frontend/scripts/check-i18n-sync.js.
const SYNCED_LOCALES = ['sw', 'ar', 'ha', 'ig'];
const BUNDLES = { sw, ar, ha, ig };

// i18next plural categories appear as leaf key suffixes (`_zero`, `_one`,
// `_two`, `_few`, `_many`, `_other`).
const PLURAL_KEY_PATTERN = /_(zero|one|two|few|many|other)$/;

// Initialize a test i18n instance with fallbackLng: 'en'
const testI18n = i18n.createInstance();
testI18n.use(initReactI18next).init({
  resources: { en: { translation: en }, sw: { translation: sw } },
  lng: 'sw',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

describe('i18n translation sync (#435)', () => {
  it('every bundled locale has all keys from en.json', () => {
    for (const locale of SYNCED_LOCALES) {
      expect(getMissingKeys(en, BUNDLES[locale])).toEqual([]);
    }
  });

  it('falls back to English text for a missing Swahili key', async () => {
    // Create instance with sw missing a key
    const partialSw = { ...sw, common: { ...sw.common } };
    delete partialSw.common.loading;

    const fallbackI18n = i18n.createInstance();
    await fallbackI18n.use(initReactI18next).init({
      resources: { en: { translation: en }, sw: { translation: partialSw } },
      lng: 'sw',
      fallbackLng: 'en',
      interpolation: { escapeValue: false },
    });

    // Should fall back to English value, not the key string
    expect(fallbackI18n.t('common.loading')).toBe(en.common.loading);
    expect(fallbackI18n.t('common.loading')).not.toBe('common.loading');
  });
});

// Per-locale parity guard backing the generalized check-i18n-sync.js CI step.
// Validates: Requirements 1.1, 2.1, 5.1
describe.each(SYNCED_LOCALES)('i18n bundle parity for %s.json', (locale) => {
  const bundle = BUNDLES[locale];

  it('contains every flattened key from en.json', () => {
    expect(getMissingKeys(en, bundle)).toEqual([]);
  });

  it('contains every plural-suffixed key from en.json', () => {
    const bundleKeys = new Set(getKeys(bundle));
    const pluralKeys = getKeys(en).filter((key) => PLURAL_KEY_PATTERN.test(key));
    expect(pluralKeys.length).toBeGreaterThan(0);
    const missingPluralKeys = pluralKeys.filter((key) => !bundleKeys.has(key));
    expect(missingPluralKeys).toEqual([]);
  });

  it('is flagged by getMissingKeys when a plural-suffixed key is absent', () => {
    // Mirrors what check-i18n-sync.js reports: a bundle cloned minus one
    // plural key must surface that exact key path as missing.
    const partial = JSON.parse(JSON.stringify(bundle));
    const pluralKeys = getKeys(partial).filter((key) => PLURAL_KEY_PATTERN.test(key));
    expect(pluralKeys.length).toBeGreaterThan(0);
    const targetKey = pluralKeys[0];
    const segments = targetKey.split('.');
    const leaf = segments.pop();
    const parent = segments.reduce((node, segment) => node[segment], partial);
    delete parent[leaf];
    expect(getMissingKeys(en, partial)).toContain(targetKey);
  });
});

describe('nested sync helpers', () => {
  it('flattens and compares nested fixture keys', () => {
    expect(getKeys({ a: { b: { c: 1 } }, list: [] })).toEqual(['a.b.c', 'list']);
    expect(getMissingKeys({ a: { b: 1 }, c: 2 }, { a: { b: 1 } })).toEqual(['c']);
    expect(getMissingKeys({ a: { b: 1 } }, { a: { b: 2 } })).toEqual([]);
  });

  it('reports plural-suffixed keys as missing when a target drops them', () => {
    const source = { search: { resultCount_one: '{{count}} result', resultCount_other: '{{count}} results' } };
    const target = { search: { resultCount_one: '{{count}} rafi' } };
    expect(getMissingKeys(source, target)).toEqual(['search.resultCount_other']);
  });
});

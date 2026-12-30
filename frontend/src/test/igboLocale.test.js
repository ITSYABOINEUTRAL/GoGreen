// Igbo locale bundle property tests — key parity, placeholder preservation,
// plural rendering and English fallback.
// **Validates: Requirements 2.1, 2.6, 2.7, 5.1, 5.2**
import { describe, it, expect, beforeAll } from 'vitest';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../i18n/en.json';
import ig from '../i18n/ig.json';

let testI18n;

/** Flattens a nested bundle into dotted key paths (mirrors scripts/i18n-sync-utils). */
function getKeys(obj, prefix = '') {
  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'object' && value !== null ? getKeys(value, path) : [path];
  });
}

/** Extracts the set of {{placeholder}} token names used by a translated value. */
function placeholders(value) {
  return new Set(String(value).match(/\{\{(\w+)\}\}/g) ?? []);
}

function lookup(bundle, path) {
  return path.split('.').reduce((node, segment) => (node ? node[segment] : undefined), bundle);
}

beforeAll(async () => {
  testI18n = i18n.createInstance();
  await testI18n.use(initReactI18next).init({
    resources: {
      en: { translation: en },
      ig: { translation: ig },
    },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
  });
});

describe('Igbo locale bundle (#443)', () => {
  describe('key parity', () => {
    it('ig.json contains every flattened key path from en.json', () => {
      const igKeys = new Set(getKeys(ig));
      const missing = getKeys(en).filter((key) => !igKeys.has(key));
      expect(missing).toEqual([]);
    });

    it('ig.json introduces no keys absent from en.json', () => {
      const enKeys = new Set(getKeys(en));
      const extra = getKeys(ig).filter((key) => !enKeys.has(key));
      expect(extra).toEqual([]);
    });

    it('plural-suffixed key families from en.json are present in ig.json', () => {
      for (const key of getKeys(en)) {
        if (/_(one|other)$/.test(key.split('.').pop())) {
          expect(lookup(ig, key)).toBeDefined();
        }
      }
    });
  });

  describe('placeholder parity', () => {
    it('every shared key uses the same {{placeholder}} token set as English', () => {
      for (const key of getKeys(en)) {
        const igValue = lookup(ig, key);
        expect(igValue).toBeDefined();
        expect([...placeholders(lookup(en, key))]).toEqual(
          expect.arrayContaining([...placeholders(igValue)])
        );
        expect(placeholders(igValue).size).toBe(placeholders(lookup(en, key)).size);
      }
    });
  });

  describe('plural rendering (Requirement 2.6)', () => {
    const pluralFamily = (baseKey, oneKey, otherKey, count) => {
      testI18n.changeLanguage('ig');
      const rendered = testI18n.t(baseKey, { count });
      const expected = [lookup(ig, oneKey), lookup(ig, otherKey)].map((value) =>
        value.replace('{{count}}', String(count))
      );
      return { rendered, expected };
    };

    it('renders Igbo text, never the raw key, for count=1 (pagination.resultCount)', () => {
      const { rendered, expected } = pluralFamily(
        'pagination.resultCount',
        'pagination.resultCount_one',
        'pagination.resultCount_other',
        1
      );
      expect(rendered).not.toBe('pagination.resultCount');
      expect(expected).toContain(rendered);
      expect(rendered).toContain('1');
    });

    it('renders Igbo text, never the raw key, for count=0 (pagination.resultCount)', () => {
      const { rendered, expected } = pluralFamily(
        'pagination.resultCount',
        'pagination.resultCount_one',
        'pagination.resultCount_other',
        0
      );
      expect(rendered).not.toBe('pagination.resultCount');
      expect(expected).toContain(rendered);
      expect(rendered).toContain('0');
    });

    it('renders Igbo text, never the raw key, for count>1 (pagination.resultCount)', () => {
      const { rendered, expected } = pluralFamily(
        'pagination.resultCount',
        'pagination.resultCount_one',
        'pagination.resultCount_other',
        7
      );
      expect(rendered).not.toBe('pagination.resultCount');
      expect(expected).toContain(rendered);
      expect(rendered).toContain('7');
    });

    it('renders Igbo text for deliveryWindow.remaining across counts 0, 1 and many', () => {
      for (const count of [0, 1, 12]) {
        const { rendered, expected } = pluralFamily(
          'deliveryWindow.remaining',
          'deliveryWindow.remaining_one',
          'deliveryWindow.remaining_other',
          count
        );
        expect(rendered).not.toBe('deliveryWindow.remaining');
        expect(expected).toContain(rendered);
      }
    });
  });

  describe('interpolation (Requirement 2.7)', () => {
    it('substitutes provided values into an Igbo string with placeholders', () => {
      testI18n.changeLanguage('ig');
      expect(testI18n.t('marketplace.by', { name: 'Adaeze' })).toBe(
        ig.marketplace.by.replace('{{name}}', 'Adaeze')
      );
      expect(testI18n.t('marketplace.by', { name: 'Adaeze' })).toContain('Adaeze');
    });

    it('substitutes multiple placeholders in an Igbo string', () => {
      testI18n.changeLanguage('ig');
      const rendered = testI18n.t('productDetail.orderInfo', { id: 321, price: '12.5' });
      expect(rendered).toContain('321');
      expect(rendered).toContain('12.5');
      expect(rendered).not.toContain('{{');
    });

    it('interpolates a nested auth placeholder key in Igbo', () => {
      testI18n.changeLanguage('ig');
      const rendered = testI18n.t('auth.passwordStrength.needs', {
        issues: 'mkpụrụedemede',
      });
      expect(rendered).toBe(ig.auth.passwordStrength.needs.replace('{{issues}}', 'mkpụrụedemede'));
    });
  });

  describe('English fallback', () => {
    it('falls back to the English value for a key missing from a partial Igbo bundle', async () => {
      const partialIg = JSON.parse(JSON.stringify(ig));
      delete partialIg.common.loading;

      const fallbackI18n = i18n.createInstance();
      await fallbackI18n.use(initReactI18next).init({
        resources: {
          en: { translation: en },
          ig: { translation: partialIg },
        },
        lng: 'ig',
        fallbackLng: 'en',
        interpolation: { escapeValue: false },
      });

      expect(fallbackI18n.t('common.loading')).toBe(en.common.loading);
      expect(fallbackI18n.t('common.loading')).not.toBe('common.loading');
    });
  });
});

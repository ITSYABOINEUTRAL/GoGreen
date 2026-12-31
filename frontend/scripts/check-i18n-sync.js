#!/usr/bin/env node
/**
 * CI script: fails if any bundled locale is missing keys present in en.json.
 * Usage: node scripts/check-i18n-sync.js
 */
const en = require('../src/i18n/en.json');
const { getMissingKeys } = require('./i18n-sync-utils');

const LOCALES = ['sw', 'ar', 'ha', 'ig'];

const failures = LOCALES.map((locale) => ({
  locale,
  missing: getMissingKeys(en, require(`../src/i18n/${locale}.json`)),
})).filter(({ missing }) => missing.length > 0);

if (failures.length > 0) {
  console.error('❌ locale bundles are missing the following keys from en.json:');
  for (const { locale, missing } of failures) {
    console.error(`  ${locale}.json:`);
    missing.forEach((k) => console.error(`    - ${k}`));
  }
  process.exit(1);
}

for (const locale of LOCALES) {
  console.log(`✅ ${locale}.json is in sync with en.json`);
}

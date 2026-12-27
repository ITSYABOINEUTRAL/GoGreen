function getKeys(object, prefix = '') {
  return Object.entries(object).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? getKeys(value, path) : [path];
  });
}

function getMissingKeys(source, target) {
  const targetKeys = new Set(getKeys(target));
  return getKeys(source).filter((key) => !targetKeys.has(key));
}

/**
 * Keys present in a locale bundle but absent from the source (en) bundle.
 * These are intentional fallback strings: i18next falls back to `en`, so they
 * are reported for review but never removed automatically.
 */
function getFallbackKeys(source, target) {
  const sourceKeys = new Set(getKeys(source));
  return getKeys(target).filter((key) => !sourceKeys.has(key));
}

/**
 * Keys present in the source locale but not referenced anywhere in the code.
 * Reported only — never deleted automatically.
 */
function getUnusedKeys(source, usedKeys) {
  const used = new Set(usedKeys);
  return getKeys(source).filter((key) => !used.has(key));
}

/**
 * Collects translation keys referenced from source files via t('key') / i18n.t('key').
 * Returns a sorted, de-duplicated array of key paths.
 */
function collectUsedKeys(files) {
  const used = new Set();
  const pattern = /\b(?:i18n\.)?t\(\s*['"`]([A-Za-z0-9_.-]+)['"`]/g;
  for (const { content } of files) {
    let match;
    while ((match = pattern.exec(content)) !== null) {
      used.add(match[1]);
    }
  }
  return [...used].sort();
}

module.exports = { getKeys, getMissingKeys, getFallbackKeys, getUnusedKeys, collectUsedKeys };

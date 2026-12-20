const UNIT_BASE = Object.freeze({
  kg: { family: 'mass', base: 1, label: 'kg' },
  g: { family: 'mass', base: 0.001, label: 'kg' },
  lb: { family: 'mass', base: 0.45359237, label: 'kg' },
  litre: { family: 'volume', base: 1, label: 'litre' },
  l: { family: 'volume', base: 1, label: 'litre' },
  ml: { family: 'volume', base: 0.001, label: 'litre' },
  unit: { family: 'count', base: 1, label: 'unit' },
  bunch: { family: 'count', base: 1, label: 'unit' },
  crate: { family: 'count', base: 1, label: 'unit' },
});

export const PRODUCE_UNITS = Object.keys(UNIT_BASE);

export function getNormalizedUnitPrice(price, amount, unit) {
  const definition = UNIT_BASE[String(unit || '').trim().toLowerCase()];
  const numericPrice = Number(price);
  const numericAmount = Number(amount);
  if (!definition || !Number.isFinite(numericPrice) || !Number.isFinite(numericAmount) || numericAmount <= 0) return null;
  return { price: numericPrice / (numericAmount * definition.base), unit: definition.label, family: definition.family };
}

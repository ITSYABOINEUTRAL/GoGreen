'use strict';

const UNITS = Object.freeze({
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

function normalizeUnit(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function unitPrice(price, amount, unit) {
  const key = normalizeUnit(unit);
  const definition = UNITS[key];
  if (!definition || !Number.isFinite(Number(price)) || !Number.isFinite(Number(amount)) || Number(amount) <= 0) return null;
  const normalizedAmount = Number(amount) * definition.base;
  return { amount: Number((Number(price) / normalizedAmount).toFixed(4)), unit: definition.label, family: definition.family };
}

module.exports = { UNITS, normalizeUnit, unitPrice };

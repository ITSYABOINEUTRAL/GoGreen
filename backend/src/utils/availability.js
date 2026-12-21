'use strict';

/**
 * Availability window of a listing.
 *
 *   upcoming   the window has not opened yet
 *   available  now is inside the window (or the listing has no window)
 *   ended      the window has closed
 *
 * Orders are accepted while a listing is `available`. A pre-order listing may
 * also be ordered while it is `upcoming`, since that is what a pre-order is.
 * No listing is orderable once it has `ended`.
 */

function toTime(value) {
  if (value === null || value === undefined || value === '') return null;
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : t;
}

function availabilityState(product, now = Date.now()) {
  const from = toTime(product && product.available_from);
  const until = toTime(product && product.available_until);
  if (until !== null && until < now) return 'ended';
  if (from !== null && from > now) return 'upcoming';
  return 'available';
}

function isPreorder(product) {
  const v = product && product.is_preorder;
  return v === true || v === 1 || v === '1';
}

/** true when an order for this listing may be placed right now. */
function canOrderNow(product, now = Date.now()) {
  const state = availabilityState(product, now);
  if (state === 'available') return true;
  return state === 'upcoming' && isPreorder(product);
}

module.exports = { availabilityState, canOrderNow, isPreorder };

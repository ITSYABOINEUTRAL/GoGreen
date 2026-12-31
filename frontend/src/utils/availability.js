// Availability window of a listing, mirrored from backend/src/utils/availability.js.
// Prefer the server's `availability_state`; compute it only when it is absent.
// Badge labels render their window dates through the shared locale-aware
// formatDate helper so marketplace surfaces show one consistent date shape.

import { formatDate } from './localeFormat';

export function availabilityState(product, now = Date.now()) {
  if (product && product.availability_state) return product.availability_state;
  const from = product?.available_from ? new Date(product.available_from).getTime() : null;
  const until = product?.available_until ? new Date(product.available_until).getTime() : null;
  if (until !== null && !Number.isNaN(until) && until < now) return 'ended';
  if (from !== null && !Number.isNaN(from) && from > now) return 'upcoming';
  return 'available';
}

export function isPreorder(product) {
  const v = product?.is_preorder;
  return v === true || v === 1 || v === '1';
}

/** Can a buyer order this listing right now? Pre-orders may be ordered before they open. */
export function canOrderNow(product, now = Date.now()) {
  const state = availabilityState(product, now);
  return state === 'available' || (state === 'upcoming' && isPreorder(product));
}

const STYLES = {
  available: { background: '#d8f3dc', color: '#2d6a4f' },
  upcoming: { background: '#fff3cd', color: '#856404' },
  ended: { background: '#f3f4f6', color: '#555' },
};

/** { label, style } for the badge, or null for a listing with no window. */
export function availabilityBadge(product, locale, now = Date.now()) {
  if (!product?.available_from && !product?.available_until) return null;
  const state = availabilityState(product, now);
  const fmt = (v) => formatDate(v, locale);
  let label;
  if (state === 'upcoming') label = `Opens ${fmt(product.available_from)}`;
  else if (state === 'ended') label = `Ended ${fmt(product.available_until)}`;
  else label = product.available_until ? `Available until ${fmt(product.available_until)}` : 'Available now';
  return { state, label, style: STYLES[state] };
}

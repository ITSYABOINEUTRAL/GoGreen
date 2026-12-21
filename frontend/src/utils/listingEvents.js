// Reports anonymous listing impressions and views for the farmer performance
// report. Each (type, product) gets one random event id per browser session,
// so a page refresh or a retry re-sends the same id and the server stores it
// once. Nothing identifying the visitor is sent. Failures are ignored: this
// must never get in the way of browsing.
const BASE = '/api/v1/listing-events';

function eventIdFor(type, productId) {
  const key = `ge:${type}:${productId}`;
  try {
    let id = sessionStorage.getItem(key);
    if (!id) {
      id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
}

function send(type, productIds) {
  const ids = [...new Set(productIds)].filter((id) => Number.isInteger(id) && id > 0).slice(0, 50);
  if (ids.length === 0) return;
  const body = JSON.stringify({ type, events: ids.map((product_id) => ({ product_id, event_id: eventIdFor(type, product_id) })) });
  try {
    fetch(BASE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch {
    // ignore
  }
}

export function trackImpressions(productIds) {
  send('impression', productIds);
}

export function trackView(productId) {
  send('view', [Number(productId)]);
}

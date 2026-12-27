import { showToast } from '../utils/toast';
import { getErrorMessage } from '../utils/errorMessages';

const BASE = '/api/v1';

// #117: default client-side request timeout. Without this, a hung backend
// (or a stalled Stellar-dependent route) left the UI loading forever with
// no way to cancel — errorMessages.js already had a 'timeout|timed out'
// entry implying this was expected, but nothing in the client could
// actually produce one.
const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Builds an AbortSignal that fires on whichever comes first: the given
 * timeout, or an abort on `externalSignal` (a caller-supplied signal,
 * still honoured independently of the timeout). Calling `abort(reason)`
 * with an Error sets `signal.reason` to that exact Error — fetch's
 * rejection *is* that reason in current runtimes — so the timeout path
 * naturally produces an Error whose message contains "timed out",
 * matching errorMessages.js's existing timeout entry, with no separate
 * AbortError-to-message translation needed. `cleanup()` must be called
 * in a `finally` so a resolved request never leaves a stray timer that
 * could abort something unrelated later.
 */
function withTimeout(timeoutMs, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => controller.abort(externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort(externalSignal.reason);
    else externalSignal.addEventListener('abort', onExternalAbort);
  }

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    },
  };
}

// Error message handed to callers when the refresh token is gone or rejected.
// The wording is what errorMessages.js maps to the user-facing session-expired copy.
const SESSION_EXPIRED = 'Session expired';

// A refresh that hangs (offline, proxy black hole) must not leave every queued
// 401 pending forever, so the single-flight refresh races this deadline.
export const REFRESH_TIMEOUT_MS = 10000;

let accessToken = null;
let loadingCallback = null;
let logoutCallback = null;
// The in-flight refresh, shared by every concurrent 401 (#1381).
let refreshPromise = null;
// Latched when a refresh fails so a burst of 401s ends the session once.
let sessionExpired = false;

export function setAccessToken(token) {
  accessToken = token;
  // A token in hand means a live session again, so re-arm the expiry notice.
  sessionExpired = false;
}

export function clearAccessToken() {
  accessToken = null;
}

// test-only: call in beforeEach to reset all module-level state between tests
export function __resetForTests() {
  accessToken = null;
  refreshPromise = null;
  sessionExpired = false;
}

export function setLoadingCallback(fn) {
  loadingCallback = typeof fn === 'function' ? fn : null;
}

export function setLogoutCallback(fn) {
  logoutCallback = typeof fn === 'function' ? fn : null;
}

function getCsrfToken() {
  const match = document.cookie
    .split(';')
    .find((c) => c.trim().startsWith('csrf_token='));
  return match ? match.trim().split('=')[1] : null;
}

// The backend serves the token at /api/v1/auth/csrf-token (and /api/csrf-token);
// there is no /api/v1/csrf-token (#1380).
export const CSRF_TOKEN_URL = `${BASE}/auth/csrf-token`;

let csrfReady = null;
/**
 * Makes sure the csrf_token cookie exists, fetching a fresh one when it is
 * missing (or always, with `force`). Throws a descriptive error when the
 * endpoint fails or doesn't set the cookie, instead of letting the next
 * mutation go out without X-CSRF-Token and die with a bare 403.
 */
export function ensureCsrfToken({ force = false } = {}) {
  if (!force && getCsrfToken()) return Promise.resolve();
  if (!csrfReady) {
    csrfReady = (async () => {
      let res;
      try {
        res = await fetch(`${BASE}/auth/csrf-token`, { credentials: 'include' });
      } catch (e) {
        throw new Error(`Could not fetch a CSRF token: ${e.message}`);
      }
      if (!res.ok) {
        throw new Error(`Could not fetch a CSRF token: ${CSRF_TOKEN_URL} returned HTTP ${res.status}`);
      }
      if (!getCsrfToken()) {
        throw new Error(`Could not fetch a CSRF token: ${CSRF_TOKEN_URL} did not set the csrf_token cookie`);
      }
    })().finally(() => {
      csrfReady = null;
    });
  }
  return csrfReady;
}

async function performRefresh(signal) {
  // The refresh endpoint is exempt from CSRF validation on the backend (#1363),
  // but sending the header anyway is harmless — fetch one if it is missing.
  // Best effort: if the token can't be fetched, the refresh call reports the failure.
  await ensureCsrfToken().catch(() => {});
  const csrfToken = getCsrfToken();
  const res = await fetch(`${BASE}/auth/refresh`, {
    method: 'POST',
    credentials: 'include',
    headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
    signal,
  });
  if (!res.ok) return null;
  const data = await res.json();
  if (!data?.token) return null;
  setAccessToken(data.token);
  return data.token;
}

/**
 * Single-flight access-token refresh (#1381).
 *
 * The backend rotates refresh tokens and treats a replay of an already-rotated
 * token as theft, revoking the whole family. So the burst of 401s a dashboard
 * load produces when the access token expires must not turn into one refresh
 * call per in-flight request: every caller awaits this same promise and then
 * retries once with the token it obtained, and only one POST /auth/refresh ever
 * goes out. Always resolves — a failure resolves to null — so no caller has to
 * handle a rejection and the flight is always cleared.
 */
function refreshAccessToken() {
  if (refreshPromise) return refreshPromise;

  const controller = new AbortController();
  let timer;
  const timedOut = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Token refresh timed out after ${REFRESH_TIMEOUT_MS}ms`));
    }, REFRESH_TIMEOUT_MS);
  });

  refreshPromise = Promise.race([performRefresh(controller.signal), timedOut])
    .catch(() => null)
    .finally(() => {
      clearTimeout(timer);
      refreshPromise = null;
    });
  return refreshPromise;
}

const MUTATING = ['POST', 'PUT', 'PATCH', 'DELETE'];
// Paths the backend also skips CSRF validation for. Must stay identical to
// EXEMPT_SUFFIXES in backend/src/middleware/csrf.js — the frontend and backend
// Docker build contexts are disjoint directories, so the two cannot import one
// shared module; instead backend/tests/csrf.test.js reads this file and fails if
// the lists ever drift (#1381, backend #1363).
//
// /auth/refresh and /auth/logout rely on the SameSite=Strict refresh-token
// cookie plus an Origin check in the auth routes instead of a CSRF token.
export const CSRF_EXEMPT = [
  '/auth/login',
  '/auth/register',
  '/auth/recover',
  '/auth/refresh',
  '/auth/logout',
];

function isCsrfFailure(status, data) {
  return status === 403 && /csrf token (missing|invalid)/i.test(String(data?.error || data?.message || ''));
}

/**
 * Ends the session after a refresh failed. Latched so the concurrent 401s that
 * triggered the failed refresh produce exactly one logoutCallback() and one
 * "Session expired" toast instead of one of each per request (#1381).
 */
function endSession() {
  clearAccessToken();
  if (sessionExpired) return;
  sessionExpired = true;
  showToast(getErrorMessage(new Error(SESSION_EXPIRED)), 'error');
  if (logoutCallback) logoutCallback();
}

// Exported (in addition to being used internally by every `api.*` method)
// so tests can exercise its timeout/abort behavior directly without
// needing a specific endpoint wrapper that happens to forward
// { timeoutMs, signal } through.

// Farm staff work "as" a farm by sending X-Farm-Id. Only the paths a staff
// role can ever use get the header; the server decides what is allowed.
const FARM_SCOPED_PREFIXES = ['/products', '/batches', '/calendar', '/harvest-plans', '/orders', '/analytics', '/listing-report'];
const FARM_KEY = 'gogreen:actingFarmId';

export function getActingFarmId() {
  try { return sessionStorage.getItem(FARM_KEY); } catch { return null; }
}

export function setActingFarmId(id) {
  try {
    if (id) sessionStorage.setItem(FARM_KEY, String(id));
    else sessionStorage.removeItem(FARM_KEY);
  } catch { /* storage unavailable: stay as the account owner */ }
}

export async function request(path, options = {}, retry = true, csrfRetry = true) {
  const method = (options.method || 'GET').toUpperCase();
  const needsCsrf = MUTATING.includes(method) && !CSRF_EXEMPT.includes(path);

  if (needsCsrf) await ensureCsrfToken();
  const csrfToken = needsCsrf ? getCsrfToken() : null;
  const isFormData = options.body instanceof FormData;

  if (loadingCallback && !options.silent) loadingCallback(true);
  const { signal, cleanup } = withTimeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal);
  try {
    const headers = {};
    if (!isFormData) headers['Content-Type'] = 'application/json';
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
    const actingFarm = getActingFarmId();
    if (actingFarm && FARM_SCOPED_PREFIXES.some((p) => path === p || path.startsWith(p + '/') || path.startsWith(p + '?'))) {
      headers['X-Farm-Id'] = actingFarm;
    }
    Object.assign(headers, options.headers || {});

    const res = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers,
      body: isFormData ? options.body : options.body ? JSON.stringify(options.body) : undefined,
      signal,
    });

    if (res.status === 401 && retry) {
      // Single-flight: concurrent 401s share one refresh and each retries once.
      // Once the session has ended, skip the refresh entirely — replaying the
      // refresh cookie is what trips the backend's reuse detection.
      const token = sessionExpired ? null : await refreshAccessToken();
      if (token) return request(path, options, false, csrfRetry);
      endSession();
      throw new Error(SESSION_EXPIRED);
    }

    const data = await res.json().catch(() => ({}));
    if (needsCsrf && csrfRetry && isCsrfFailure(res.status, data)) {
      // Cookie expired or was rotated elsewhere: fetch a fresh token once and retry.
      await ensureCsrfToken({ force: true });
      return request(path, options, retry, false);
    }
    if (!res.ok) {
      const err = new Error(data.message || data.error || 'Request failed');
      err.code = data.code;
      err.status = res.status;
      throw err;
    }
    return data;
  } finally {
    cleanup();
    if (loadingCallback && !options.silent) loadingCallback(false);
  }
}

/** UUID v4 for X-Idempotency-Key (backend requires v4, #1379). */
export function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function requireIdempotencyKey(idempotencyKey) {
  if (idempotencyKey) return idempotencyKey;
  const msg = 'placeOrder requires an idempotency key: generate one per checkout attempt and reuse it for retries';
  if (import.meta.env?.DEV) throw new Error(msg);
  // eslint-disable-next-line no-console
  console.warn(msg);
  return newIdempotencyKey();
}

function toQs(params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== '' && v != null);
  return entries.length ? `?${new URLSearchParams(entries).toString()}` : '';
}

export const api = {
  getProductPriceAlerts: () => request('/product-price-alerts'),
  saveProductPriceAlert: (body) => request('/product-price-alerts', { method: 'POST', body }),
  updateProductPriceAlert: (id, body) => request(`/product-price-alerts/${id}`, { method: 'PATCH', body }),
  deleteProductPriceAlert: (id) => request(`/product-price-alerts/${id}`, { method: 'DELETE' }),
  getFulfillmentSettings: (farmerId) => request(`/delivery-windows/settings${farmerId ? `?farmer_id=${encodeURIComponent(farmerId)}` : ''}`),
  saveFulfillmentSettings: (body) => request('/delivery-windows/settings', { method: 'PUT', body }),
  getDeliveryWindows: (farmerId) => request(`/delivery-windows?farmer_id=${encodeURIComponent(farmerId)}`),
  createDeliveryWindow: (body) => request('/delivery-windows', { method: 'POST', body }),
  getMyDeliveryWindows: () => request('/delivery-windows/mine'),
  updateDeliveryWindow: (id, body) => request(`/delivery-windows/${id}`, { method: 'PATCH', body }),
  reserveDeliverySlot: (windowId) => request(`/delivery-windows/${windowId}/reservations`, { method: 'POST' }),
  releaseDeliverySlot: (reservationId) => request(`/delivery-windows/reservations/${reservationId}`, { method: 'DELETE' }),
  getNetwork: () => request('/network'),
  register: (body) => request('/auth/register', { method: 'POST', body }),
  login: (body) => request('/auth/login', { method: 'POST', body }),
  // A bad MFA code is an expected 401 response, not a stale access token.
  login2FA: (body) => request('/auth/2fa/login', { method: 'POST', body }, false),
  logout: () => request('/auth/logout', { method: 'POST' }),
  refresh: () => refreshAccessToken(),
  getCurrentUser: () => request('/auth/me'),

  getProducts: (filters = {}) => request(`/products${toQs(filters)}`),
  getProductCarbon: (id, coords = {}) => request(`/products/${id}/carbon${toQs(coords)}`),
  getCart: () => request('/cart'),
  setCartItem: (productId, quantity) => request(`/cart/items/${productId}`, { method: 'PUT', body: { quantity } }),
  removeCartItem: (productId) => request(`/cart/items/${productId}`, { method: 'DELETE' }),
  reserveCartInventory: (items, reservation_id) => request('/cart/reservations', { method: 'POST', body: { items, reservation_id } }),
  releaseCartReservation: (reservationId) => request(`/cart/reservations/${reservationId}`, { method: 'DELETE' }),
  getCategories: () => request('/products/categories'),
  getProduct: (id, options) => request(`/products/${id}`, options),
  getProductVariants: (id) => request(`/products/${id}/variants`),
  getProductCarbon: (id) => request(`/products/${id}/carbon`),
  getCarbonInputs: () => request('/carbon-inputs'),
  saveCarbonInputs: (body) => request('/carbon-inputs', { method: 'PUT', body }),
  createProductVariant: (id, body) => request(`/products/${id}/variants`, { method: 'POST', body }),
  updateProductVariant: (id, variantId, body) => request(`/products/${id}/variants/${variantId}`, { method: 'PATCH', body }),
  deactivateProductVariant: (id, variantId) => request(`/products/${id}/variants/${variantId}`, { method: 'DELETE' }),
  createProduct: (body) => request('/products', { method: 'POST', body }),
  getMyProducts: () => request('/products/mine/list'),
  getHarvestBatches: () => request('/batches'),
  getBatchesByFarmer: (farmerId) => request(`/batches?farmer_id=${farmerId}`),
  createHarvestBatch: (body) => request('/batches', { method: 'POST', body }),
  getCategoryAliases: (category) => request(`/category-aliases${category ? `?category=${encodeURIComponent(category)}` : ''}`),
  getRegionAvailability: (id) => request(`/products/${id}/region-availability`),
  getProductDrafts: () => request('/product-drafts'),
  createProductDraft: (data) => request('/product-drafts', { method: 'POST', body: { data } }),
  saveProductDraft: (id, data) => request(`/product-drafts/${id}`, { method: 'PUT', body: { data } }),
  deleteProductDraft: (id) => request(`/product-drafts/${id}`, { method: 'DELETE' }),
  setBatchStatus: (id, status) => request(`/batches/${id}/status`, { method: 'PATCH', body: { status } }),
  getProductTrace: (id) => request(`/products/${id}/trace`),
  setBatchQuantity: (id, quantity) => request(`/batches/${id}/quantity`, { method: 'PATCH', body: { quantity } }),
  getBatchAllocations: (productId) => request(`/batch-allocations?product_id=${productId}`),
  setBatchAllocation: (body) => request('/batch-allocations', { method: 'PUT', body }),
  releaseBatchAllocation: (productId, batchId) => request(`/batch-allocations/${productId}/${batchId}`, { method: 'DELETE' }),
  restockProduct: (id, quantity) => request(`/products/${id}/restock`, { method: 'PATCH', body: { quantity } }),
  deleteProduct: (id) => request(`/products/${id}`, { method: 'DELETE' }),
  updateProduct: (id, body) => request(`/products/${id}`, { method: 'PATCH', body }),
  getProductReviews: (id) => request(`/products/${id}/reviews`),
  searchProducts: (q) => request(`/products/search?q=${encodeURIComponent(q)}`),
  getBundles: () => request('/bundles'),
  createBundle: (body) => request('/bundles', { method: 'POST', body }),
  deleteBundle: (id) => request(`/bundles/${id}`, { method: 'DELETE' }),
  purchaseBundle: (bundle_id, fulfillment = {}) => request('/bundles/purchase', { method: 'POST', body: { bundle_id, ...fulfillment } }),
  getBundleOrders: () => request('/bundles/orders'),

  // Price tiers
  getProductTiers: (id) => request(`/products/${id}/tiers`),
  getPriceHistory: (id, range) => request(`/products/${id}/price-history${range ? `?range=${range}` : ''}`),
  updateProductTiers: (id, tiers) => request(`/products/${id}/tiers`, { method: 'POST', body: { tiers } }),

  uploadProductImage: (file) => {
    const form = new FormData();
    form.append('image', file);
    return request('/products/upload-image', { method: 'POST', body: form });
  },

  uploadAvatar: (file) => {
    const form = new FormData();
    form.append('image', file);
    return request('/products/upload-image', { method: 'POST', body: form });
  },

  uploadProductVideo: (productId, file) => {
    const form = new FormData();
    form.append('video', file);
    return request(`/products/${productId}/video`, { method: 'POST', body: form });
  },
  getProductImages: (productId) => request(`/products/${productId}/images`),
  getRecommendations: () => request('/recommendations'),
  uploadProductImages: (productId, files) => {
    const form = new FormData();
    files.forEach((f) => form.append('images', f));
    return request(`/products/${productId}/images`, { method: 'POST', body: form });
  },
  deleteProductImage: (productId, imageId) => request(`/products/${productId}/images/${imageId}`, { method: 'DELETE' }),
  reorderProductImages: (productId, order) => request(`/products/${productId}/images/reorder`, { method: 'PATCH', body: { order } }),

  uploadProductsCsv: (file) => {
    const form = new FormData();
    form.append('file', file);
    return request('/products/bulk', { method: 'POST', body: form });
  },

  placeOrder: (body, idempotencyKey) =>
    request('/orders', {
      method: 'POST',
      body,
      headers: { 'X-Idempotency-Key': requireIdempotencyKey(idempotencyKey) },
    }),
  getOrders: (params = {}) => request(`/orders${toQs(params)}`),
  issueCarbonCertificate: (orderId) => request(`/orders/${orderId}/carbon-certificate`, { method: 'POST' }),
  getCertificate: (reference) => request(`/certificates/${encodeURIComponent(reference)}`),
  verifyCertificate: (reference) => request(`/certificates/${encodeURIComponent(reference)}/verify`),
  getSales: (params = {}) => request(`/orders/sales${toQs(params)}`),
  updateOrderStatus: (id, status) => request(`/orders/${id}/status`, { method: 'PATCH', body: { status } }),
  cancelOrder: (id) => request(`/orders/${id}/cancel`, { method: 'POST' }),
  updateFulfilledQuantity: (id, fulfilled_quantity) => request(`/orders/${id}/fulfillment`, { method: 'PATCH', body: { fulfilled_quantity } }),
  createFulfillmentEvent: (id, body) => request(`/orders/${id}/fulfillment-events`, { method: 'POST', body }),
  getFulfillmentEvents: (id) => request(`/orders/${id}/fulfillment-events`),

  fundEscrow: (orderId) => request(`/orders/${orderId}/escrow`, { method: 'POST' }),
  claimEscrow: (orderId) => request(`/orders/${orderId}/claim`, { method: 'POST' }),
  claimPreorder: (orderId) => request(`/orders/${orderId}/claim-preorder`, { method: 'POST' }),
  fileReturn: (orderId, reason) => request(`/orders/${orderId}/return`, { method: 'POST', body: { reason } }),
  downloadReceipt: async (orderId) => {
    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await fetch(`${BASE}/orders/${orderId}/receipt`, { credentials: 'include', headers });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.message || 'Download failed'); }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `receipt-${orderId}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  },
  exportOrders: async (format) => {
    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await fetch(`${BASE}/export/orders?format=${format}`, { credentials: 'include', headers });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.message || 'Export failed'); }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `orders-export.${format === 'pdf' ? 'pdf' : 'csv'}`;
    a.click();
    URL.revokeObjectURL(url);
  },
  approveReturn: (orderId) => request(`/orders/${orderId}/return/approve`, { method: 'PATCH' }),
  rejectReturn: (orderId, reject_reason) => request(`/orders/${orderId}/return/reject`, { method: 'PATCH', body: { reject_reason } }),

  submitReview: (body) => request("/reviews", { method: "POST", body }),

  getWallet: () => request('/wallet'),
  getTransactions: () => request('/wallet/transactions'),
  fundWallet: () => request('/wallet/fund', { method: 'POST' }),
  sendXLM: (body) => request('/wallet/send', { method: 'POST', body }),
  addTrustline: (body) => request('/wallet/trustline', { method: 'POST', body }),
  removeTrustline: (body) => request('/wallet/trustline', { method: 'DELETE', body }),
  getWalletAssets: () => request('/wallet/assets'),
  getPathEstimate: (params) => request(`/wallet/path-estimate${toQs(params)}`),
  mergeWallet: (body) => request('/wallet/merge', { method: 'POST', body }),
  deleteAccount: (force) => request(`/auth/account${force ? '?force=true' : ''}`, { method: 'DELETE' }),
  // Streams need a short-lived, stream-scoped token in the URL (EventSource can't
  // send an Authorization header) instead of the long-lived access token, so it
  // doesn't leak into server/proxy logs, browser history, or Referer (#1170).
  getWalletStreamUrl: async () => {
    const { token } = await request('/auth/stream-token');
    return `/api/wallet/stream?token=${encodeURIComponent(token || '')}`;
  },
  getOrdersStreamUrl: async () => {
    const { token } = await request('/auth/stream-token');
    return `/api/orders/stream?token=${encodeURIComponent(token || '')}`;
  },
  getMessagesStreamUrl: () => `/api/messages/events?token=${encodeURIComponent(accessToken || '')}`,
  getStockStreamUrl: (productId) => `${BASE}/products/${encodeURIComponent(productId)}/stock-stream`,
  getUnreadMessageCount: () => request('/messages/unread-count'),

  getFarmer: (id) => request(`/farmers/${id}`),
  getFarmerFollowStatus: (farmerId) => request(`/farmers/${encodeURIComponent(farmerId)}/follow`),
  followFarmer: (farmerId, notifyListings = false) =>
    request(`/farmers/${encodeURIComponent(farmerId)}/follow`, {
      method: 'POST',
      body: { notify_listings: Boolean(notifyListings) },
    }),
  unfollowFarmer: (farmerId) =>
    request(`/farmers/${encodeURIComponent(farmerId)}/follow`, { method: 'DELETE' }),
  updateFarmerFollowPreferences: (farmerId, notifyListings) =>
    request(`/farmers/${encodeURIComponent(farmerId)}/follow`, {
      method: 'PATCH',
      body: { notify_listings: Boolean(notifyListings) },
    }),
  getFollowingFarmers: (params = {}) => request(`/farmers/following${toQs(params)}`),
  updateProfile: (body) => request('/auth/me', { method: 'PATCH', body }),
  updateFarmerProfile: (body) => request('/farmers/me', { method: 'PATCH', body }),

  addFavorite: (productId) => request('/favorites', { method: 'POST', body: { product_id: productId } }),
  removeFavorite: (productId) => request(`/favorites/${productId}`, { method: 'DELETE' }),
  getFavorites: (params = {}) => request(`/favorites${toQs(params)}`),
  checkFavorite: (productId) => request(`/favorites/check/${productId}`),
  getSavedSearches: () => request('/saved-searches'),
  createSavedSearch: (name, filters) => request('/saved-searches', { method: 'POST', body: { name, filters } }),
  deleteSavedSearch: (id) => request(`/saved-searches/${id}`, { method: 'DELETE' }),

  setStockAlert: (productId) => request(`/products/${productId}/alert`, { method: 'POST' }),
  removeStockAlert: (productId) => request(`/products/${productId}/alert`, { method: 'DELETE' }),
  getMyAlert: (productId) => request(`/products/${productId}/alert/status`),

  joinWaitlist: (productId, body) => request(`/products/${productId}/waitlist`, { method: 'POST', body }),
  leaveWaitlist: (productId) => request(`/products/${productId}/waitlist`, { method: 'DELETE' }),
  getWaitlistStatus: (productId) => request(`/products/${productId}/waitlist/status`),

  getXlmRate: () => request('/rates/xlm-usd'),
  getMarketRate: () => request('/market/xlm-usdc'),
  bulkUpdatePrices: (updates, adjustment_percent) =>
    request('/products/bulk-price', { method: 'PATCH', body: { updates, adjustment_percent } }),

  getOrderQuote: (params) => request(`/orders/quote?${new URLSearchParams(params).toString()}`),
  adjustStock: (id, body) => request(`/products/${id}/adjust-stock`, { method: 'POST', body }),
  getInventoryAdjustments: (id, page = 1) => request(`/products/${id}/adjustments?page=${page}`),
  bulkEditListings: (body) => request('/products/bulk-edit', { method: 'POST', body }),
  getListingHistory: (params = {}) => {
    const qs = new URLSearchParams(params).toString();
    return request(`/products/history${qs ? `?${qs}` : ''}`);
  },

  getAnalytics: () => request('/analytics/farmer'),
  getForecast: () => request('/analytics/farmer/forecast'),
  getWaitlistAnalytics: () => request('/analytics/farmer/waitlist'),
  getCarbonSummary: () => request('/analytics/farmer/carbon'),


  createAddress: (body) => request('/addresses', { method: 'POST', body }),
  updateAddress: (id, body) => request(`/addresses/${id}`, { method: 'PUT', body }),
  deleteAddress: (id) => request(`/addresses/${id}`, { method: 'DELETE' }),
  setDefaultAddress: (id) => request(`/addresses/${id}/default`, { method: 'PATCH' }),

  adminGetUsers: (page = 1, filters = {}) => {
    const qs = new URLSearchParams({ page });
    if (filters.search) qs.append('search', filters.search);
    if (filters.role) qs.append('role', filters.role);
    if (filters.verified) qs.append('verified', filters.verified);
    if (filters.banned) qs.append('banned', filters.banned);
    return request(`/admin/users?${qs}`);
  },
  adminGetOrders: (page = 1) => request(`/admin/orders?page=${page}`),
  adminDeactivateUser: (id) => request(`/admin/users/${id}`, { method: 'DELETE' }),
  adminBanUser: (id, reason) => request(`/admin/users/${id}/ban`, { method: 'POST', body: { reason } }),
  adminUnbanUser: (id) => request(`/admin/users/${id}/ban`, { method: 'DELETE' }),
  adminGetStats: () => request('/admin/stats'),
  adminGetDisputes: () => request('/disputes'),
  adminResolveDispute: (id, body) => request(`/disputes/${id}/resolve`, { method: 'PATCH', body }),
  getMyDisputes: () => request('/disputes/mine'),
  cancelDispute: (id) => request(`/disputes/${id}/cancel`, { method: 'PATCH' }),
  adminGetContracts: (qs = '') => request(`/admin/contracts${qs}`),
  adminRegisterContract: (body) => request('/admin/contracts', { method: 'POST', body }),
  adminDeployContract: (formData) => request('/admin/contracts/deploy', { method: 'POST', body: formData }),
  adminDeregisterContract: (id) => request(`/admin/contracts/${id}`, { method: 'DELETE' }),
  adminGetContractUpgrades: (registryId) => request(`/admin/contracts/${registryId}/upgrades`),
  adminRecordContractUpgrade: (registryId, body) =>
    request(`/admin/contracts/${registryId}/upgrade`, { method: 'POST', body }),
  adminGetContractAcl: (registryId) => request(`/admin/contracts/${registryId}/acl`),
  adminGrantContractAcl: (registryId, body) => request(`/admin/contracts/${registryId}/acl`, { method: 'POST', body }),
  adminRevokeContractAcl: (registryId, address) => request(`/admin/contracts/${registryId}/acl/${encodeURIComponent(address)}`, { method: 'DELETE' }),
  adminCompareContractVersions: (registryId, v1, v2) =>
    request(`/admin/contracts/${registryId}/compare?v1=${encodeURIComponent(v1)}&v2=${encodeURIComponent(v2)}`),
  adminGetCarbonProjects: (status) => request(`/admin/carbon-projects${status ? `?status=${status}` : ''}`),
  adminGetCarbonProject: (id) => request(`/admin/carbon-projects/${id}`),
  adminReviewCarbonProject: (id, body) => request(`/admin/carbon-projects/${id}/review`, { method: 'POST', body }),
  adminGetContractAlerts: (acknowledged) => request(`/admin/contract-alerts${acknowledged !== undefined ? `?acknowledged=${acknowledged}` : ''}`),
  adminAcknowledgeContractAlert: (id) => request(`/admin/contract-alerts/${id}/acknowledge`, { method: 'PATCH' }),
  adminGetContractInvocations: (registryId, params = {}) => request(`/admin/contracts/${registryId}/invocations${toQs(params)}`),

  getBundleDiscounts: () => request('/farmers/me/bundle-discounts'),
  createBundleDiscount: (body) => request('/farmers/me/bundle-discounts', { method: 'POST', body }),
  updateBundleDiscount: (id, body) => request(`/farmers/me/bundle-discounts/${id}`, { method: 'PUT', body }),
  deleteBundleDiscount: (id) => request(`/farmers/me/bundle-discounts/${id}`, { method: 'DELETE' }),
  adminExportContractState: async (registryId, format = 'json', sinceLedger) => {
    const qs = new URLSearchParams({ format });
    if (sinceLedger != null && sinceLedger !== '') qs.set('since_ledger', sinceLedger);
    const headers = { Authorization: `Bearer ${accessToken}` };
    const res = await fetch(`${BASE}/admin/contracts/${registryId}/state/export?${qs}`, { headers });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.error || `Export failed (${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `contract-state-${registryId}-${new Date().toISOString().slice(0, 10)}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  },

  getAddresses: () => request('/addresses'),

  // Reuse the original attempt's key so the confirmed retry is the same order (#1379).
  placeOrderWithBudgetOverride: (body, idempotencyKey) =>
    request('/orders', {
      method: 'POST',
      body: { ...body, budget_override_confirmed: true },
      headers: { 'X-Idempotency-Key': requireIdempotencyKey(idempotencyKey) },
    }),
  getOrderStatus: (id) => request(`/orders/${id}/status`, { silent: true }),
  getOrderPaymentLink: (orderId) => request(`/orders/${orderId}/payment-link`),
  getOrderPaymentLinkQr: (orderId) => `/api/orders/${orderId}/payment-link/qr`,

  getAuctions: () => request('/auctions'),
  getAuction: (id) => request(`/auctions/${id}`),
  createAuction: (body) => request('/auctions', { method: 'POST', body }),
  placeBid: (id, body) => request(`/auctions/${id}/bid`, { method: 'POST', body }),
  getAuctionBids: (id) => request(`/auctions/${id}/bids`),
  endAuction: (id) => request(`/auctions/${id}/end`, { method: 'PATCH' }),

  setFlashSale: (id, body) => request(`/products/${id}/flash-sale`, { method: 'PATCH', body }),
  cancelFlashSale: (id) => request(`/products/${id}/flash-sale`, { method: 'DELETE' }),
  getProductShareMeta: (id) => request(`/products/${id}/share`),
  trackShareEvent: (id, platform) => request(`/products/${id}/share`, { method: 'POST', body: { platform } }),

  getContractState: (contractId, prefix) => request(`/contracts/${contractId}/state${prefix ? `?prefix=${encodeURIComponent(prefix)}` : ''}`),
  simulateContractCall: (contractId, method, args = []) =>
    request(`/contracts/${contractId}/simulate`, { method: 'POST', body: { method, args } }),
  getBudget: () => request('/wallet/budget'),
  setBudget: (monthly_budget) => request('/wallet/budget', { method: 'PATCH', body: { monthly_budget } }),

  // Farm staff
  getFarmTeam: () => request('/farm-team'),
  inviteFarmStaff: (email, roles) => request('/farm-team/invitations', { method: 'POST', body: { email, roles } }),
  updateFarmStaff: (id, roles) => request(`/farm-team/${id}`, { method: 'PATCH', body: { roles } }),
  removeFarmStaff: (id) => request(`/farm-team/${id}`, { method: 'DELETE' }),
  getFarmActivity: () => request('/farm-team/activity'),
  getMyFarmMemberships: () => request('/farm-team/memberships'),
  acceptFarmInvitation: (token) => request('/farm-team/accept', { method: 'POST', body: { token } }),

  getListingReport: (params = {}) => request(`/listing-report${toQs(params)}`),
  getReconciliation: (params = {}) => request(`/reconciliation${toQs(params)}`),
  downloadReconciliationCsv: async (params = {}) => {
    const headers = {};
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
    const res = await fetch(`${BASE}/reconciliation${toQs({ ...params, format: 'csv' })}`, { credentials: 'include', headers });
    if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.message || d.error || 'Download failed'); }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = `reconciliation-${params.from}-to-${params.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },

  // Harvest plans (forecasts, separate from sellable stock)
  getHarvestPlans: (filters = {}) => request(`/harvest-plans${toQs(filters)}`),
  createHarvestPlan: (body) => request('/harvest-plans', { method: 'POST', body }),
  updateHarvestPlan: (id, body) => request(`/harvest-plans/${id}`, { method: 'PATCH', body }),
  cancelHarvestPlan: (id) => request(`/harvest-plans/${id}`, { method: 'DELETE' }),
  confirmHarvest: (id, confirmed_quantity) =>
    request(`/harvest-plans/${id}/confirm`, { method: 'POST', body: { confirmed_quantity } }),
  createDraftListingFromPlan: (id, price) =>
    request(`/harvest-plans/${id}/draft-listing`, { method: 'POST', body: { price } }),
  withdrawFunds: (destination, amount) => request('/wallet/withdraw', { method: 'POST', body: { destination, amount } }),
  getContractEvents: (contractId, params = {}) => request(`/contracts/${contractId}/events${toQs(params)}`),
  simulateContractCall: (body) => request('/contract-simulations', { method: 'POST', body }),
  validateContractSimulation: (body) => request('/contract-simulations/validate', { method: 'POST', body }),

  // Subscriptions
  getSubscriptions: () => request('/subscriptions'),
  createSubscription: (body) => request('/subscriptions', { method: 'POST', body }),
  cancelSubscription: (id) => request(`/subscriptions/${id}`, { method: 'DELETE' }),
  pauseSubscription: (id) => request(`/subscriptions/${id}/pause`, { method: 'PATCH' }),
  resumeSubscription: (id) => request(`/subscriptions/${id}/resume`, { method: 'PATCH' }),

  getPushPublicKey: () => request('/notifications/vapid-public-key'),
  subscribePush: (subscription) => request('/notifications/subscribe', { method: 'POST', body: { subscription } }),
  unsubscribePush: () => request('/notifications/subscribe', { method: 'DELETE' }),
  getNotifications: (params = {}) => request(`/notifications${toQs(params)}`),
  getNotificationPreferences: () => request('/notifications/preferences'),
  updateNotificationPreferences: (farmerListingNotifications) =>
    request('/notifications/preferences', {
      method: 'PATCH',
      body: { farmer_listing_notifications: Boolean(farmerListingNotifications) },
    }),
  markNotificationRead: (id) => request(`/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' }),
  markAllNotificationsRead: () => request('/notifications/read-all', { method: 'PATCH' }),
  // Product import (AgroAPI / JSON)
  importProductsPreview: (products) => request('/products/import', { method: 'POST', body: { products } }),
  importProductsConfirm: (products) => request('/products/import/confirm', { method: 'POST', body: { products } }),
  // Seed phrase backup & recovery
  getSeedPhrase: (password) => request('/auth/seed-phrase', { method: 'POST', body: { password } }),
  recoverAccount: (body) => request('/auth/recover', { method: 'POST', body }),
  // Availability calendar
  getCalendar: (productId) => request(`/products/${productId}/calendar`),
  setCalendarWeek: (productId, body) => request(`/products/${productId}/calendar`, { method: 'POST', body }),
  // Cooperatives & multi-sig
  createCooperative: (body) => request('/cooperatives', { method: 'POST', body }),
  getCooperatives: () => request('/cooperatives'),
  getFarmerCooperatives: (farmerId) => request(`/cooperatives?farmer_id=${encodeURIComponent(farmerId)}`),
  setupMultisig: (id, body) => request(`/cooperatives/${id}/multisig-setup`, { method: 'POST', body }),
  initiateCoopTx: (id, body) => request(`/cooperatives/${id}/transactions`, { method: 'POST', body }),
  signPendingTx: (txId) => request(`/cooperatives/transactions/${txId}/sign`, { method: 'POST' }),
  getPendingTxs: (coopId) => request(`/cooperatives/${coopId}/pending`),
  getMembershipChanges: (coopId) => request(`/cooperatives/${coopId}/membership-changes`),
  getMembershipChange: (coopId, changeId) =>
    request(`/cooperatives/${coopId}/membership-changes/${changeId}`),
  createMembershipChange: (coopId, body) =>
    request(`/cooperatives/${coopId}/membership-changes`, { method: 'POST', body }),
  approveMembershipChange: (coopId, changeId) =>
    request(`/cooperatives/${coopId}/membership-changes/${changeId}/approve`, { method: 'POST' }),
  executeMembershipChange: (coopId, changeId, body) =>
    request(`/cooperatives/${coopId}/membership-changes/${changeId}/execute`, { method: 'POST', body }),
  getCooperativeProposals: (coopId, status) =>
    request(`/cooperatives/${coopId}/proposals${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  getCooperativeProposal: (coopId, proposalId) =>
    request(`/cooperatives/${coopId}/proposals/${proposalId}`),
  createCooperativeProposal: (coopId, body) =>
    request(`/cooperatives/${coopId}/proposals`, { method: 'POST', body }),
  voteCooperativeProposal: (coopId, proposalId, body) =>
    request(`/cooperatives/${coopId}/proposals/${proposalId}/vote`, { method: 'POST', body }),
  executeCooperativeProposal: (coopId, proposalId, body) =>
    request(`/cooperatives/${coopId}/proposals/${proposalId}/execute`, { method: 'POST', body }),
  getCooperativeFeeRules: (coopId) => request(`/cooperatives/${coopId}/fee-rules`),
  proposeCooperativeFeeRule: (coopId, body) =>
    request(`/cooperatives/${coopId}/fee-rules`, { method: 'POST', body }),
  approveCooperativeFeeRule: (coopId, ruleId) =>
    request(`/cooperatives/${coopId}/fee-rules/${ruleId}/approve`, { method: 'POST' }),
  getCooperativeSettlements: (coopId) => request(`/cooperatives/${coopId}/settlements`),
  createCooperativeSettlement: (coopId, body) =>
    request(`/cooperatives/${coopId}/settlements`, { method: 'POST', body }),
  getCooperativeSettlement: (coopId, settlementId) =>
    request(`/cooperatives/${coopId}/settlements/${settlementId}`),
  getCooperativeGovernance: (coopId) => request(`/cooperatives/${coopId}/governance`),
  previewCooperativeGovernance: (coopId, body) =>
    request(`/cooperatives/${coopId}/governance/preview`, { method: 'POST', body }),
  updateCooperativeGovernance: (coopId, body) =>
    request(`/cooperatives/${coopId}/governance`, { method: 'PUT', body }),
  getCooperativeGovernanceHistory: (coopId) => request(`/cooperatives/${coopId}/governance/history`),
  getCooperativeWithdrawals: (coopId) => request(`/cooperatives/${coopId}/withdrawals`),
  createCooperativeWithdrawal: (coopId, body) =>
    request(`/cooperatives/${coopId}/withdrawals`, { method: 'POST', body }),
  updateCooperativeWithdrawal: (coopId, proposalId, body) =>
    request(`/cooperatives/${coopId}/withdrawals/${proposalId}`, { method: 'PATCH', body }),
  approveCooperativeWithdrawal: (coopId, proposalId) =>
    request(`/cooperatives/${coopId}/withdrawals/${proposalId}/approve`, { method: 'POST' }),
  executeCooperativeWithdrawal: (coopId, proposalId) =>
    request(`/cooperatives/${coopId}/withdrawals/${proposalId}/execute`, { method: 'POST' }),
  // Coupons
  getMyCoupons: () => request('/coupons'),
  createCoupon: (body) => request('/coupons', { method: 'POST', body }),
  deleteCoupon: (id) => request(`/coupons/${id}`, { method: 'DELETE' }),
  validateCoupon: (body) => request('/coupons/validate', { method: 'POST', body }),

  // Platform fee
  getFeePreview: (amount) => request(`/orders/fee-preview?amount=${amount}`),
  // Account alerts
  getAlerts: () => request('/wallet/alerts'),
  markAlertRead: (id) => request(`/wallet/alerts/${id}/read`, { method: 'PATCH' }),

  // Announcements
  getAnnouncements: () => request('/announcements'),
  adminGetAnnouncements: () => request('/announcements/admin'),
  adminCreateAnnouncement: (body) => request('/announcements/admin', { method: 'POST', body }),
  adminUpdateAnnouncement: (id, body) => request(`/announcements/admin/${id}`, { method: 'PATCH', body }),
  adminDeleteAnnouncement: (id) => request(`/announcements/admin/${id}`, { method: 'DELETE' }),

  // Creator earnings (Stellar claim)
  getCreatorEarnings: () => request('/wallet/earnings'),
  claimCreatorEarnings: () => request('/wallet/earnings/claim', { method: 'POST' }),

  // Payment streams
  getPaymentStreams: () => request('/streams'),
  createPaymentStream: (body) => request('/streams', { method: 'POST', body }),
  cancelPaymentStream: (id) => request(`/streams/${id}/cancel`, { method: 'POST' }),
  decreasePaymentStreamRate: (id, rate) => request(`/streams/${id}/decrease-rate`, { method: 'PATCH', body: { rate } }),
  withdrawPaymentStream: (id) => request(`/streams/${id}/withdraw`, { method: 'POST' }),
  // Claimable balances
  getClaimableBalances: () => request('/wallet/claimable-balances'),
  claimBalance: (balance_id) => request('/wallet/claim', { method: 'POST', body: { balance_id } }),

  // Two-Factor Authentication
  setup2FA: () => request('/auth/2fa/setup', { method: 'POST' }),
  verify2FA: (body) => request('/auth/2fa/verify', { method: 'POST', body }),
  get2FAStatus: () => request('/auth/2fa/status'),
  disable2FA: (body) => request('/auth/2fa/disable', { method: 'POST', body }),
};

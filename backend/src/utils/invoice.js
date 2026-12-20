/**
 * utils/invoice.js
 *
 * Builds a downloadable seller invoice for a completed order from an
 * immutable order snapshot. Later listing changes must not alter the
 * document, so every value is read from the snapshot (or, when no snapshot
 * was recorded, from the order row itself) and never re-derived from the
 * current product listing.
 */

const CURRENCY_SYMBOLS = {
  XLM: 'XLM',
  USD: '$',
  EUR: '€',
  GBP: '£',
  NGN: '₦',
  KES: 'KSh',
};

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCurrency(amount, currency) {
  const code = (currency || 'XLM').toUpperCase();
  const numeric = Number(amount);
  const safe = Number.isFinite(numeric) ? numeric : 0;
  const formatted = safe.toFixed(2);
  const symbol = CURRENCY_SYMBOLS[code];
  return symbol && symbol !== code ? `${symbol}${formatted}` : `${formatted} ${code}`;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toISOString().slice(0, 10);
}

/**
 * Parse the stored order snapshot. Returns null when the order has no
 * snapshot, so callers can fall back to the order row.
 */
function parseSnapshot(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Normalize an order (+ optional snapshot) into the invoice model.
 * Tax fields are only included when explicitly present in the snapshot;
 * they are never inferred from totals.
 */
function buildInvoiceModel(order, snapshot) {
  const snap = parseSnapshot(snapshot) || {};
  const currency = snap.currency || order.currency || 'XLM';

  const lineItems = Array.isArray(snap.line_items) && snap.line_items.length
    ? snap.line_items.map((item) => ({
        name: item.name || item.product_name || '',
        quantity: Number(item.quantity) || 0,
        unit: item.unit || '',
        unitPrice: item.unit_price != null ? Number(item.unit_price) : null,
        lineTotal: item.line_total != null ? Number(item.line_total) : null,
      }))
    : [{
        name: snap.product_name || order.product_name || '',
        quantity: Number(snap.quantity != null ? snap.quantity : order.quantity) || 0,
        unit: snap.unit || order.unit || '',
        unitPrice: snap.unit_price != null ? Number(snap.unit_price) : null,
        lineTotal: Number(snap.total_price != null ? snap.total_price : order.total_price) || 0,
      }];

  const tax = snap.tax && typeof snap.tax === 'object' ? snap.tax : null;

  return {
    orderReference: snap.order_reference || `ORD-${order.id}`,
    orderId: order.id,
    date: formatDate(snap.created_at || order.created_at),
    currency,
    seller: {
      name: snap.seller_name || order.farmer_name || '',
      email: snap.seller_email || order.farmer_email || '',
      location: snap.seller_location || order.farmer_location || '',
    },
    buyer: {
      name: snap.buyer_name || order.buyer_name || '',
    },
    lineItems,
    subtotal: snap.subtotal != null ? Number(snap.subtotal) : null,
    tax: tax
      ? {
          label: tax.label || 'Tax',
          rate: tax.rate != null ? Number(tax.rate) : null,
          amount: tax.amount != null ? Number(tax.amount) : null,
          registrationNumber: tax.registration_number || null,
        }
      : null,
    total: Number(snap.total_price != null ? snap.total_price : order.total_price) || 0,
  };
}

function renderInvoiceHtml(model) {
  const rows = model.lineItems.map((item) => `
      <tr>
        <td>${escapeHtml(item.name)}</td>
        <td class="num">${escapeHtml(item.quantity)}${item.unit ? ` ${escapeHtml(item.unit)}` : ''}</td>
        <td class="num">${item.unitPrice != null ? escapeHtml(formatCurrency(item.unitPrice, model.currency)) : '—'}</td>
        <td class="num">${item.lineTotal != null ? escapeHtml(formatCurrency(item.lineTotal, model.currency)) : '—'}</td>
      </tr>`).join('');

  const taxRows = model.tax
    ? `
      <tr>
        <td colspan="3" class="num">${escapeHtml(model.tax.label)}${model.tax.rate != null ? ` (${escapeHtml(model.tax.rate)}%)` : ''}</td>
        <td class="num">${model.tax.amount != null ? escapeHtml(formatCurrency(model.tax.amount, model.currency)) : '—'}</td>
      </tr>${
        model.tax.registrationNumber
          ? `
      <tr>
        <td colspan="4" class="muted">Tax registration: ${escapeHtml(model.tax.registrationNumber)}</td>
      </tr>`
          : ''
      }`
    : '';

  const subtotalRow = model.subtotal != null
    ? `
      <tr>
        <td colspan="3" class="num">Subtotal</td>
        <td class="num">${escapeHtml(formatCurrency(model.subtotal, model.currency))}</td>
      </tr>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Invoice ${escapeHtml(model.orderReference)}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; color: #1a1a1a; margin: 32px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .muted { color: #666; font-size: 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 24px; }
  th, td { text-align: left; padding: 8px; border-bottom: 1px solid #e5e5e5; font-size: 13px; }
  .num { text-align: right; }
  .meta { margin-top: 16px; font-size: 13px; }
</style>
</head>
<body>
  <h1>Invoice ${escapeHtml(model.orderReference)}</h1>
  <div class="muted">Order date: ${escapeHtml(model.date)}</div>

  <div class="meta">
    <div><strong>Seller:</strong> ${escapeHtml(model.seller.name)}</div>
    ${model.seller.email ? `<div>${escapeHtml(model.seller.email)}</div>` : ''}
    ${model.seller.location ? `<div>${escapeHtml(model.seller.location)}</div>` : ''}
    ${model.buyer.name ? `<div><strong>Buyer:</strong> ${escapeHtml(model.buyer.name)}</div>` : ''}
  </div>

  <table>
    <thead>
      <tr>
        <th>Item</th>
        <th class="num">Quantity</th>
        <th class="num">Unit price</th>
        <th class="num">Line total</th>
      </tr>
    </thead>
    <tbody>${rows}${subtotalRow}${taxRows}
      <tr>
        <td colspan="3" class="num"><strong>Total</strong></td>
        <td class="num"><strong>${escapeHtml(formatCurrency(model.total, model.currency))}</strong></td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;
}

module.exports = {
  buildInvoiceModel,
  renderInvoiceHtml,
  formatCurrency,
  parseSnapshot,
};

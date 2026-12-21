/**
 * OrderManagementPanel
 *
 * Displays incoming sales orders for a farmer, with date-range export
 * filters, CSV/PDF export buttons, per-order status update controls,
 * and return-request approval/rejection handling.
 */
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';

const STATUS_COLOR = {
  pending: '#92400e',
  paid: '#2d6a4f',
  processing: '#1a6b8a',
  shipped: '#006d77',
  delivered: '#2d6a4f',
  cancelled: '#c0392b',
  refunded: '#666',
};
const STATUS_ICON = {
  pending: '⏳',
  paid: '✅',
  processing: '⚙️',
  shipped: '📦',
  delivered: '🎉',
  cancelled: '❌',
  refunded: '↩️',
};
const FARMER_STATUSES = ['processing', 'shipped', 'delivered', 'cancelled'];

const s = {
  card: { background: '#fff', borderRadius: 12, padding: 0, boxShadow: '0 1px 8px #0001' },
  btn: {
    background: '#2d6a4f',
    color: '#fff',
    border: 'none',
    borderRadius: 8,
    padding: '10px 20px',
    cursor: 'pointer',
    fontWeight: 600,
    minHeight: 44,
  },
  address: { fontSize: 12, color: '#666', marginTop: 4 },
};

function FarmerLineFulfillment({ order }) {
  const [quantity, setQuantity] = useState(Number(order.fulfilled_quantity || 0));
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true); setMessage('');
    try {
      const result = await api.updateFulfilledQuantity(order.id, Number(quantity));
      setMessage(`${result.data.fulfilled_quantity} of ${result.data.quantity} units fulfilled.`);
    } catch (error) { setMessage(error.message || 'Could not update fulfillment.'); }
    finally { setBusy(false); }
  }
  return <div style={{ marginTop: 8 }}>
    <label>Fulfilled units <input aria-label={`Fulfilled units for order ${order.id}`} type="number" min="0" max={order.quantity} value={quantity} onChange={(event) => setQuantity(event.target.value)} style={{ width: 70, marginLeft: 6 }} /></label>
    <button type="button" onClick={save} disabled={busy || Number(quantity) > Number(order.quantity)} style={{ marginLeft: 6 }}>{busy ? 'Saving…' : 'Update'}</button>
    <div style={{ fontSize: 12, color: '#666' }}>{Math.max(0, Number(order.quantity) - Number(quantity))} units remain pending.</div>
    {message && <div role="status" style={{ fontSize: 12 }}>{message}</div>}
  </div>;
}

function ShipmentEventForm({ order }) {
  const [type, setType] = useState(order.status === 'shipped' ? 'handed_off' : 'preparing');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      await api.createFulfillmentEvent(order.id, { type, carrier_reference: reference || undefined, note: note || undefined });
      setMessage('Shipment update added.'); setReference(''); setNote('');
    } catch (error) { setMessage(error.message || 'Could not add shipment update.'); }
    finally { setBusy(false); }
  }
  if (!['paid', 'processing', 'shipped'].includes(order.status)) return null;
  const types = order.status === 'paid' ? ['preparing'] : order.status === 'processing' ? ['preparing', 'dispatched'] : ['dispatched', 'handed_off'];
  return <form onSubmit={submit} style={{ marginTop: 8, display: 'grid', gap: 6, maxWidth: 440 }}>
    <label>Shipment event <select value={type} onChange={(event) => setType(event.target.value)}>{types.map((value) => <option key={value} value={value}>{value.replace('_', ' ')}</option>)}</select></label>
    <input aria-label="Carrier or pickup reference" maxLength={160} placeholder="Carrier reference (optional)" value={reference} onChange={(event) => setReference(event.target.value)} />
    <input aria-label="Shipment note" maxLength={1000} placeholder="Note (optional)" value={note} onChange={(event) => setNote(event.target.value)} />
    <button disabled={busy}>{busy ? 'Adding…' : 'Add shipment update'}</button>
    {message && <span role="status">{message}</span>}
  </form>;
}

/**
 * @param {object} props
 * @param {Array}  props.sales              - Array of sale/order objects
 * @param {Array}  props.products           - Farmer's product list (unused here but passed for context)
 * @param {object} props.salesMsg           - Map of orderId → { type, text } feedback messages
 * @param {string} props.salesExportFrom    - Export date range "from" value (YYYY-MM-DD)
 * @param {string} props.salesExportTo      - Export date range "to" value (YYYY-MM-DD)
 * @param {function} props.onExportFromChange - Handler for "from" date change
 * @param {function} props.onExportToChange   - Handler for "to" date change
 * @param {function} props.onExportSales    - (format: 'csv'|'pdf') => void
 * @param {function} props.onStatusUpdate   - (orderId, status) => void
 * @param {function} props.onApproveReturn  - (orderId) => void
 * @param {function} props.onRejectReturn   - (orderId) => void
 */
export default function OrderManagementPanel({
  sales = [],
  salesMsg = {},
  salesExportFrom = '',
  salesExportTo = '',
  onExportFromChange,
  onExportToChange,
  onExportSales,
  onStatusUpdate,
  onApproveReturn,
  onRejectReturn,
}) {
  const { t } = useTranslation();
  const [returnActions, setReturnActions] = useState(new Set());

  function handleReturnAction(action, orderId) {
    if (returnActions.has(orderId)) return;
    setReturnActions((current) => new Set(current).add(orderId));
    action?.(orderId);
  }

  return (
    <div style={{ ...s.card, marginTop: 24 }}>
      <h3
        style={{ padding: '16px 20px', borderBottom: '1px solid #eee', margin: 0, color: '#333' }}
      >
        📋 {t('dashboard.incomingOrders', { count: sales.length })}
      </h3>

      {/* Export controls */}
      <div
        style={{
          padding: '12px 20px',
          borderBottom: '1px solid #eee',
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          alignItems: 'center',
        }}
      >
        <input
          type="date"
          value={salesExportFrom}
          onChange={(e) => onExportFromChange?.(e.target.value)}
          style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid #ddd', fontSize: 13 }}
          placeholder="From"
        />
        <input
          type="date"
          value={salesExportTo}
          onChange={(e) => onExportToChange?.(e.target.value)}
          style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid #ddd', fontSize: 13 }}
          placeholder="To"
        />
        <button
          style={{ ...s.btn, fontSize: 12, padding: '6px 12px', background: '#2d6a4f' }}
          onClick={() => onExportSales?.('csv')}
        >
          ⬇ CSV
        </button>
        <button
          style={{ ...s.btn, fontSize: 12, padding: '6px 12px', background: '#2d6a4f' }}
          onClick={() => onExportSales?.('pdf')}
        >
          ⬇ PDF
        </button>
      </div>

      {/* Order list */}
      {sales.length === 0 ? (
        <p style={{ padding: '20px', color: '#666', fontSize: 14 }}>{t('dashboard.noOrders')}</p>
      ) : (
        sales.map((o) => {
          const m = salesMsg[o.id];
          return (
            <div key={o.id} style={{ padding: '14px 20px', borderBottom: '1px solid #f0f0f0' }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <div>
                  <div style={{ fontWeight: 600 }}>{o.product_name}</div>
                  <div style={{ fontSize: 13, color: '#666' }}>
                    {o.quantity} units · {parseFloat(o.total_price).toFixed(2)} XLM · by{' '}
                    {o.buyer_name}
                  </div>
                  {o.fulfillment_method && <div style={{ fontSize: 12, color: '#555', marginTop: 4 }}>
                    {o.fulfillment_method === 'pickup' ? 'Pickup' : `Delivery${Number(o.delivery_fee || 0) > 0 ? ` · ${Number(o.delivery_fee).toFixed(2)} XLM fee` : ''}`}
                    {o.delivery_window_starts_at ? ` · ${new Date(o.delivery_window_starts_at).toLocaleString()} – ${new Date(o.delivery_window_ends_at).toLocaleTimeString()}` : ''}
                  </div>}
                  {o.substitution_policy && o.substitution_policy !== 'none' && <div style={{ fontSize: 12, color: '#555', marginTop: 4 }}>
                    Substitution: {o.substitution_policy === 'contact' ? 'contact buyer for approval' : `approved replacement: ${o.substitution_product_name || `product #${o.substitution_product_id}`}`}
                  </div>}
                  {o.address_label && (
                    <div style={s.address}>
                      📍 {o.address_label}: {o.address_street}, {o.address_city},{' '}
                      {o.address_country}
                      {o.address_postal_code ? ` ${o.address_postal_code}` : ''}
                    </div>
                  )}
                  <div style={{ fontSize: 12, color: '#666' }}>
                    {new Date(o.created_at).toLocaleDateString()}
                  </div>
                  {o.harvest_batch_code && (
                    <div style={{ fontSize: 12, color: '#555', marginTop: 4 }}>
                      Harvest batch: {o.harvest_batch_code}
                      {o.harvest_batch_date ? ` · ${o.harvest_batch_date}` : ''}
                    </div>
                  )}
                  {o.stellar_memo && (
                    <div style={{ fontSize: 12, color: '#555', marginTop: 4 }}>
                      📝 Memo: <span style={{ fontFamily: 'monospace' }}>{o.stellar_memo}</span>
                    </div>
                  )}
                  <FarmerLineFulfillment order={o} />
                  <ShipmentEventForm order={o} />
                  {m && (
                    <div
                      style={{
                        fontSize: 12,
                        color: m.type === 'ok' ? '#2d6a4f' : '#c0392b',
                        marginTop: 4,
                      }}
                    >
                      {m.text}
                    </div>
                  )}

                  {/* Return request section */}
                  {o.return_status === 'pending' && (
                    <div
                      style={{
                        marginTop: 8,
                        padding: '8px 12px',
                        background: '#fff3cd',
                        borderRadius: 8,
                        fontSize: 13,
                      }}
                    >
                      <div style={{ fontWeight: 600, color: '#856404', marginBottom: 4 }}>
                        ↩️ Return requested
                      </div>
                      <div style={{ color: '#555', marginBottom: 8 }}>{o.return_reason}</div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          style={{
                            padding: '5px 14px',
                            borderRadius: 6,
                            border: 'none',
                            cursor: 'pointer',
                            background: '#2d6a4f',
                            color: '#fff',
                            fontWeight: 600,
                            fontSize: 12,
                          }}
                          disabled={returnActions.has(o.id)}
                          onClick={() => handleReturnAction(onApproveReturn, o.id)}
                        >
                          ✅ Approve &amp; Refund
                        </button>
                        <button
                          style={{
                            padding: '5px 14px',
                            borderRadius: 6,
                            border: '1px solid #c0392b',
                            cursor: 'pointer',
                            background: '#fff',
                            color: '#c0392b',
                            fontWeight: 600,
                            fontSize: 12,
                          }}
                          disabled={returnActions.has(o.id)}
                          onClick={() => handleReturnAction(onRejectReturn, o.id)}
                        >
                          ❌ Reject
                        </button>
                      </div>
                    </div>
                  )}

                  {o.return_status && o.return_status !== 'pending' && (
                    <div style={{ marginTop: 6, fontSize: 12 }}>
                      <span
                        style={{
                          padding: '3px 10px',
                          borderRadius: 20,
                          fontWeight: 600,
                          background: o.return_status === 'approved' ? '#d8f3dc' : '#fee',
                          color: o.return_status === 'approved' ? '#2d6a4f' : '#c0392b',
                        }}
                      >
                        ↩️ Return {o.return_status}
                      </span>
                    </div>
                  )}
                </div>

                {/* Status badge + update select */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: STATUS_COLOR[o.status] || '#333',
                    }}
                  >
                    {STATUS_ICON[o.status]} {o.status}
                  </span>
                  {['paid', 'processing', 'shipped'].includes(o.status) && (
                    <select
                      aria-label="Update order status"
                      style={{
                        padding: '5px 10px',
                        borderRadius: 6,
                        border: '1px solid #ddd',
                        fontSize: 13,
                        cursor: 'pointer',
                      }}
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) onStatusUpdate?.(o.id, e.target.value);
                        e.target.value = '';
                      }}
                    >
                      <option value="" disabled>
                        {t('dashboard.updateStatus')}
                      </option>
                      {FARMER_STATUSES.filter((st) => st !== o.status).map((st) => (
                        <option key={st} value={st}>
                          {STATUS_ICON[st]} {st}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

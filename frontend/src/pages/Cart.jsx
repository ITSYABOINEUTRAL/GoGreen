import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTranslation } from 'react-i18next';
import DeliveryWindowSelect from '../components/DeliveryWindowSelect';
import { useLocaleFormatters } from '../hooks/useLocaleFormat';

export default function Cart() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const { t } = useTranslation();
  // Locale-aware display formatters for the cart's per-seller and checkout totals.
  const { formatQuantity, formatCurrencyForLocale } = useLocaleFormatters();
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [orders, setOrders] = useState([]);
  const [checkoutGroupId, setCheckoutGroupId] = useState('');
  const [slots, setSlots] = useState({}); // farmer id -> { windows, required }
  const [chosenWindows, setChosenWindows] = useState({}); // farmer id -> window id

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const result = await api.getCart();
      setItems(result.items || []);
    } catch (e) {
      setError(e.message || 'Could not load your cart.');
    }
  }, [user]);

  useEffect(() => { load(); }, [load]);

  const groups = useMemo(() => {
    const byFarmer = new Map();
    for (const item of items) {
      const key = item.farmer_id ?? 'unavailable';
      if (!byFarmer.has(key)) byFarmer.set(key, { id: key, name: item.farmer_name || 'Unavailable seller', items: [] });
      byFarmer.get(key).items.push(item);
    }
    return [...byFarmer.values()];
  }, [items]);

  const farmerKey = groups.map((group) => group.id).filter((id) => id !== 'unavailable').join(',');
  const loadSlots = useCallback(async () => {
    const entries = await Promise.all(farmerKey.split(',').filter(Boolean).map(async (farmerId) => {
      try {
        const [settings, result] = await Promise.all([api.getFulfillmentSettings(farmerId), api.getDeliveryWindows(farmerId)]);
        // Cart orders are delivered unless the farm only offers pickup.
        const delivers = settings.data?.delivery_enabled !== false && settings.data?.delivery_enabled !== 0;
        return [farmerId, { windows: result.data || [], required: delivers && !!result.selection_required }];
      } catch {
        // The server still refuses an order that needs a window.
        return [farmerId, { windows: [], required: false }];
      }
    }));
    setSlots(Object.fromEntries(entries));
    setChosenWindows((current) => Object.fromEntries(entries.map(([farmerId, slot]) =>
      [farmerId, slot.windows.some((window) => String(window.id) === String(current[farmerId])) ? current[farmerId] : ''])));
  }, [farmerKey]);
  useEffect(() => { loadSlots(); }, [loadSlots]);

  async function setQuantity(item, quantity) {
    setError('');
    try {
      if (quantity < 1) await api.removeCartItem(item.product_id);
      else await api.setCartItem(item.product_id, quantity);
      await load();
    } catch (e) { setError(e.message || 'Could not update this item.'); }
  }

  async function checkout() {
    const unavailable = items.filter((item) => !item.available);
    if (unavailable.length) return setError('Remove or update unavailable items before checkout.');
    const scheduled = groups.filter((group) => slots[group.id]?.required);
    if (scheduled.some((group) => !chosenWindows[group.id])) return setError(t('deliveryWindow.requiredPerFarm'));
    setBusy(true); setError(''); setOrders([]);
    const holds = {}; // farmer id -> slot reservation id, shared by that farm's lines
    const reservationId = crypto.randomUUID();
    const checkoutGroupId = crypto.randomUUID();
    setCheckoutGroupId(checkoutGroupId);
    try {
      for (const group of scheduled) {
        holds[group.id] = (await api.reserveDeliverySlot(chosenWindows[group.id])).reservation_id;
      }
      await api.reserveCartInventory(items.map((item) => ({ product_id: item.product_id, quantity: item.cart_quantity })), reservationId);
      const outcomes = [];
      // Each line is paid independently. A seller or payment failure does not
      // change the status of the other seller orders in this checkout.
      for (const group of groups) {
        for (const item of group.items) {
          try {
            const result = await api.placeOrder({
              product_id: item.product_id,
              quantity: item.cart_quantity,
              reservation_id: reservationId,
              checkout_group_id: checkoutGroupId,
              delivery_reservation_id: holds[group.id],
            }, crypto.randomUUID());
            outcomes.push({ product_id: item.product_id, name: item.name, farmer: group.name, orderId: result.orderId, status: result.status || 'pending', error: null });
            await api.removeCartItem(item.product_id);
          } catch (e) {
            outcomes.push({ product_id: item.product_id, name: item.name, farmer: group.name, error: e.message || 'Payment failed' });
          }
        }
      }
      setOrders(outcomes);
      await load();
      if (outcomes.length && outcomes.every((order) => order.orderId)) setItems([]);
    } catch (e) {
      setError(e.message || 'Checkout could not reserve the requested inventory. Review stock and try again.');
    } finally {
      await api.releaseCartReservation(reservationId).catch(() => {});
      // Gives back only slots that no order ended up using.
      await Promise.all(Object.values(holds).map((id) => api.releaseDeliverySlot(id).catch(() => {})));
      if (scheduled.length) await loadSlots();
      setBusy(false);
    }
  }

  if (authLoading) return null;
  if (!user) return <section style={styles.wrap}><h1>Your cart</h1><p>Sign in to see your saved cart.</p><button onClick={() => navigate('/login')}>Sign in</button></section>;
  if (user.role !== 'buyer') return <section style={styles.wrap}><h1>Your cart</h1><p>Cart checkout is available to buyer accounts.</p></section>;

  const total = items.filter((item) => item.available).reduce((sum, item) => sum + item.current_unit_price * item.cart_quantity, 0);
  return (
    <section style={styles.wrap}>
      <div style={styles.heading}><div><h1>Your cart</h1><p>Review current availability and checkout with each farm separately.</p></div><Link to="/marketplace">Continue shopping</Link></div>
      {error && <p role="alert" style={styles.error}>{error}</p>}
      {orders.length > 0 && <section aria-label="Checkout results" style={styles.result}>
        <h2>Checkout group {checkoutGroupId || 'results'}</h2>
        <ul>{orders.map((order) => <li key={`${order.product_id}-${order.orderId || order.farmer}`}>
          {order.name} · {order.farmer}: {order.error ? `Not placed: ${order.error}` : `Order #${order.orderId} (${order.status})`}
        </li>)}</ul>
      </section>}
      {items.length === 0 ? <p>Your cart is empty.</p> : <>
        {groups.map((group) => <section key={group.id} style={styles.group}>
          <h2>{group.name}</h2>
          <p>Seller subtotal: {formatCurrencyForLocale(group.items.filter((item) => item.available).reduce((sum, item) => sum + item.current_unit_price * item.cart_quantity, 0).toFixed(2))} XLM</p>
          <DeliveryWindowSelect windows={slots[group.id]?.windows || []} required={!!slots[group.id]?.required} value={chosenWindows[group.id] || ''}
            onChange={(value) => setChosenWindows((current) => ({ ...current, [group.id]: value }))} label={`${t('deliveryWindow.label')}: ${group.name}`} />
          {group.items.map((item) => <article key={item.product_id} style={styles.item}>
            <div style={{ flex: 1 }}><Link to={`/product/${item.product_id}`}><strong>{item.name || `Product ${item.product_id}`}</strong></Link>
              <div>{item.available ? `${formatCurrencyForLocale(item.current_unit_price.toFixed(2))} XLM each · ${formatQuantity(item.stock)} available` : item.availability_message}</div>
            </div>
            <label>Quantity <input aria-label={`Quantity for ${item.name || item.product_id}`} type="number" min="1" max="99" value={item.cart_quantity} onChange={(event) => setQuantity(item, Number(event.target.value))} style={styles.quantity} /></label>
            <button onClick={() => setQuantity(item, 0)}>Remove</button>
          </article>)}
        </section>)}
        <div style={styles.total}><strong>Current estimated total: {formatCurrencyForLocale(total.toFixed(2))} XLM</strong><p>Final prices and stock are checked again by the server before each farmer order.</p>
          <button disabled={busy || items.some((item) => !item.available)} onClick={checkout}>{busy ? 'Placing seller orders…' : `Checkout ${groups.length} farm${groups.length === 1 ? '' : 's'}`}</button>
        </div>
      </>}
    </section>
  );
}

const styles = {
  wrap: { maxWidth: 900, margin: '0 auto', padding: 24, color: '#24332a' },
  heading: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16 },
  group: { border: '1px solid #dce8df', borderRadius: 12, padding: 18, margin: '18px 0' },
  item: { display: 'flex', alignItems: 'center', gap: 14, borderTop: '1px solid #edf1ee', padding: '14px 0' },
  quantity: { width: 68, marginLeft: 8, padding: 8 },
  total: { background: '#f0faf4', borderRadius: 12, padding: 18 },
  error: { color: '#a22', background: '#fff0f0', padding: 12, borderRadius: 8 },
  result: { background: '#f4f8ff', borderRadius: 12, padding: 16 },
};

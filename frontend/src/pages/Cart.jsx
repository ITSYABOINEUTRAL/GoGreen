import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';

export default function Cart() {
  const { user, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [orders, setOrders] = useState([]);
  const [checkoutGroupId, setCheckoutGroupId] = useState('');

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
    setBusy(true); setError(''); setOrders([]);
    const reservationId = crypto.randomUUID();
    const checkoutGroupId = crypto.randomUUID();
    setCheckoutGroupId(checkoutGroupId);
    try {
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
          <p>Seller subtotal: {group.items.filter((item) => item.available).reduce((sum, item) => sum + item.current_unit_price * item.cart_quantity, 0).toFixed(2)} XLM</p>
          {group.items.map((item) => <article key={item.product_id} style={styles.item}>
            <div style={{ flex: 1 }}><Link to={`/product/${item.product_id}`}><strong>{item.name || `Product ${item.product_id}`}</strong></Link>
              <div>{item.available ? `${item.current_unit_price.toFixed(2)} XLM each · ${item.stock} available` : item.availability_message}</div>
            </div>
            <label>Quantity <input aria-label={`Quantity for ${item.name || item.product_id}`} type="number" min="1" max="99" value={item.cart_quantity} onChange={(event) => setQuantity(item, Number(event.target.value))} style={styles.quantity} /></label>
            <button onClick={() => setQuantity(item, 0)}>Remove</button>
          </article>)}
        </section>)}
        <div style={styles.total}><strong>Current estimated total: {total.toFixed(2)} XLM</strong><p>Final prices and stock are checked again by the server before each farmer order.</p>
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

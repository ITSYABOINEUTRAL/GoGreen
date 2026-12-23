import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { formatDeliveryWindow, zonedTimeToIso } from '../utils/deliveryWindow';

const emptyForm = () => ({
  starts_at: '', ends_at: '', cutoff_at: '', capacity: 1,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
});

/** Farmer view: publish delivery windows, see who booked them, and change or close them. */
export default function DeliveryWindowManager() {
  const { t } = useTranslation();
  const [windows, setWindows] = useState([]);
  const [form, setForm] = useState(emptyForm);
  const [capacities, setCapacities] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.getMyDeliveryWindows();
      setWindows(result?.data || []);
      setCapacities({});
    } catch (error) {
      setMessage(error.message || t('deliveryWindow.loadFailed'));
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  async function run(action, done) {
    setBusy(true);
    setMessage('');
    try {
      await action();
      await load();
      setMessage(done);
    } catch (error) {
      setMessage(error.message || t('deliveryWindow.saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  function publish(event) {
    event.preventDefault();
    run(async () => {
      await api.createDeliveryWindow({
        capacity: form.capacity,
        timezone: form.timezone,
        starts_at: zonedTimeToIso(form.starts_at, form.timezone),
        ends_at: zonedTimeToIso(form.ends_at, form.timezone),
        cutoff_at: zonedTimeToIso(form.cutoff_at, form.timezone),
      });
      setForm((current) => ({ ...emptyForm(), timezone: current.timezone }));
    }, t('deliveryWindow.published'));
  }

  const field = (name) => ({
    required: true,
    value: form[name],
    onChange: (event) => setForm({ ...form, [name]: event.target.value }),
  });

  return (
    <section aria-label={t('deliveryWindow.manageTitle')} style={{ margin: '18px 0' }}>
      <h4>{t('deliveryWindow.publishTitle')}</h4>
      <form onSubmit={publish} style={{ display: 'grid', gap: 8, maxWidth: 480 }}>
        <label>{t('deliveryWindow.timezone')} <input maxLength={64} {...field('timezone')} /></label>
        <label>{t('deliveryWindow.starts')} <input type="datetime-local" {...field('starts_at')} /></label>
        <label>{t('deliveryWindow.ends')} <input type="datetime-local" {...field('ends_at')} /></label>
        <label>{t('deliveryWindow.cutoff')} <input type="datetime-local" {...field('cutoff_at')} /></label>
        <label>{t('deliveryWindow.capacity')} <input required type="number" min="1" max="10000" step="1" value={form.capacity} onChange={(event) => setForm({ ...form, capacity: Number(event.target.value) })} /></label>
        <button disabled={busy}>{t('deliveryWindow.publish')}</button>
      </form>
      {message && <p role="status">{message}</p>}

      <h4>{t('deliveryWindow.manageTitle')}</h4>
      {windows.length === 0 ? <p>{t('deliveryWindow.none')}</p> : (
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {windows.map((window) => {
            const name = formatDeliveryWindow(window);
            return (
              <li key={window.id} style={{ borderTop: '1px solid #dce8df', padding: '10px 0' }}>
                <strong>{name}</strong>{!window.active && ` · ${t('deliveryWindow.closed')}`}
                <div style={{ fontSize: 13, color: '#555' }}>
                  {t('deliveryWindow.booked', { booked: window.bookings.length, capacity: window.capacity })}
                  {' · '}{t('deliveryWindow.cutoff')}: {new Date(window.cutoff_at).toLocaleString(undefined, { timeZone: window.timezone })}
                </div>
                <label>{t('deliveryWindow.capacity')} <input aria-label={`${t('deliveryWindow.capacity')}: ${name}`} type="number" min={Math.max(1, window.bookings.length)} max="10000" value={capacities[window.id] ?? window.capacity} onChange={(event) => setCapacities({ ...capacities, [window.id]: event.target.value })} style={{ width: 80 }} /></label>{' '}
                <button type="button" disabled={busy} onClick={() => run(() => api.updateDeliveryWindow(window.id, { capacity: Number(capacities[window.id] ?? window.capacity) }), t('deliveryWindow.saved'))}>{t('deliveryWindow.save')}</button>{' '}
                <button type="button" disabled={busy} onClick={() => run(() => api.updateDeliveryWindow(window.id, { active: !window.active }), t('deliveryWindow.saved'))}>{window.active ? t('deliveryWindow.close') : t('deliveryWindow.reopen')}</button>
                {window.bookings.length > 0 && (
                  <ul style={{ fontSize: 13 }}>
                    {window.bookings.map((booking) => (
                      <li key={booking.id}>
                        {booking.buyer_name} · {t(`deliveryWindow.status_${booking.status}`)}
                        {booking.orders.map((order) => ` · ${order.kind === 'bundle' ? t('deliveryWindow.bundle') : t('deliveryWindow.order')} #${order.id} ${order.name}`)}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

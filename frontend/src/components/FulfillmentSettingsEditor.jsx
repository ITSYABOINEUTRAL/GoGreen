import React, { useEffect, useState } from 'react';
import { api } from '../api/client';

export default function FulfillmentSettingsEditor() {
  const [settings, setSettings] = useState({ pickup_enabled: false, delivery_enabled: true, delivery_fee: 0, pickup_instructions: '' });
  const [windowForm, setWindowForm] = useState({ starts_at: '', ends_at: '', cutoff_at: '', capacity: 1, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.getFulfillmentSettings().then((result) => setSettings(result.data)).catch((error) => setMessage(error.message || 'Could not load fulfillment settings.'));
  }, []);

  async function saveSettings(event) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      const result = await api.saveFulfillmentSettings(settings);
      setSettings(result.data); setMessage('Fulfillment settings saved.');
    } catch (error) { setMessage(error.message || 'Could not save settings.'); }
    finally { setBusy(false); }
  }

  async function createWindow(event) {
    event.preventDefault(); setBusy(true); setMessage('');
    try {
      await api.createDeliveryWindow({
        ...windowForm,
        starts_at: new Date(windowForm.starts_at).toISOString(),
        ends_at: new Date(windowForm.ends_at).toISOString(),
        cutoff_at: new Date(windowForm.cutoff_at).toISOString(),
      });
      setMessage('Delivery window published.');
    } catch (error) { setMessage(error.message || 'Could not publish this delivery window.'); }
    finally { setBusy(false); }
  }

  return <section aria-label="Farmer fulfillment settings" style={{ padding: 16, border: '1px solid #dce8df', borderRadius: 10, margin: '18px 0' }}>
    <h3>Pickup and delivery options</h3>
    <form onSubmit={saveSettings} style={{ display: 'grid', gap: 8, maxWidth: 480 }}>
      <label><input type="checkbox" checked={!!settings.pickup_enabled} onChange={(event) => setSettings({ ...settings, pickup_enabled: event.target.checked })} /> Offer pickup</label>
      <label><input type="checkbox" checked={!!settings.delivery_enabled} onChange={(event) => setSettings({ ...settings, delivery_enabled: event.target.checked })} /> Offer delivery</label>
      <label>Delivery charge (XLM) <input type="number" min="0" step="any" value={settings.delivery_fee} onChange={(event) => setSettings({ ...settings, delivery_fee: Number(event.target.value) })} /></label>
      <label>Pickup instructions <input maxLength={500} value={settings.pickup_instructions || ''} onChange={(event) => setSettings({ ...settings, pickup_instructions: event.target.value })} /></label>
      <button disabled={busy}>Save fulfillment options</button>
    </form>
    <h4>Publish a delivery window</h4>
    <form onSubmit={createWindow} style={{ display: 'grid', gap: 8, maxWidth: 480 }}>
      <label>Starts <input required type="datetime-local" value={windowForm.starts_at} onChange={(event) => setWindowForm({ ...windowForm, starts_at: event.target.value })} /></label>
      <label>Ends <input required type="datetime-local" value={windowForm.ends_at} onChange={(event) => setWindowForm({ ...windowForm, ends_at: event.target.value })} /></label>
      <label>Order cutoff <input required type="datetime-local" value={windowForm.cutoff_at} onChange={(event) => setWindowForm({ ...windowForm, cutoff_at: event.target.value })} /></label>
      <label>Capacity <input required type="number" min="1" step="1" value={windowForm.capacity} onChange={(event) => setWindowForm({ ...windowForm, capacity: Number(event.target.value) })} /></label>
      <label>Time zone <input required maxLength={64} value={windowForm.timezone} onChange={(event) => setWindowForm({ ...windowForm, timezone: event.target.value })} /></label>
      <button disabled={busy}>Publish window</button>
    </form>
    {message && <p role="status">{message}</p>}
  </section>;
}

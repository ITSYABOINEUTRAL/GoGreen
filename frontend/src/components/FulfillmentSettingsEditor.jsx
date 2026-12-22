import React, { useEffect, useState } from 'react';
import { api } from '../api/client';
import DeliveryWindowManager from './DeliveryWindowManager';

export default function FulfillmentSettingsEditor() {
  const [settings, setSettings] = useState({ pickup_enabled: false, delivery_enabled: true, delivery_fee: 0, pickup_instructions: '' });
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

  return <section aria-label="Farmer fulfillment settings" style={{ padding: 16, border: '1px solid #dce8df', borderRadius: 10, margin: '18px 0' }}>
    <h3>Pickup and delivery options</h3>
    <form onSubmit={saveSettings} style={{ display: 'grid', gap: 8, maxWidth: 480 }}>
      <label><input type="checkbox" checked={!!settings.pickup_enabled} onChange={(event) => setSettings({ ...settings, pickup_enabled: event.target.checked })} /> Offer pickup</label>
      <label><input type="checkbox" checked={!!settings.delivery_enabled} onChange={(event) => setSettings({ ...settings, delivery_enabled: event.target.checked })} /> Offer delivery</label>
      <label>Delivery charge (XLM) <input type="number" min="0" step="any" value={settings.delivery_fee} onChange={(event) => setSettings({ ...settings, delivery_fee: Number(event.target.value) })} /></label>
      <label>Pickup instructions <input maxLength={500} value={settings.pickup_instructions || ''} onChange={(event) => setSettings({ ...settings, pickup_instructions: event.target.value })} /></label>
      <button disabled={busy}>Save fulfillment options</button>
    </form>
    {message && <p role="status">{message}</p>}
    <DeliveryWindowManager />
  </section>;
}

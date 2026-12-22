import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { PRODUCE_UNITS } from '../utils/produceUnits';

export default function ProductVariantsEditor({ productId }) {
  const [variants, setVariants] = useState([]);
  const [draft, setDraft] = useState({ name: '', price: '', quantity: '', unit: 'unit' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { const result = await api.getProductVariants(productId); setVariants(result.data || []); }
    catch (e) { setError(e.message || 'Could not load product options.'); }
  }, [productId]);
  useEffect(() => { load(); }, [load]);

  async function create(event) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await api.createProductVariant(productId, { ...draft, price: Number(draft.price), quantity: Number(draft.quantity) });
      setDraft({ name: '', price: '', quantity: '', unit: 'unit' });
      await load();
    } catch (e) { setError(e.message || 'Could not save this option.'); }
    finally { setBusy(false); }
  }
  async function edit(variant, field, value) {
    try {
      const result = await api.updateProductVariant(productId, variant.id, { [field]: field === 'price' || field === 'quantity' ? Number(value) : value });
      setVariants((current) => current.map((item) => item.id === variant.id ? result.data : item));
    } catch (e) { setError(e.message || 'Could not update this option.'); }
  }
  async function deactivate(variant) {
    try { await api.deactivateProductVariant(productId, variant.id); setVariants((current) => current.filter((item) => item.id !== variant.id)); }
    catch (e) { setError(e.message || 'Could not deactivate this option.'); }
  }

  return <section style={{ margin: '20px 0', padding: 16, border: '1px solid #dce8df', borderRadius: 10 }}>
    <h3>Pack sizes and variants</h3>
    <form onSubmit={create} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      <input aria-label="Variant name" placeholder="e.g. 5 kg bag" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required />
      <input aria-label="Variant price" type="number" min="0.01" step="any" placeholder="Price (XLM)" value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} required />
      <input aria-label="Variant stock" type="number" min="0" step="1" placeholder="Stock" value={draft.quantity} onChange={(e) => setDraft({ ...draft, quantity: e.target.value })} required />
      <select aria-label="Variant unit" value={draft.unit} onChange={(e) => setDraft({ ...draft, unit: e.target.value })}>{PRODUCE_UNITS.map((unit) => <option key={unit}>{unit}</option>)}</select>
      <button disabled={busy}>Add option</button>
    </form>
    {variants.map((variant) => <div key={variant.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
      <input aria-label={`Name for ${variant.name}`} defaultValue={variant.name} onBlur={(e) => e.target.value !== variant.name && edit(variant, 'name', e.target.value)} />
      <input aria-label={`Price for ${variant.name}`} type="number" min="0.01" step="any" defaultValue={variant.price} onBlur={(e) => Number(e.target.value) !== Number(variant.price) && edit(variant, 'price', e.target.value)} />
      <input aria-label={`Stock for ${variant.name}`} type="number" min="0" step="1" defaultValue={variant.quantity} onBlur={(e) => Number(e.target.value) !== Number(variant.quantity) && edit(variant, 'quantity', e.target.value)} />
      <span>{variant.unit}</span><button type="button" onClick={() => deactivate(variant)}>Deactivate</button>
    </div>)}
    {error && <p role="alert">{error}</p>}
  </section>;
}

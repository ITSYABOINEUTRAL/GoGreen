import React, { useState } from 'react';
import { formatDate } from '../utils/localeFormat';
import { useLocaleFormatters } from '../hooks/useLocaleFormat';

/**
 * Buyer-facing preview of a listing that has not been saved yet.
 *
 * It only reads the values it is given: it makes no API call, so previewing
 * can never persist or publish anything. The card and the detail layout use
 * the same wording and styling as Marketplace.jsx and ProductDetail.jsx so a
 * farmer sees what a buyer will see. Publishing still goes through the normal
 * form submit, and therefore the same server-side validation.
 */

const WIDTHS = { mobile: 375, desktop: 900 };

const st = {
  frame: { margin: '12px 0', border: '1px dashed #b7e4c7', borderRadius: 10, padding: 12, background: '#f8fdf9' },
  bar: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 },
  tab: (on) => ({
    padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontSize: 13, minHeight: 36,
    border: on ? '1px solid #2d6a4f' : '1px solid #ddd', background: on ? '#d8f3dc' : '#fff', color: on ? '#2d6a4f' : '#555',
  }),
  note: { fontSize: 12, color: '#666' },
  stage: { overflowX: 'auto' },
  card: { background: '#fff', borderRadius: 12, padding: 20, boxShadow: '0 1px 8px #0001', border: '2px solid transparent' },
  badge: { display: 'inline-block', fontSize: 11, background: '#d8f3dc', color: '#2d6a4f', borderRadius: 4, padding: '2px 7px', marginBottom: 8 },
  preorder: { display: 'inline-block', fontSize: 11, background: '#fff3cd', color: '#856404', borderRadius: 4, padding: '2px 7px', marginBottom: 8, marginLeft: 6 },
  name: { fontWeight: 700, fontSize: 16, marginBottom: 4 },
  desc: { fontSize: 13, color: '#555', marginBottom: 12, minHeight: 36 },
  price: { fontWeight: 700, color: '#2d6a4f', fontSize: 18 },
  qty: { fontSize: 12, color: '#666', marginTop: 4 },
  heading: { fontSize: 12, fontWeight: 700, color: '#555', textTransform: 'uppercase', letterSpacing: 0.5, margin: '14px 0 6px' },
  detail: { background: '#fff', borderRadius: 12, padding: 20, boxShadow: '0 1px 8px #0001' },
  tag: { display: 'inline-block', fontSize: 12, border: '1px solid #ddd', borderRadius: 6, padding: '2px 8px', marginRight: 6, marginBottom: 6 },
};

function dateText(value, locale) {
  if (!value) return null;
  const formatted = formatDate(value, locale);
  // The shared date formatter returns its documented em-dash fallback for
  // unusable timestamps; the preview keeps its own "omit the line" behavior.
  return formatted === '—' ? null : formatted;
}

function present(form, locale) {
  const price = parseFloat(form.price);
  const quantity = parseInt(form.quantity, 10);
  return {
    name: (form.name || '').trim() || 'Untitled listing',
    description: (form.description || '').trim(),
    price: Number.isFinite(price) ? price : null,
    quantity: Number.isFinite(quantity) ? quantity : null,
    unit: (form.unit || 'unit').trim() || 'unit',
    category: form.category && form.category !== 'other' ? form.category : null,
    minOrder: parseInt(form.min_order_quantity, 10) > 1 ? parseInt(form.min_order_quantity, 10) : null,
    isPreorder: !!form.is_preorder,
    preorderDate: form.is_preorder ? dateText(form.preorder_delivery_date, locale) : null,
    from: dateText(form.available_from, locale),
    until: dateText(form.available_until, locale),
    bestBefore: dateText(form.best_before, locale),
    allergens: form.allergens || [],
    regions: form.allowed_regions || [],
    pwyw: form.pricing_model === 'pwyw',
    donation: form.pricing_model === 'donation',
    minPrice: parseFloat(form.min_price),
  };
}

function Image({ src, name, height }) {
  return src
    ? <img src={src} alt={name} style={{ width: '100%', height, objectFit: 'cover', borderRadius: 8, marginBottom: 10 }} />
    : <div style={{ fontSize: 32, marginBottom: 8 }} aria-hidden="true">🥬</div>;
}

function PriceLine({ p }) {
  const { formatCurrencyForLocale } = useLocaleFormatters();
  if (p.donation) return <div style={st.price}>Donation</div>;
  if (p.price === null) return <div style={st.price}>Price not set</div>;
  return (
    <div style={st.price}>
      {p.pwyw ? 'From ' : ''}{p.pwyw && Number.isFinite(p.minPrice) ? formatCurrencyForLocale(p.minPrice) : formatCurrencyForLocale(p.price)} XLM{' '}
      <span style={{ fontSize: 13, fontWeight: 400 }}>/ {p.unit}</span>
    </div>
  );
}

export function PreviewCard({ form, imageSrc }) {
  const { locale, formatQuantityWithUnit } = useLocaleFormatters();
  const p = present(form, locale);
  return (
    <div style={st.card} data-testid="preview-card">
      <Image src={imageSrc} name={p.name} height={140} />
      {p.category && <div style={st.badge}>{p.category}</div>}
      {p.isPreorder && (
        <div style={st.preorder}>Pre-order{p.preorderDate ? ` · Ships by ${p.preorderDate}` : ''}</div>
      )}
      {(p.from || p.until) && (
        <div style={{ ...st.badge, background: '#f0faf4', border: '1px solid #b7e4c7', color: '#555', display: 'block', width: 'fit-content' }}>
          🗓{p.from ? ` From ${p.from}` : ''}{p.until ? ` Until ${p.until}` : ''}
        </div>
      )}
      <div style={st.name}>{p.name}</div>
      <div style={st.desc}>{p.description || 'Fresh from the farm'}</div>
      <PriceLine p={p} />
      <div style={st.qty}>{p.quantity === null ? 'Quantity not set' : `${formatQuantityWithUnit(p.quantity, p.unit)} available`}</div>
      {p.minOrder && <div style={{ fontSize: 11, color: '#e67e22', fontWeight: 600, marginTop: 2 }}>Min. order: {formatQuantityWithUnit(p.minOrder, p.unit)}</div>}
    </div>
  );
}

export function PreviewDetail({ form, imageSrc }) {
  const { locale, formatQuantityWithUnit } = useLocaleFormatters();
  const p = present(form, locale);
  return (
    <div style={st.detail} data-testid="preview-detail">
      <Image src={imageSrc} name={p.name} height={220} />
      <h2 style={{ margin: '0 0 6px', fontSize: 22 }}>{p.name}</h2>
      {p.category && <div style={st.badge}>{p.category}</div>}
      <PriceLine p={p} />
      <div style={st.qty}>{p.quantity === null ? 'Quantity not set' : `${formatQuantityWithUnit(p.quantity, p.unit)} available`}</div>
      <p style={{ fontSize: 14, color: '#444' }}>{p.description || 'Fresh from the farm'}</p>
      {p.isPreorder && <div style={st.preorder}>Pre-order{p.preorderDate ? ` · Ships by ${p.preorderDate}` : ''}</div>}
      {p.bestBefore && <div style={st.qty}>Best before {p.bestBefore}</div>}
      {p.allergens.length > 0 && (
        <>
          <div style={st.heading}>Allergens</div>
          <div>{p.allergens.map((a) => <span key={a} style={st.tag}>{a}</span>)}</div>
        </>
      )}
      {p.regions.length > 0 && (
        <>
          <div style={st.heading}>Available in</div>
          <div>{p.regions.map((r) => <span key={r} style={st.tag}>{r}</span>)}</div>
        </>
      )}
    </div>
  );
}

export default function ListingPreview({ form, imageSrc }) {
  const [width, setWidth] = useState('mobile');
  const [view, setView] = useState('card');
  const Layout = view === 'card' ? PreviewCard : PreviewDetail;
  return (
    <section style={st.frame} aria-label="Listing preview">
      <div style={st.bar}>
        <strong style={{ fontSize: 13 }}>Buyer preview</strong>
        <button type="button" style={st.tab(view === 'card')} aria-pressed={view === 'card'} onClick={() => setView('card')}>Card</button>
        <button type="button" style={st.tab(view === 'detail')} aria-pressed={view === 'detail'} onClick={() => setView('detail')}>Detail page</button>
        <button type="button" style={st.tab(width === 'mobile')} aria-pressed={width === 'mobile'} onClick={() => setWidth('mobile')}>Mobile</button>
        <button type="button" style={st.tab(width === 'desktop')} aria-pressed={width === 'desktop'} onClick={() => setWidth('desktop')}>Desktop</button>
      </div>
      <div style={st.note}>Nothing is saved or published from the preview.</div>
      <div style={st.stage}>
        <div style={{ width: WIDTHS[width], maxWidth: '100%', margin: '10px auto 0' }}>
          <Layout form={form} imageSrc={imageSrc} />
        </div>
      </div>
    </section>
  );
}

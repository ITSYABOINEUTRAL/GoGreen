import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';

const row = { display: 'flex', justifyContent: 'space-between', fontSize: 14, padding: '2px 0' };

/**
 * Itemized, server-calculated total shown before payment. It refetches when
 * the inputs change (or `refreshKey` bumps after a rejected order) and tells
 * the buyer when the total moved, so a changed quote is never paid unseen.
 */
export default function OrderQuote({ params, refreshKey = 0, onQuote }) {
  const [quote, setQuote] = useState(null);
  const [error, setError] = useState('');
  const [changedFrom, setChangedFrom] = useState(null);
  const last = useRef(null);
  const key = JSON.stringify(params);

  useEffect(() => {
    let cancelled = false;
    api.getOrderQuote(params).then((res) => {
      if (cancelled) return;
      const q = res.data;
      setChangedFrom(last.current !== null && last.current !== q.total ? last.current : null);
      last.current = q.total;
      setQuote(q);
      setError('');
      onQuote?.(q);
    }).catch((e) => {
      if (cancelled) return;
      setQuote(null);
      setError(e.message || 'Could not calculate the total');
      onQuote?.(null);
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey]);

  if (error) return <div role="alert" style={{ color: '#c0392b', fontSize: 13, marginBottom: 8 }}>{error}</div>;
  if (!quote) return null;
  return (
    <div aria-label="Order total" style={{ border: '1px solid #eee', borderRadius: 8, padding: 12, marginBottom: 12 }}>
      <div style={row}><span>Subtotal ({quote.quantity} × {quote.unit_price} XLM)</span><span>{quote.subtotal} XLM</span></div>
      {quote.coupon_discount > 0 && <div style={row}><span>Coupon discount</span><span>−{quote.coupon_discount} XLM</span></div>}
      {quote.bundle_discount > 0 && <div style={row}><span>Bundle discount</span><span>−{quote.bundle_discount} XLM</span></div>}
      <div style={row}><span>Delivery</span><span>{quote.delivery} XLM</span></div>
      <div style={{ ...row, color: '#666' }}>
        <span>Platform fee ({quote.platform_fee.percent}%, paid from the farmer&apos;s share)</span><span>{quote.platform_fee.amount} XLM</span>
      </div>
      <div style={{ ...row, fontWeight: 700, borderTop: '1px solid #eee', marginTop: 4, paddingTop: 6 }}>
        <span>You pay</span><span data-testid="quote-total">{quote.total} XLM</span>
      </div>
      {changedFrom !== null && (
        <div role="alert" style={{ background: '#fff3cd', color: '#856404', borderRadius: 6, padding: '6px 10px', marginTop: 8, fontSize: 13 }}>
          The total changed from {changedFrom} to {quote.total} XLM. Please review it before you pay.
        </div>
      )}
    </div>
  );
}

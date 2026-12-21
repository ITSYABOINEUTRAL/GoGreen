import React, { useEffect, useState } from 'react';
import { api } from '../api/client';

const TEXT = {
  available: { bg: '#d8f3dc', fg: '#2d6a4f', text: 'Available in your region' },
  not_available: { bg: '#fee2e2', fg: '#b42318', text: 'Not available in your region. This is a regional restriction, not a stock or payment problem.' },
  unknown: { bg: '#fff3cd', fg: '#856404', text: 'This listing is limited to certain regions. We could not tell whether yours is included.' },
};

/** Label shown before checkout when the farmer restricted the listing to some regions. */
export default function RegionNotice({ productId, onStatus }) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let cancelled = false;
    api.getRegionAvailability(productId).then((res) => {
      if (cancelled) return;
      setInfo(res.data);
      onStatus?.(res.data.status);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [productId, onStatus]);

  if (!info || !info.restricted) return null;
  const t = TEXT[info.status] || TEXT.unknown;
  return (
    <div role="status" data-testid={`region-${info.status}`} style={{ background: t.bg, color: t.fg, borderRadius: 6, padding: '6px 10px', fontSize: 13, marginBottom: 12 }}>
      🌍 {t.text} <span style={{ opacity: 0.8 }}>(Available in: {info.regions.join(', ')})</span>
    </div>
  );
}

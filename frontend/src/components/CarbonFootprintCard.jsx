import React, { useEffect, useState } from 'react';
import { api } from '../api/client';

const FACTOR_LABELS = {
  productionMethod: 'Production method',
  packaging: 'Packaging',
  transportDistanceKm: 'Transport distance',
};

const QUALITY_LABELS = {
  verified: 'Verified farm data',
  partial: 'Partly verified',
  default: 'Published defaults',
};

/**
 * Buyer-visible carbon estimate. Shows which factors come from verified farm
 * data and which use the published fallback methodology.
 */
export default function CarbonFootprintCard({ productId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .getProductCarbon(productId)
      .then((res) => {
        if (active) setData(res.data ?? res);
      })
      .catch(() => {
        if (active) setError('Carbon estimate is not available.');
      });
    return () => {
      active = false;
    };
  }, [productId]);

  if (error) return null;
  if (!data) return null;

  const quality = data.dataQuality || 'default';
  const badgeColor = quality === 'verified' ? '#2d6a4f' : quality === 'partial' ? '#92400e' : '#555';

  return (
    <section
      aria-label="Carbon footprint estimate"
      style={{
        border: '1px solid #dcefe2',
        borderRadius: 10,
        padding: 16,
        background: '#f8fdf9',
        marginBottom: 20,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 16, fontWeight: 700, color: '#2d6a4f' }}>Carbon footprint</div>
        <span
          style={{
            fontSize: 12,
            fontWeight: 700,
            color: '#fff',
            background: badgeColor,
            borderRadius: 999,
            padding: '3px 10px',
          }}
        >
          {QUALITY_LABELS[quality] || QUALITY_LABELS.default}
        </span>
      </div>
      <div style={{ fontSize: 14, color: '#333', marginTop: 10 }}>
        <strong>{Number(data.carbonKgPerUnit).toFixed(2)} kg CO2e</strong> per unit
        {data.distanceKm ? ` · ${data.distanceKm} km transport` : ''}
      </div>
      <div style={{ fontSize: 13, color: '#666', marginTop: 6 }}>
        {Number(data.savingsPercent || 0)}% lower than the supermarket baseline.
      </div>
      {data.factors && (
        <ul style={{ margin: '12px 0 0', paddingLeft: 18, fontSize: 13, color: '#444' }}>
          {Object.entries(FACTOR_LABELS).map(([key, label]) => {
            const factor = data.factors[key];
            if (!factor) return null;
            const source = factor.source === 'verified' ? 'Verified' : 'Default';
            const value = factor.value === null ? 'not supplied' : factor.value;
            return (
              <li key={key}>
                {label}: <strong>{source}</strong>
                {factor.value !== null && ` (${value} ${factor.unit})`}
              </li>
            );
          })}
        </ul>
      )}
      <p style={{ fontSize: 12, color: '#666', margin: '10px 0 0' }}>
        Values that are not verified use the published category defaults
        ({data.fallbackMethodology || 'category_default_v1'}).
      </p>
    </section>
  );
}

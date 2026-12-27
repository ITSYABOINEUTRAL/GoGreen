import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';

const METHOD_URL = '/carbon-methodology';

const styles = {
  card: {
    border: '1px solid #cfe3d6',
    background: '#f3faf5',
    borderRadius: 10,
    padding: '12px 14px',
    margin: '12px 0',
    fontSize: 13,
    color: '#33463a',
  },
  badge: {
    display: 'inline-block',
    background: '#d8ece0',
    color: '#1f5136',
    borderRadius: 20,
    padding: '1px 8px',
    fontSize: 11,
    fontWeight: 700,
    marginLeft: 8,
    verticalAlign: 'middle',
  },
  value: { fontSize: 15, fontWeight: 700, color: '#2d6a4f', marginTop: 4 },
  summary: { cursor: 'pointer', marginTop: 6, color: '#2d6a4f', fontWeight: 600 },
  table: { width: '100%', borderCollapse: 'collapse', marginTop: 8 },
  th: { textAlign: 'left', padding: '3px 6px', borderBottom: '1px solid #dbe9e0', fontWeight: 600 },
  td: { padding: '3px 6px', borderBottom: '1px solid #e7f1eb', verticalAlign: 'top' },
  missing: { margin: '8px 0 0', paddingLeft: 18, color: '#7a4b00' },
  note: { color: '#5b6b61', marginTop: 8 },
};

function display(value, suffix = '') {
  if (value === null || value === undefined) return 'not known';
  return `${value}${suffix}`;
}

function inputRows(inputs) {
  if (!inputs) return [];
  const rows = [
    ['Quantity', display(inputs.quantity)],
    ['Category', display(inputs.category)],
    [
      'Footprint per unit',
      inputs.baseSource === 'verified_farm_inputs'
        ? `${display(inputs.baseKgPerUnit)} kg CO2e per unit (base after verified farm inputs)`
        : inputs.baseSource === 'farmer_provided'
        ? `${display(inputs.farmerProvidedKgPerUnit)} kg CO2e per unit (recorded by the farmer)`
        : `${display(inputs.categoryDefaultKgPerUnit)} kg CO2e per unit (category default)`,
    ],
    [
      'Transport',
      inputs.distanceKm === null || inputs.distanceKm === undefined || inputs.distanceKm === 0
        ? 'not known, so left out of this estimate'
        : `${inputs.transportKgPerUnit} kg CO2e per unit over ${Math.round(inputs.distanceKm)} km`,
    ],
    ['Supermarket baseline', `${display(inputs.supermarketMultiplier)}x multiplier`],
  ];
  if (inputs.factors?.productionMethod) {
    rows.push([
      'Production method',
      `${display(inputs.factors.productionMethod.value)} (${inputs.factors.productionMethod.source})`,
    ]);
  }
  if (inputs.factors?.packaging) {
    rows.push([
      'Packaging',
      `${display(inputs.factors.packaging.value)} kg CO2e per unit (${inputs.factors.packaging.source})`,
    ]);
  }
  if (inputs.factors?.transportDistanceKm?.source === 'verified') {
    rows.push([
      'Farm transport distance',
      `${display(inputs.factors.transportDistanceKm.value, ' km')} (verified)`,
    ]);
  }
  return rows;
}

export function CarbonBreakdown({ inputs, missingInputs, methodology, savedPercent }) {
  const rows = inputRows(inputs);
  return (
    <details>
      <summary style={styles.summary}>How we estimated this</summary>
      {savedPercent !== null && savedPercent !== undefined && (
        <div style={styles.note}>
          Estimated {savedPercent}% lower than the supermarket baseline.
        </div>
      )}
      {rows.length > 0 && (
        <table style={styles.table}>
          <caption style={{ textAlign: 'left', color: '#5b6b61', paddingBottom: 4 }}>
            Inputs used for this estimate
          </caption>
          <tbody>
            {rows.map(([label, value]) => (
              <tr key={label}>
                <th scope="row" style={styles.th}>{label}</th>
                <td style={styles.td}>{value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {Array.isArray(missingInputs) && missingInputs.length > 0 && (
        <div>
          <div style={{ fontWeight: 600, marginTop: 10 }}>Inputs we do not have</div>
          <ul style={styles.missing}>
            {missingInputs.map((missing) => (
              <li key={missing.field}>{missing.message}</li>
            ))}
          </ul>
        </div>
      )}
      <div style={styles.note}>
        Method {methodology?.version || 'unknown'}.{' '}
        <Link to={methodology?.url || METHOD_URL}>Read the method and its limits</Link>.
      </div>
    </details>
  );
}

/**
 * Carbon estimate shown on a product page (#421).
 * Shows the value with the word "Estimated", the inputs, the missing inputs and
 * a link to the methodology.
 */
export default function ProductCarbonEstimate({ productId, unit }) {
  const [data, setData] = useState(null);

  useEffect(() => {
    if (!productId || typeof api.getProductCarbon !== 'function') return undefined;
    let active = true;
    setData(null);
    api.getProductCarbon(productId)
      .then((result) => { if (active) setData(result?.data ?? result ?? null); })
      // A failed estimate is not an error the buyer must act on. Hide the card.
      .catch(() => { if (active) setData(null); });
    return () => { active = false; };
  }, [productId]);

  if (!data || data.carbonKgPerUnit == null) return null;

  return (
    <div style={styles.card} aria-label="Carbon footprint estimate">
      <div>
        <strong>Carbon footprint</strong>
        <span style={styles.badge}>Estimated</span>
      </div>
      <div style={styles.value}>
        {data.carbonKgPerUnit} kg CO2e per {unit || 'unit'}
      </div>
      <div style={styles.note}>
        This is an estimate, not a measured value. Administrator-verified farm inputs are used when available.
      </div>
      <CarbonBreakdown
        inputs={data.inputs}
        missingInputs={data.missingInputs}
        methodology={data.methodology}
        savedPercent={data.savingsPercent}
      />
    </div>
  );
}

/**
 * Carbon estimate snapshot stored on an order (#421). The value and the method
 * version are the ones that applied when the order was placed.
 */
export function OrderCarbonEstimate({ order }) {
  if (!order || order.carbon_estimate_kg == null || !order.carbon_methodology_version) return null;
  const kg = Number(order.carbon_estimate_kg);
  if (!Number.isFinite(kg)) return null;

  let recorded = {};
  try {
    recorded = order.carbon_estimate_inputs ? JSON.parse(order.carbon_estimate_inputs) : {};
  } catch {
    recorded = {};
  }

  return (
    <div style={styles.card} aria-label="Carbon footprint estimate for this order">
      <div>
        <strong>Estimated carbon footprint</strong>
        <span style={styles.badge}>Estimated</span>
      </div>
      <div style={styles.value}>{kg} kg CO2e for this order</div>
      <div style={styles.note}>
        Recorded when you placed the order, so later factor updates do not change it.
      </div>
      <CarbonBreakdown
        inputs={recorded.inputs}
        missingInputs={recorded.missingInputs}
        methodology={{ version: order.carbon_methodology_version, url: METHOD_URL }}
        savedPercent={recorded.savingsPercent}
      />
    </div>
  );
}

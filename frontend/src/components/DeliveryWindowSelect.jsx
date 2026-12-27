import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatDeliveryWindow } from '../utils/deliveryWindow';

/**
 * Slot picker for a farmer who publishes delivery windows. Renders nothing for
 * farmers who do not. `allowPickup` adds a pickup choice (value "pickup").
 */
export default function DeliveryWindowSelect({ windows, required, value, onChange, allowPickup = false, label }) {
  const { t } = useTranslation();
  if (!required) return null;
  if (windows.length === 0 && !allowPickup) {
    return <p role="status" style={{ color: '#a22', margin: '8px 0' }}>{t('deliveryWindow.allFull')}</p>;
  }
  return (
    <label style={{ display: 'block', marginTop: 8 }}>
      {t('deliveryWindow.label')}{' '}
      <select aria-label={label || t('deliveryWindow.label')} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t('deliveryWindow.choose')}</option>
        {windows.map((window) => (
          <option key={window.id} value={window.id}>
            {formatDeliveryWindow(window)} · {t('deliveryWindow.remaining', { count: window.remaining })}
          </option>
        ))}
        {allowPickup && <option value="pickup">{t('deliveryWindow.pickup')}</option>}
      </select>
    </label>
  );
}

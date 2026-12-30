import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useLocaleFormatters } from '../hooks/useLocaleFormat';

// Returns { rate, usd } where usd(xlmAmount) => formatted string like "≈ $0.12".
// The fiat estimate is display-only: it renders the same xlm*rate product
// through the shared locale-aware fiat formatter instead of a hardcoded
// "$" template, so approximations follow the active locale's conventions.
export function useXlmRate() {
  const [rate, setRate] = useState(null);
  const { locale, formatCurrencyForLocale } = useLocaleFormatters();

  useEffect(() => {
    const fetch = () =>
      api.getMarketRate().then(res => setRate(res.midPrice ?? null)).catch(() => {});
    fetch();
    const id = setInterval(fetch, 60000);
    return () => clearInterval(id);
  }, []);

  function usd(xlm) {
    if (!rate) return null;
    return `≈ ${formatCurrencyForLocale(xlm * rate, locale, 'USD')}`;
  }

  return { rate, usd };
}

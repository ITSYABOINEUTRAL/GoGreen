import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { api } from '../api/client';

// Trusted mapping from configured network name to explorer destination.
// Unknown/unsupported networks are intentionally absent so no misleading link
// is ever rendered.
const EXPLORER_NETWORKS = {
  mainnet: { path: 'public', label: 'Mainnet' },
  testnet: { path: 'testnet', label: 'Testnet' },
};

const NetworkContext = createContext({
  network: null,
  loading: false,
  error: null,
  explorerUrl: () => null,
  explorerNetworkLabel: null,
  refresh: () => {},
});

export function NetworkProvider({ children }) {
  const [network, setNetwork] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchNetwork = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api.getNetwork()
      .then(res => {
        if (!cancelled) {
          setNetwork(res.network);
          setLoading(false);
        }
      })
      .catch(e => {
        if (!cancelled) {
          setError(e);
          setLoading(false);
        }
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const cancel = fetchNetwork();
    return cancel;
  }, [fetchNetwork]);

  const explorerNetwork = EXPLORER_NETWORKS[network] || null;

  const explorerUrl = (type, id) => {
    if (!explorerNetwork || !type || !id) return null;
    return `https://stellar.expert/explorer/${explorerNetwork.path}/${type}/${encodeURIComponent(id)}`;
  };

  return (
    <NetworkContext.Provider
      value={{
        network,
        loading,
        error,
        explorerUrl,
        explorerNetworkLabel: explorerNetwork ? explorerNetwork.label : null,
        refresh: fetchNetwork,
      }}
    >
      {children}
    </NetworkContext.Provider>
  );
}

export function useNetwork() {
  return useContext(NetworkContext);
}

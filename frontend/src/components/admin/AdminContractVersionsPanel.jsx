import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client';

/**
 * AdminContractVersionsPanel — issue #412.
 *
 * Shows the configured contract IDs, active network, release version, artifact
 * hash status and the time of the last hash check for every maintained Soroban
 * contract. Values come from the deployment manifest plus contracts_registry;
 * the panel never renders signing material because the API does not send any.
 */

const card = {
  background: '#fff',
  borderRadius: 12,
  padding: 24,
  boxShadow: '0 1px 8px #0001',
  marginBottom: 24,
};

const HASH_STATUS_LABEL = {
  match: { label: 'Match', bg: '#d8f3dc', color: '#2d6a4f' },
  mismatch: { label: 'Mismatch', bg: '#fde8e8', color: '#c0392b' },
  unknown: { label: 'Unknown', bg: '#f1f3f5', color: '#555' },
};

function formatTime(value) {
  if (!value) return 'Never checked';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Never checked';
  return date.toLocaleString();
}

export default function AdminContractVersionsPanel({ network: initialNetwork = '' }) {
  const [network, setNetwork] = useState(initialNetwork);
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async (net) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.adminGetContractVersions(net);
      setReport(res.data ?? null);
    } catch (e) {
      setError(e?.message || 'Could not load contract versions');
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(network);
  }, [load, network]);

  const contracts = report?.contracts ?? [];
  const unmanaged = report?.unmanaged_contracts ?? [];

  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <h3 style={{ margin: 0, color: '#333' }}>🧾 Deployed Contract Versions</h3>
        <div style={{ display: 'flex', gap: 8 }}>
          <select
            aria-label="Contract versions network"
            value={network}
            onChange={(e) => setNetwork(e.target.value)}
            style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #ddd' }}
          >
            <option value="">Active network</option>
            <option value="testnet">Testnet</option>
            <option value="mainnet">Mainnet</option>
          </select>
          <button
            type="button"
            onClick={() => load(network)}
            style={{ padding: '8px 16px', borderRadius: 8, border: 'none', background: '#2d6a4f', color: '#fff', cursor: 'pointer', fontWeight: 600 }}
          >
            Refresh
          </button>
        </div>
      </div>

      {report?.manifest && !report.manifest.available && (
        <div role="alert" style={{ marginTop: 16, padding: 12, borderRadius: 8, background: '#fff4e6', border: '1px solid #f9a825', color: '#7a5800', fontSize: 14 }}>
          The deployment manifest is not available ({report.manifest.reason}). Contract version status cannot be verified.
          {report.warnings?.[0]?.support_reference && (
            <div style={{ marginTop: 6, fontFamily: 'monospace', fontSize: 12 }}>
              Support reference: {report.warnings[0].support_reference}
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div style={{ color: '#888', fontSize: 14, marginTop: 16 }}>Loading…</div>
      ) : error ? (
        <div role="alert" style={{ color: '#c0392b', fontSize: 14, marginTop: 16 }}>{error}</div>
      ) : contracts.length === 0 ? (
        <div style={{ color: '#888', fontSize: 14, marginTop: 16 }}>No maintained contracts are configured.</div>
      ) : (
        <div style={{ overflowX: 'auto', marginTop: 16 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <caption style={{ textAlign: 'left', color: '#666', fontSize: 12, paddingBottom: 8 }}>
              Network: {report?.network} · Manifest updated: {report?.manifest?.updated_at ? formatTime(report.manifest.updated_at) : 'unknown'}
            </caption>
            <thead>
              <tr style={{ borderBottom: '2px solid #eee', textAlign: 'left' }}>
                <th style={{ padding: '8px 10px' }}>Contract</th>
                <th style={{ padding: '8px 10px' }}>Contract ID</th>
                <th style={{ padding: '8px 10px' }}>Network</th>
                <th style={{ padding: '8px 10px' }}>Version</th>
                <th style={{ padding: '8px 10px' }}>Artifact hash</th>
                <th style={{ padding: '8px 10px' }}>Last checked</th>
              </tr>
            </thead>
            <tbody>
              {contracts.map((c) => {
                const hash = HASH_STATUS_LABEL[c.artifact_hash?.status] || HASH_STATUS_LABEL.unknown;
                return (
                  <tr key={`${c.contract_id}-${c.network}`} style={{ borderBottom: '1px solid #f0f0f0', background: c.stale ? '#fffdf5' : '#fff' }}>
                    <td style={{ padding: '8px 10px', fontWeight: 600 }}>{c.contract_name || '—'}</td>
                    <td style={{ padding: '8px 10px', fontFamily: 'monospace', fontSize: 12 }}>{c.contract_id || '—'}</td>
                    <td style={{ padding: '8px 10px' }}>{c.network}</td>
                    <td style={{ padding: '8px 10px' }}>{c.release_version || '—'}</td>
                    <td style={{ padding: '8px 10px' }}>
                      <span style={{ background: hash.bg, color: hash.color, borderRadius: 4, padding: '2px 8px', fontWeight: 600, fontSize: 12 }}>
                        {hash.label}
                      </span>
                      {c.warnings?.length > 0 && (
                        <ul style={{ margin: '6px 0 0', paddingLeft: 16, color: '#7a5800', fontSize: 12 }}>
                          {c.warnings.map((w) => (
                            <li key={w.type}>
                              {w.message}
                              {w.support_reference ? ` (ref: ${w.support_reference})` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                    <td style={{ padding: '8px 10px', color: c.stale ? '#b26a00' : '#666', whiteSpace: 'nowrap' }}>
                      {formatTime(c.last_checked_at)}
                      {c.stale && <div style={{ fontSize: 11 }}>Stale</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {unmanaged.length > 0 && (
            <div style={{ marginTop: 20 }}>
              <h4 style={{ margin: '0 0 8px', fontSize: 14, color: '#333' }}>
                Registered but not in the manifest ({unmanaged.length})
              </h4>
              <ul style={{ margin: 0, paddingLeft: 18, color: '#666', fontSize: 13 }}>
                {unmanaged.map((u) => (
                  <li key={u.contract_id}>
                    {u.name} — {u.network} ({u.contract_id})
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

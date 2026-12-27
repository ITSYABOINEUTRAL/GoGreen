import React, { useMemo, useState } from 'react';
import { api } from '../api/client';

/**
 * ContractSimulationPreview — Issue #414
 *
 * Lets a user simulate a Soroban contract call through the backend before
 * asking their wallet to sign. The preview is a prediction only: it never
 * claims that a call has been confirmed on-chain. A failed, expired or stale
 * simulation disables the sign button and explains the next step.
 */

const NETWORKS = ['testnet', 'mainnet'];

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

function formatStateChange(stateChange) {
  if (!stateChange || !stateChange.supported) {
    return stateChange?.note || 'This view cannot decode the predicted state change.';
  }
  if (stateChange.summary == null) return 'No return value';
  if (typeof stateChange.summary === 'string') return stateChange.summary;
  return JSON.stringify(stateChange.summary);
}

export default function ContractSimulationPreview({
  contractId: initialContractId = '',
  method: initialMethod = '',
  args: initialArgs = [],
  walletAccount: initialWalletAccount = '',
  network: initialNetwork = 'testnet',
  onSignRequested,
}) {
  const [contractId, setContractId] = useState(initialContractId);
  const [method, setMethod] = useState(initialMethod);
  const [argsText, setArgsText] = useState(JSON.stringify(initialArgs ?? []));
  const [walletAccount, setWalletAccount] = useState(initialWalletAccount);
  const [network, setNetwork] = useState(initialNetwork);

  const [simulation, setSimulation] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [loading, setLoading] = useState(false);
  const [signing, setSigning] = useState(false);
  const [error, setError] = useState(null);
  const [validationBlock, setValidationBlock] = useState(null);

  function parseArgs() {
    const parsed = JSON.parse(argsText || '[]');
    if (!Array.isArray(parsed)) throw new Error('Arguments must be a JSON array.');
    return parsed;
  }

  const stale = useMemo(() => {
    if (!simulation || !snapshot) return false;
    let currentArgs;
    try {
      currentArgs = JSON.parse(argsText || '[]');
    } catch {
      return true;
    }
    return (
      contractId.trim() !== snapshot.contractId ||
      method.trim() !== snapshot.method ||
      walletAccount.trim() !== snapshot.walletAccount ||
      network !== snapshot.network ||
      JSON.stringify(currentArgs) !== JSON.stringify(snapshot.args)
    );
  }, [simulation, snapshot, contractId, method, argsText, walletAccount, network]);

  const expired = useMemo(
    () => Boolean(simulation?.expires_at) && Date.parse(simulation.expires_at) <= Date.now(),
    [simulation],
  );

  const signDisabled =
    loading ||
    signing ||
    !simulation ||
    !simulation.success ||
    simulation.signing_allowed === false ||
    stale ||
    expired;

  async function handleSimulate() {
    setError(null);
    setValidationBlock(null);
    let args;
    try {
      args = parseArgs();
    } catch (e) {
      setError(e.message || 'Arguments must be a JSON array.');
      return;
    }

    setLoading(true);
    try {
      const res = await api.simulateContractCall({
        contractId: contractId.trim(),
        method: method.trim(),
        args,
        walletAccount: walletAccount.trim() || null,
        network,
      });
      const preview = res?.data ?? res;
      setSimulation(preview);
      setSnapshot({
        contractId: contractId.trim(),
        method: method.trim(),
        args,
        walletAccount: walletAccount.trim(),
        network,
      });
    } catch (e) {
      setSimulation(null);
      setSnapshot(null);
      setError(e.message || 'Could not simulate this contract call.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSign() {
    if (signDisabled || !simulation || !snapshot) return;
    setValidationBlock(null);
    setSigning(true);
    try {
      const res = await api.validateContractSimulation({
        simulationId: simulation.simulation_id,
        contractId: snapshot.contractId,
        method: snapshot.method,
        args: snapshot.args,
        walletAccount: snapshot.walletAccount || null,
      });
      const data = res?.data ?? res;
      if (data && data.valid && data.signing_allowed) {
        onSignRequested?.(simulation);
      } else {
        setValidationBlock({
          message: data?.message || 'This simulation can no longer authorize signing.',
          next_step: data?.next_step || 'Run the simulation again before signing.',
        });
      }
    } catch (e) {
      setValidationBlock({
        message: e.message || 'Could not validate this simulation.',
        next_step: 'Run the simulation again before signing.',
      });
    } finally {
      setSigning(false);
    }
  }

  const s = {
    card: {
      background: '#fff',
      borderRadius: 12,
      padding: 24,
      boxShadow: '0 1px 8px #0001',
      border: '1px solid #e0e0e0',
    },
    label: { display: 'block', fontSize: 12, fontWeight: 600, color: '#555', marginBottom: 4 },
    input: {
      width: '100%',
      padding: '8px 10px',
      border: '1px solid #ccc',
      borderRadius: 6,
      fontSize: 13,
      boxSizing: 'border-box',
      marginBottom: 12,
    },
    btn: {
      background: '#2d6a4f',
      color: '#fff',
      border: 'none',
      borderRadius: 8,
      padding: '10px 18px',
      cursor: 'pointer',
      fontWeight: 600,
    },
    btnDisabled: { background: '#9e9e9e', cursor: 'not-allowed' },
    alert: {
      background: '#fff3cd',
      border: '1px solid #ffc107',
      borderRadius: 8,
      padding: '10px 14px',
      color: '#7a5800',
      fontSize: 13,
      marginTop: 12,
    },
    errorAlert: {
      background: '#fee',
      border: '1px solid #f5c2c7',
      borderRadius: 8,
      padding: '10px 14px',
      color: '#b02a37',
      fontSize: 13,
      marginTop: 12,
    },
    detailRow: { display: 'flex', gap: 8, fontSize: 13, padding: '4px 0' },
    detailKey: { color: '#666', minWidth: 160 },
  };

  return (
    <div style={s.card}>
      <h3 style={{ margin: '0 0 8px', fontSize: 16, color: '#333' }}>Contract call preview</h3>
      <p style={{ margin: '0 0 16px', fontSize: 13, color: '#666' }}>
        Simulate a Soroban contract call and review its predicted effects before asking your wallet to sign.
      </p>

      <label htmlFor="sim-contract-id" style={s.label}>Contract ID</label>
      <input
        id="sim-contract-id"
        style={s.input}
        value={contractId}
        onChange={(e) => setContractId(e.target.value)}
        placeholder="C…"
      />

      <label htmlFor="sim-method" style={s.label}>Method</label>
      <input
        id="sim-method"
        style={s.input}
        value={method}
        onChange={(e) => setMethod(e.target.value)}
        placeholder="deposit"
      />

      <label htmlFor="sim-args" style={s.label}>Arguments (JSON array)</label>
      <textarea
        id="sim-args"
        style={{ ...s.input, minHeight: 60, fontFamily: 'monospace' }}
        value={argsText}
        onChange={(e) => setArgsText(e.target.value)}
      />

      <label htmlFor="sim-wallet" style={s.label}>Wallet account</label>
      <input
        id="sim-wallet"
        style={s.input}
        value={walletAccount}
        onChange={(e) => setWalletAccount(e.target.value)}
        placeholder="G…"
      />

      <label htmlFor="sim-network" style={s.label}>Network</label>
      <select
        id="sim-network"
        style={s.input}
        value={network}
        onChange={(e) => setNetwork(e.target.value)}
      >
        {NETWORKS.map((n) => (
          <option key={n} value={n}>{n}</option>
        ))}
      </select>

      <button
        type="button"
        style={{ ...s.btn, ...(loading ? s.btnDisabled : {}) }}
        onClick={handleSimulate}
        disabled={loading}
      >
        {loading ? 'Simulating…' : 'Simulate contract call'}
      </button>

      {error && (
        <div role="alert" style={s.errorAlert}>
          {error}
        </div>
      )}

      {simulation && (
        <div role="region" aria-label="Simulation preview" style={{ marginTop: 20, borderTop: '1px solid #eee', paddingTop: 16 }}>
          <h4 style={{ margin: '0 0 4px', fontSize: 14, color: '#333' }}>
            Simulation preview (not confirmed on-chain)
          </h4>
          <p style={{ margin: '0 0 12px', fontSize: 12, color: '#7a5800' }}>
            This is a simulation only. It is not confirmed on-chain.
          </p>

          <div style={s.detailRow}><span style={s.detailKey}>Network</span><span>{simulation.network}</span></div>
          <div style={s.detailRow}><span style={s.detailKey}>Contract</span><span style={{ wordBreak: 'break-all' }}>{simulation.contract_id}</span></div>
          <div style={s.detailRow}><span style={s.detailKey}>Method</span><span>{simulation.method}</span></div>
          <div style={s.detailRow}><span style={s.detailKey}>Operation</span><span>{simulation.operation?.label || simulation.method}</span></div>
          <div style={s.detailRow}><span style={s.detailKey}>Arguments</span><span style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{JSON.stringify(simulation.operation?.args ?? [])}</span></div>
          <div style={s.detailRow}><span style={s.detailKey}>Expected state change</span><span style={{ wordBreak: 'break-all' }}>{formatStateChange(simulation.state_change)}</span></div>
          <div style={s.detailRow}>
            <span style={s.detailKey}>Required signer(s)</span>
            <span>
              {Array.isArray(simulation.required_signers) && simulation.required_signers.length > 0
                ? simulation.required_signers.join(', ')
                : 'None'}
            </span>
          </div>
          <div style={s.detailRow}><span style={s.detailKey}>Estimated fee (stroops)</span><span>{simulation.fee_stroops ?? '—'}</span></div>
          <div style={s.detailRow}><span style={s.detailKey}>Simulation expires</span><span>{formatTime(simulation.expires_at)}</span></div>

          {!simulation.success && (
            <div role="alert" style={s.errorAlert}>
              <div>{simulation.blocked?.message || simulation.error || 'The simulation failed.'}</div>
              {simulation.blocked?.next_step && <div>{simulation.blocked.next_step}</div>}
            </div>
          )}

          {simulation.success && stale && (
            <div role="alert" style={s.alert}>
              Call details changed after this simulation. Run the simulation again before signing.
            </div>
          )}

          {simulation.success && !stale && expired && (
            <div role="alert" style={s.alert}>
              This simulation has expired. Run the simulation again before signing.
            </div>
          )}

          {validationBlock && (
            <div role="alert" style={s.errorAlert}>
              <div>{validationBlock.message}</div>
              <div>{validationBlock.next_step}</div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
            <button
              type="button"
              style={{ ...s.btn, ...(signDisabled ? s.btnDisabled : {}) }}
              disabled={signDisabled}
              onClick={handleSign}
            >
              {signing ? 'Checking simulation…' : 'Sign with wallet'}
            </button>
            <button
              type="button"
              style={{ ...s.btn, background: '#fff', color: '#2d6a4f', border: '1px solid #2d6a4f' }}
              onClick={handleSimulate}
              disabled={loading}
            >
              Simulate again
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

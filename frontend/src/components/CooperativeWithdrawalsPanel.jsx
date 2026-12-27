import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';

/**
 * CooperativeWithdrawalsPanel — Issue #416
 *
 * Creates and reviews cooperative treasury withdrawal proposals. Proposals
 * remain pending until the configured number of distinct active cooperative
 * signers approves the exact destination, asset, amount and expiration.
 * Changing details invalidates earlier approvals. Executed proposals show the
 * final transaction hash.
 */

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

function toLocalInput(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function CooperativeWithdrawalsPanel({ cooperativeId }) {
  const [proposals, setProposals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [creating, setCreating] = useState(false);

  const [destination, setDestination] = useState('');
  const [asset, setAsset] = useState('XLM');
  const [amount, setAmount] = useState('');
  const [expiresAt, setExpiresAt] = useState('');

  const [editing, setEditing] = useState(null);
  const [editDestination, setEditDestination] = useState('');
  const [editAsset, setEditAsset] = useState('XLM');
  const [editAmount, setEditAmount] = useState('');
  const [editExpiresAt, setEditExpiresAt] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getCooperativeWithdrawals(cooperativeId);
      const list = res?.data ?? res ?? [];
      setProposals(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e.message || 'Could not load withdrawal proposals.');
    } finally {
      setLoading(false);
    }
  }, [cooperativeId]);

  useEffect(() => {
    if (cooperativeId != null) load();
  }, [cooperativeId, load]);

  async function handleCreate(event) {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setCreating(true);
    try {
      const body = {
        destination: destination.trim(),
        asset: asset.trim() || 'XLM',
        amount: Number(amount),
      };
      if (expiresAt) body.expires_at = new Date(expiresAt).toISOString();
      await api.createCooperativeWithdrawal(cooperativeId, body);
      setMessage('Withdrawal proposal created. It stays pending until enough signers approve.');
      setDestination('');
      setAsset('XLM');
      setAmount('');
      setExpiresAt('');
      await load();
    } catch (e) {
      setError(e.message || 'Could not create withdrawal proposal.');
    } finally {
      setCreating(false);
    }
  }

  async function handleApprove(proposal) {
    setError(null);
    setMessage(null);
    setBusyId(proposal.id);
    try {
      const res = await api.approveCooperativeWithdrawal(cooperativeId, proposal.id);
      const data = res?.data ?? res;
      setMessage(
        data && data.threshold_met
          ? `Approval recorded (${data.approvals_count}/${data.required_approvals}). Proposal is ready to execute.`
          : `Approval recorded (${data?.approvals_count ?? '?'}/${data?.required_approvals ?? '?'}).`,
      );
      await load();
    } catch (e) {
      setError(e.message || 'Could not approve withdrawal proposal.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleExecute(proposal) {
    setError(null);
    setMessage(null);
    setBusyId(proposal.id);
    try {
      const res = await api.executeCooperativeWithdrawal(cooperativeId, proposal.id);
      const data = res?.data ?? res;
      setMessage(`Withdrawal executed. Transaction hash: ${data?.tx_hash || 'recorded'}`);
      await load();
    } catch (e) {
      setError(e.message || 'Could not execute withdrawal proposal.');
    } finally {
      setBusyId(null);
    }
  }

  function startEdit(proposal) {
    setEditing(proposal.id);
    setEditDestination(proposal.destination || '');
    setEditAsset(proposal.asset || 'XLM');
    setEditAmount(String(proposal.amount ?? ''));
    setEditExpiresAt(toLocalInput(proposal.expires_at));
  }

  async function handleSaveEdit(event, proposal) {
    event.preventDefault();
    setError(null);
    setMessage(null);
    setBusyId(proposal.id);
    try {
      const body = {
        destination: editDestination.trim(),
        asset: editAsset.trim() || 'XLM',
        amount: Number(editAmount),
      };
      if (editExpiresAt) body.expires_at = new Date(editExpiresAt).toISOString();
      const res = await api.updateCooperativeWithdrawal(cooperativeId, proposal.id, body);
      const data = res?.data ?? res;
      setMessage(
        data?.invalidated_approvals
          ? 'Proposal details updated. Earlier approvals were invalidated and members must approve again.'
          : 'Proposal details updated.',
      );
      setEditing(null);
      await load();
    } catch (e) {
      setError(e.message || 'Could not update withdrawal proposal.');
    } finally {
      setBusyId(null);
    }
  }

  const s = {
    card: {
      background: '#fff',
      borderRadius: 12,
      padding: 24,
      boxShadow: '0 1px 8px #0001',
      border: '1px solid #e0e0e0',
      marginTop: 24,
    },
    label: { display: 'block', fontSize: 12, fontWeight: 600, color: '#555', marginBottom: 4 },
    input: {
      width: '100%',
      padding: '8px 10px',
      border: '1px solid #ccc',
      borderRadius: 6,
      fontSize: 13,
      boxSizing: 'border-box',
      marginBottom: 10,
    },
    btn: {
      background: '#2d6a4f',
      color: '#fff',
      border: 'none',
      borderRadius: 8,
      padding: '8px 14px',
      cursor: 'pointer',
      fontWeight: 600,
      fontSize: 13,
    },
    btnOutline: {
      background: '#fff',
      color: '#2d6a4f',
      border: '1px solid #2d6a4f',
      borderRadius: 8,
      padding: '8px 14px',
      cursor: 'pointer',
      fontWeight: 600,
      fontSize: 13,
    },
    btnDisabled: { background: '#9e9e9e', border: '1px solid #9e9e9e', color: '#fff', cursor: 'not-allowed' },
    error: {
      background: '#fee',
      border: '1px solid #f5c2c7',
      borderRadius: 8,
      padding: '10px 14px',
      color: '#b02a37',
      fontSize: 13,
      marginTop: 12,
    },
    ok: {
      background: '#d8f3dc',
      border: '1px solid #b7e4c7',
      borderRadius: 8,
      padding: '10px 14px',
      color: '#2d6a4f',
      fontSize: 13,
      marginTop: 12,
    },
    item: {
      border: '1px solid #eee',
      borderRadius: 10,
      padding: 14,
      marginBottom: 12,
    },
  };

  return (
    <div style={s.card}>
      <h3 style={{ margin: '0 0 8px', fontSize: 16, color: '#333' }}>
        Cooperative treasury withdrawals
      </h3>
      <p style={{ margin: '0 0 16px', fontSize: 13, color: '#666' }}>
        A withdrawal stays pending until the required number of distinct active cooperative signers approves
        the exact destination, asset, amount and expiration.
      </p>

      <form onSubmit={handleCreate} style={{ marginBottom: 20 }}>
        <label htmlFor="withdraw-destination" style={s.label}>Destination</label>
        <input
          id="withdraw-destination"
          style={s.input}
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          placeholder="G…"
        />

        <label htmlFor="withdraw-asset" style={s.label}>Asset</label>
        <input
          id="withdraw-asset"
          style={s.input}
          value={asset}
          onChange={(e) => setAsset(e.target.value)}
          placeholder="XLM"
        />

        <label htmlFor="withdraw-amount" style={s.label}>Amount</label>
        <input
          id="withdraw-amount"
          type="number"
          min="0"
          step="any"
          style={s.input}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="100"
        />

        <label htmlFor="withdraw-expires" style={s.label}>Expiration</label>
        <input
          id="withdraw-expires"
          type="datetime-local"
          style={s.input}
          value={expiresAt}
          onChange={(e) => setExpiresAt(e.target.value)}
        />

        <button
          type="submit"
          style={{ ...s.btn, ...(creating ? s.btnDisabled : {}) }}
          disabled={creating}
        >
          {creating ? 'Creating…' : 'Create withdrawal proposal'}
        </button>
      </form>

      {error && (
        <div role="alert" style={s.error}>
          {error}
        </div>
      )}
      {message && (
        <div role="status" style={s.ok}>
          {message}
        </div>
      )}

      {loading ? (
        <p style={{ fontSize: 13, color: '#666' }}>Loading withdrawal proposals…</p>
      ) : proposals.length === 0 ? (
        <p style={{ fontSize: 13, color: '#666' }}>No withdrawal proposals yet.</p>
      ) : (
        <div>
          {proposals.map((p) => (
            <div key={p.id} style={s.item} data-testid={`withdrawal-proposal-${p.id}`}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  {p.amount} {p.asset} to {p.destination}
                </div>
                <div style={{ fontSize: 12, color: '#666' }}>Status: {p.status}</div>
              </div>
              <div style={{ fontSize: 12, color: '#555', marginTop: 4 }}>
                Destination: {p.destination} · Asset: {p.asset} · Amount: {p.amount} · Expires: {formatTime(p.expires_at)}
              </div>
              <div style={{ fontSize: 12, color: '#555', marginTop: 2 }}>
                Approvals: {p.approvals_count}/{p.required_approvals}
                {p.expired ? ' · Expired' : ''}
              </div>
              {p.tx_hash && (
                <div style={{ fontSize: 12, color: '#2d6a4f', marginTop: 2, wordBreak: 'break-all' }}>
                  Transaction hash: {p.tx_hash}
                  {p.executed_at ? ` · ${formatTime(p.executed_at)}` : ''}
                </div>
              )}

              {editing === p.id ? (
                <form onSubmit={(e) => handleSaveEdit(e, p)} style={{ marginTop: 10 }}>
                  <label htmlFor={`edit-destination-${p.id}`} style={s.label}>Edit destination</label>
                  <input
                    id={`edit-destination-${p.id}`}
                    style={s.input}
                    value={editDestination}
                    onChange={(e) => setEditDestination(e.target.value)}
                  />
                  <label htmlFor={`edit-asset-${p.id}`} style={s.label}>Edit asset</label>
                  <input
                    id={`edit-asset-${p.id}`}
                    style={s.input}
                    value={editAsset}
                    onChange={(e) => setEditAsset(e.target.value)}
                  />
                  <label htmlFor={`edit-amount-${p.id}`} style={s.label}>Edit amount</label>
                  <input
                    id={`edit-amount-${p.id}`}
                    type="number"
                    min="0"
                    step="any"
                    style={s.input}
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value)}
                  />
                  <label htmlFor={`edit-expires-${p.id}`} style={s.label}>Edit expiration</label>
                  <input
                    id={`edit-expires-${p.id}`}
                    type="datetime-local"
                    style={s.input}
                    value={editExpiresAt}
                    onChange={(e) => setEditExpiresAt(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="submit" style={s.btn} disabled={busyId === p.id}>Save details</button>
                    <button type="button" style={s.btnOutline} onClick={() => setEditing(null)}>Cancel</button>
                  </div>
                </form>
              ) : (
                <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    style={{ ...s.btn, ...(p.status !== 'pending' || busyId === p.id ? s.btnDisabled : {}) }}
                    disabled={p.status !== 'pending' || busyId === p.id}
                    onClick={() => handleApprove(p)}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    style={{ ...s.btn, ...(p.can_execute && busyId !== p.id ? {} : s.btnDisabled) }}
                    disabled={!p.can_execute || busyId === p.id}
                    onClick={() => handleExecute(p)}
                  >
                    Execute withdrawal
                  </button>
                  <button
                    type="button"
                    style={{ ...s.btnOutline, ...(p.status !== 'pending' ? s.btnDisabled : {}) }}
                    disabled={p.status !== 'pending'}
                    onClick={() => startEdit(p)}
                  >
                    Change details
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

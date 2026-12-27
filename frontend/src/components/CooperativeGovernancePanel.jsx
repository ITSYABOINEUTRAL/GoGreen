import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';

/**
 * CooperativeGovernancePanel — Issue #415
 *
 * Lets an authorized cooperative member configure the treasury signer set and
 * approval threshold. Shows a live preview (signer count, required approvals,
 * effective ledger), blocks impossible policies, and lists the audit history.
 */

function parseSignersInput(text) {
  return String(text || '')
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function CooperativeGovernancePanel({ cooperativeId }) {
  const [policy, setPolicy] = useState(null);
  const [configured, setConfigured] = useState(false);
  const [history, setHistory] = useState([]);
  const [signersText, setSignersText] = useState('');
  const [threshold, setThreshold] = useState('1');
  const [preview, setPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [govRes, histRes] = await Promise.all([
        api.getCooperativeGovernance(cooperativeId),
        api.getCooperativeGovernanceHistory(cooperativeId),
      ]);
      const data = govRes?.data ?? govRes;
      setConfigured(Boolean(data?.configured));
      setPolicy(data?.policy || null);
      setPreview(data?.preview || null);
      if (data?.policy) {
        setSignersText((data.policy.signers || []).join(', '));
        setThreshold(String(data.policy.threshold ?? 1));
      }
      const list = histRes?.data ?? histRes ?? [];
      setHistory(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e.message || 'Could not load cooperative governance.');
    } finally {
      setLoading(false);
    }
  }, [cooperativeId]);

  useEffect(() => {
    if (cooperativeId != null) load();
  }, [cooperativeId, load]);

  async function handlePreview() {
    setError(null);
    setMessage(null);
    setPreviewing(true);
    try {
      const res = await api.previewCooperativeGovernance(cooperativeId, {
        signers: parseSignersInput(signersText),
        threshold: Number.parseInt(threshold, 10),
      });
      setPreview(res?.data ?? res);
    } catch (e) {
      setError(e.message || 'Could not preview the governance policy.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleSave() {
    setError(null);
    setMessage(null);
    setSaving(true);
    try {
      const res = await api.updateCooperativeGovernance(cooperativeId, {
        signers: parseSignersInput(signersText),
        threshold: Number.parseInt(threshold, 10),
      });
      const data = res?.data ?? res;
      setPolicy(data.policy);
      setPreview(data.preview);
      setConfigured(true);
      setMessage('Cooperative treasury policy updated.');
      const histRes = await api.getCooperativeGovernanceHistory(cooperativeId);
      const list = histRes?.data ?? histRes ?? [];
      setHistory(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e.message || 'Could not update the governance policy.');
      if (e.details?.preview) setPreview(e.details.preview);
    } finally {
      setSaving(false);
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
  };

  const previewInvalid = preview && preview.valid === false;

  return (
    <div style={s.card}>
      <h3 style={{ margin: '0 0 8px', fontSize: 16, color: '#333' }}>
        Cooperative treasury signers & approvals
      </h3>

      {loading ? (
        <p style={{ fontSize: 13, color: '#666' }}>Loading governance policy…</p>
      ) : (
        <>
          <div style={{ fontSize: 13, color: '#555', marginBottom: 16 }}>
            {configured && policy ? (
              <>
                Current policy: <strong>{policy.threshold}</strong> of <strong>{policy.signers.length}</strong> signer(s)
                required · effective ledger <strong>{policy.effective_ledger}</strong>
              </>
            ) : (
              <>No treasury policy configured yet.</>
            )}
          </div>

          <label htmlFor="coop-gov-signers" style={s.label}>
            Signers (cooperative member IDs or Stellar public keys)
          </label>
          <input
            id="coop-gov-signers"
            style={s.input}
            value={signersText}
            onChange={(e) => setSignersText(e.target.value)}
            placeholder="1, 2 or G…"
          />

          <label htmlFor="coop-gov-threshold" style={s.label}>
            Required approvals
          </label>
          <input
            id="coop-gov-threshold"
            type="number"
            min="1"
            style={s.input}
            value={threshold}
            onChange={(e) => setThreshold(e.target.value)}
          />

          <div style={{ display: 'flex', gap: 10 }}>
            <button
              type="button"
              style={{ ...s.btn, background: '#fff', color: '#2d6a4f', border: '1px solid #2d6a4f' }}
              onClick={handlePreview}
              disabled={previewing}
            >
              {previewing ? 'Previewing…' : 'Preview policy'}
            </button>
            <button
              type="button"
              style={{ ...s.btn, ...(previewInvalid || saving ? s.btnDisabled : {}) }}
              onClick={handleSave}
              disabled={previewInvalid || saving}
            >
              {saving ? 'Saving…' : 'Save policy'}
            </button>
          </div>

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

          {preview && (
            <div
              role="region"
              aria-label="Policy preview"
              style={{ marginTop: 16, borderTop: '1px solid #eee', paddingTop: 12 }}
            >
              <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Policy preview</h4>
              <div style={{ fontSize: 13 }}>
                Signer count: <strong>{preview.signer_count}</strong>
              </div>
              <div style={{ fontSize: 13 }}>
                Required approvals: <strong>{preview.required_approvals}</strong>
              </div>
              <div style={{ fontSize: 13 }}>
                Effective ledger sequence: <strong>{preview.effective_ledger}</strong>
              </div>
              {preview.valid === false && (
                <div role="alert" style={s.error}>
                  {(preview.errors && preview.errors.length > 0
                    ? preview.errors
                    : ['This policy is invalid.']
                  ).map((msg) => (
                    <div key={msg}>{msg}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ marginTop: 20 }}>
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>Governance history</h4>
            {history.length === 0 ? (
              <p style={{ fontSize: 13, color: '#666' }}>No policy changes recorded yet.</p>
            ) : (
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: '#555' }}>
                {history.map((entry) => (
                  <li key={entry.id} style={{ marginBottom: 6 }}>
                    {entry.new_threshold} of {entry.new_signers.length} signer(s) required · effective ledger{' '}
                    {entry.effective_ledger}
                    {entry.created_at ? ` · ${new Date(entry.created_at).toLocaleString()}` : ''}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

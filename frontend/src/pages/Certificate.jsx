import React, { useEffect, useState, useCallback } from 'react';
import { Helmet } from 'react-helmet-async';
import { useParams, Link } from 'react-router-dom';
import { api } from '../api/client';

const s = {
  page: { maxWidth: 760, margin: '0 auto', padding: 24, lineHeight: 1.6, color: '#25352b' },
  card: { border: '1px solid #cfe3d6', background: '#f7fcf9', borderRadius: 12, padding: '18px 20px', marginTop: 12 },
  label: { color: '#5b6b61', fontSize: 12, textTransform: 'uppercase', letterSpacing: 0.4 },
  value: { fontWeight: 600, marginBottom: 10, wordBreak: 'break-all' },
  badge: { display: 'inline-block', borderRadius: 20, padding: '2px 10px', fontSize: 12, fontWeight: 700 },
  actions: { display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 16 },
  button: {
    padding: '8px 14px',
    borderRadius: 8,
    border: '1px solid #2d6a4f',
    background: '#2d6a4f',
    color: '#fff',
    cursor: 'pointer',
    fontWeight: 600,
  },
  linkButton: { padding: '8px 14px', borderRadius: 8, border: '1px solid #2d6a4f', color: '#2d6a4f', fontWeight: 600 },
  error: { color: '#c0392b' },
};

function Field({ label, value }) {
  if (value === null || value === undefined || value === '') return null;
  return (
    <div>
      <div style={s.label}>{label}</div>
      <div style={s.value}>{value}</div>
    </div>
  );
}

/**
 * Public carbon offset certificate (#422). No login is needed: the payload
 * holds no buyer data. A verifier can check the record against the contract.
 */
export default function Certificate() {
  const { reference } = useParams();
  const [certificate, setCertificate] = useState(null);
  const [error, setError] = useState('');
  const [verification, setVerification] = useState(null);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    let active = true;
    setCertificate(null);
    setError('');
    api.getCertificate(reference)
      .then((result) => { if (active) setCertificate(result?.data ?? result ?? null); })
      .catch(() => { if (active) setError('This certificate was not found.'); });
    return () => { active = false; };
  }, [reference]);

  const verify = useCallback(async () => {
    setVerifying(true);
    try {
      const result = await api.verifyCertificate(reference);
      setVerification(result?.data ?? result ?? null);
    } catch {
      setVerification({ valid: false, checks: {} });
    } finally {
      setVerifying(false);
    }
  }, [reference]);

  if (error) {
    return (
      <div style={s.page}>
        <h1 style={{ color: '#2d6a4f' }}>Certificate not found</h1>
        <p style={s.error}>{error}</p>
        <Link to="/marketplace">Back to the marketplace</Link>
      </div>
    );
  }

  if (!certificate) {
    return <div style={s.page}>Loading certificate…</div>;
  }

  const valid = verification?.valid;
  const badgeStyle = {
    ...s.badge,
    background: verification ? (valid ? '#d8ece0' : '#fde2e1') : '#eef2ef',
    color: verification ? (valid ? '#1f5136' : '#8a1f1a') : '#42544a',
  };

  return (
    <div style={s.page}>
      <Helmet>
        <title>Carbon offset certificate {certificate.reference} · GoGreen</title>
        <meta
          name="description"
          content="Public, verifiable GoGreen certificate for a retired carbon offset."
        />
      </Helmet>

      <h1 style={{ color: '#2d6a4f', marginBottom: 4 }}>Carbon offset certificate</h1>
      <div style={badgeStyle}>{verification ? (valid ? 'Verified' : 'Not verified') : 'Public record'}</div>

      <div style={s.card}>
        <Field label="Reference" value={certificate.reference} />
        <Field label="Project" value={certificate.project} />
        <Field label="Quantity" value={`${certificate.quantityKgCo2} kg CO2e`} />
        <Field label="Methodology" value={certificate.methodology} />
        <Field label="Retirement transaction" value={certificate.retirementTxHash} />
        <Field label="Offset record transaction" value={certificate.offsetTxHash} />
        <Field label="Retired at" value={certificate.retiredAt} />
        <Field label="Issued at" value={certificate.issuedAt} />
        <Field label="Content hash" value={certificate.contentHash} />
      </div>

      <p style={{ fontSize: 13, color: '#5b6b61' }}>
        This certificate covers one retired offset. It holds no buyer personal data. The carbon
        amount behind it is an estimate, not a measured value. Read the{' '}
        <Link to="/carbon-methodology">carbon estimate method</Link>.
      </p>

      <div style={s.actions}>
        <button type="button" style={s.button} onClick={verify} disabled={verifying}>
          {verifying ? 'Checking…' : 'Verify against the contract'}
        </button>
        <a
          style={s.linkButton}
          href={`/api/v1/certificates/${encodeURIComponent(certificate.reference)}/file`}
        >
          Download certificate
        </a>
      </div>

      {verification && (
        <div style={s.card} role="status">
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            {valid ? 'The record matches the contract.' : 'The record does not match the contract.'}
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            <li>Content hash matches: {verification.checks?.hashMatches ? 'yes' : 'no'}</li>
            <li>Retired on-chain: {verification.checks?.retiredOnChain ? 'yes' : 'no'}</li>
            <li>Amount matches: {verification.checks?.amountMatches ? 'yes' : 'no'}</li>
            <li>Methodology matches: {verification.checks?.methodologyMatches ? 'yes' : 'no'}</li>
          </ul>
        </div>
      )}
    </div>
  );
}

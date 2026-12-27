import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';

const styles = {
  wrap: { marginTop: 8, fontSize: 12, color: '#555' },
  button: {
    padding: '6px 12px',
    borderRadius: 8,
    border: '1px solid #2d6a4f',
    background: '#fff',
    color: '#2d6a4f',
    cursor: 'pointer',
    fontWeight: 600,
  },
  error: { color: '#c0392b', marginTop: 4 },
};

/**
 * Requests a retirement certificate for a delivered order (#422).
 * The backend refuses the request until the offset is confirmed and retired.
 */
export default function CarbonCertificateButton({ orderId }) {
  const [state, setState] = useState('idle'); // idle | loading | ready | error
  const [reference, setReference] = useState('');
  const [message, setMessage] = useState('');

  async function requestCertificate() {
    setState('loading');
    setMessage('');
    try {
      const result = await api.issueCarbonCertificate(orderId);
      const data = result?.data ?? result;
      setReference(data?.reference || '');
      setState('ready');
    } catch (e) {
      setMessage(e?.message || 'The certificate is not available yet.');
      setState('error');
    }
  }

  if (state === 'ready' && reference) {
    return (
      <div style={styles.wrap}>
        Carbon certificate:{' '}
        <Link to={`/certificates/${reference}`}>{reference}</Link>
      </div>
    );
  }

  return (
    <div style={styles.wrap}>
      <button type="button" style={styles.button} onClick={requestCertificate} disabled={state === 'loading'}>
        {state === 'loading' ? 'Preparing certificate…' : 'Get carbon certificate'}
      </button>
      {state === 'error' && <div style={styles.error} role="alert">{message}</div>}
    </div>
  );
}

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CarbonCertificateButton from '../CarbonCertificateButton';
import Certificate from '../../pages/Certificate';

const api = vi.hoisted(() => ({
  issueCarbonCertificate: vi.fn(),
  getCertificate: vi.fn(),
  verifyCertificate: vi.fn(),
}));
vi.mock('../../api/client', () => ({ api }));

const certificate = {
  reference: 'GGC-0123456789ABCDEF',
  project: 'Mangoes',
  quantityKgCo2: 12,
  methodology: 'carbon-estimate-v1',
  retirementTxHash: 'RETIRE_TX',
  offsetTxHash: 'PAYMENT_TX',
  retiredAt: '2023-11-14T22:13:20.000Z',
  issuedAt: '2026-12-23T00:00:00.000Z',
  contentHash: 'abc123',
};

beforeEach(() => {
  vi.clearAllMocks();
  api.getCertificate.mockResolvedValue({ success: true, data: certificate });
  api.issueCarbonCertificate.mockResolvedValue({
    success: true,
    data: { reference: certificate.reference },
  });
  api.verifyCertificate.mockResolvedValue({
    success: true,
    data: { valid: true, checks: { hashMatches: true, retiredOnChain: true, amountMatches: true, methodologyMatches: true } },
  });
});

describe('CarbonCertificateButton (#422)', () => {
  it('requests a certificate and links to the public page', async () => {
    render(
      <MemoryRouter>
        <CarbonCertificateButton orderId={42} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /get carbon certificate/i }));

    const link = await screen.findByRole('link', { name: certificate.reference });
    expect(link).toHaveAttribute('href', `/certificates/${certificate.reference}`);
    expect(api.issueCarbonCertificate).toHaveBeenCalledWith(42);
  });

  it('shows the reason when a certificate is not available yet', async () => {
    api.issueCarbonCertificate.mockRejectedValueOnce(new Error('A certificate is only available after the order is delivered'));

    render(
      <MemoryRouter>
        <CarbonCertificateButton orderId={42} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: /get carbon certificate/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/only available after the order is delivered/i);
  });
});

describe('Certificate page (#422)', () => {
  function renderPage() {
    return render(
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/certificates/${certificate.reference}`]}>
          <Routes>
            <Route path="/certificates/:reference" element={<Certificate />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    );
  }

  it('shows the public certificate fields', async () => {
    renderPage();

    expect(await screen.findByText(certificate.reference)).toBeInTheDocument();
    expect(screen.getByText('Mangoes')).toBeInTheDocument();
    expect(screen.getByText('12 kg CO2e')).toBeInTheDocument();
    expect(screen.getByText('carbon-estimate-v1')).toBeInTheDocument();
    expect(screen.getByText('RETIRE_TX')).toBeInTheDocument();
  });

  it('verifies the certificate against the contract', async () => {
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /verify against the contract/i }));

    await waitFor(() => expect(screen.getByText(/The record matches the contract/)).toBeInTheDocument());
    expect(api.verifyCertificate).toHaveBeenCalledWith(certificate.reference);
  });

  it('shows a not-found message for an unknown reference', async () => {
    api.getCertificate.mockRejectedValueOnce(new Error('not found'));
    renderPage();
    expect(await screen.findByText(/Certificate not found/)).toBeInTheDocument();
  });
});

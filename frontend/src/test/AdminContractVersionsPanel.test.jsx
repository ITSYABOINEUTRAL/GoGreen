import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AdminContractVersionsPanel from '../components/admin/AdminContractVersionsPanel';
import { api } from '../api/client';

vi.mock('../api/client', () => ({
  api: { adminGetContractVersions: vi.fn() },
}));

const report = {
  network: 'testnet',
  stale_after_ms: 604800000,
  manifest: { path: 'contracts/deploy-manifest.json', available: true, reason: null, updated_at: '2026-03-01T10:00:00Z' },
  contracts: [
    {
      contract_name: 'gogreen-escrow',
      contract_id: 'CEXAMPLE',
      network: 'testnet',
      release_version: '1.2.0',
      artifact_hash: { expected: 'sha256:abc', registered: 'sha256:abc', status: 'match' },
      last_checked_at: '2026-03-02T10:00:00Z',
      stale: false,
      warnings: [],
    },
    {
      contract_name: 'gogreen-rewards',
      contract_id: 'CMISMATCH',
      network: 'testnet',
      release_version: '1.2.0',
      artifact_hash: { expected: 'sha256:abc', registered: 'sha256:def', status: 'mismatch' },
      last_checked_at: null,
      stale: true,
      warnings: [
        {
          type: 'manifest_mismatch',
          severity: 'warning',
          message: 'Registry wasm hash differs from the manifest artifact hash.',
          support_reference: 'GG-CONTRACT-VERIFY-gogreen-rewards',
        },
      ],
    },
  ],
  unmanaged_contracts: [],
  warnings: [],
};

describe('AdminContractVersionsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.adminGetContractVersions.mockResolvedValue({ data: report });
  });

  it('lists contract id, network, version and hash status with check time', async () => {
    render(<AdminContractVersionsPanel />);

    expect(await screen.findByText('gogreen-escrow')).toBeInTheDocument();
    expect(screen.getByText('CEXAMPLE')).toBeInTheDocument();
    expect(screen.getAllByText('testnet').length).toBeGreaterThan(0);
    expect(screen.getAllByText('1.2.0')).toHaveLength(2);
    expect(screen.getByText('Match')).toBeInTheDocument();
    expect(screen.getByText('Mismatch')).toBeInTheDocument();
    expect(screen.getByText('Never checked')).toBeInTheDocument();
  });

  it('surfaces a manifest mismatch with its support reference', async () => {
    render(<AdminContractVersionsPanel />);
    expect(
      await screen.findByText(/Registry wasm hash differs from the manifest artifact hash/),
    ).toBeInTheDocument();
    expect(screen.getByText(/GG-CONTRACT-VERIFY-gogreen-rewards/)).toBeInTheDocument();
  });

  it('warns when the deployment manifest is missing', async () => {
    api.adminGetContractVersions.mockResolvedValueOnce({
      data: {
        ...report,
        contracts: [],
        manifest: { path: 'contracts/deploy-manifest.json', available: false, reason: 'manifest_missing', updated_at: null },
        warnings: [{ type: 'manifest_missing', severity: 'warning', message: 'missing', support_reference: 'GG-CONTRACT-VERIFY-manifest' }],
      },
    });
    render(<AdminContractVersionsPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/deployment manifest is not available/i);
    expect(screen.getByRole('alert')).toHaveTextContent('GG-CONTRACT-VERIFY-manifest');
  });

  it('requests the selected network on refresh', async () => {
    render(<AdminContractVersionsPanel />);
    await screen.findByText('gogreen-escrow');

    fireEvent.change(screen.getByLabelText('Contract versions network'), { target: { value: 'mainnet' } });
    await waitFor(() => expect(api.adminGetContractVersions).toHaveBeenCalledWith('mainnet'));
  });
});

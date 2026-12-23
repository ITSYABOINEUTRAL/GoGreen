import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CooperativeGovernancePanel from '../components/CooperativeGovernancePanel';
import { api } from '../api/client';

vi.mock('../api/client', () => ({
  api: {
    getCooperativeGovernance: vi.fn(),
    getCooperativeGovernanceHistory: vi.fn(),
    previewCooperativeGovernance: vi.fn(),
    updateCooperativeGovernance: vi.fn(),
  },
}));

const currentPolicy = {
  cooperative_id: 5,
  signers: ['1', '2'],
  threshold: 2,
  effective_ledger: 500,
};

const history = [
  {
    id: 1,
    cooperative_id: 5,
    old_signers: ['1'],
    old_threshold: 1,
    new_signers: ['1', '2'],
    new_threshold: 2,
    effective_ledger: 500,
    created_at: '2026-12-23T10:00:00Z',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  api.getCooperativeGovernance.mockResolvedValue({
    data: {
      configured: true,
      policy: currentPolicy,
      preview: { signer_count: 2, required_approvals: 2, effective_ledger: 500, valid: true, errors: [] },
    },
  });
  api.getCooperativeGovernanceHistory.mockResolvedValue({ data: history });
});

describe('CooperativeGovernancePanel', () => {
  it('shows the current policy and auditable history', async () => {
    render(<CooperativeGovernancePanel cooperativeId={5} />);

    expect(await screen.findByText(/2 of 2 signer\(s\) required/i)).toBeInTheDocument();
    expect(screen.getAllByText(/effective ledger/i).length).toBeGreaterThan(0);
    expect(screen.getByRole('heading', { name: 'Governance history' })).toBeInTheDocument();
  });

  it('previews signer count, required approvals and effective ledger', async () => {
    api.previewCooperativeGovernance.mockResolvedValueOnce({
      data: { signer_count: 3, required_approvals: 2, effective_ledger: 501, valid: true, errors: [] },
    });
    render(<CooperativeGovernancePanel cooperativeId={5} />);
    await screen.findByText(/2 of 2 signer\(s\) required/i);

    fireEvent.change(screen.getByLabelText(/Signers/i), { target: { value: '1, 2, 3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview policy' }));

    const preview = await screen.findByRole('region', { name: 'Policy preview' });
    expect(within(preview).getByText('3')).toBeInTheDocument();
    expect(within(preview).getByText('501')).toBeInTheDocument();
    expect(api.previewCooperativeGovernance).toHaveBeenCalledWith(5, { signers: ['1', '2', '3'], threshold: 2 });
  });

  it('blocks saving and explains the problem when the threshold exceeds signer count', async () => {
    api.previewCooperativeGovernance.mockResolvedValueOnce({
      data: {
        signer_count: 1,
        required_approvals: 2,
        effective_ledger: 501,
        valid: false,
        errors: ['Required approvals cannot exceed the active signer count.'],
      },
    });
    render(<CooperativeGovernancePanel cooperativeId={5} />);
    await screen.findByText(/2 of 2 signer\(s\) required/i);

    fireEvent.change(screen.getByLabelText(/Signers/i), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText(/Required approvals/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview policy' }));

    expect(await screen.findByText(/cannot exceed the active signer count/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save policy' })).toBeDisabled();
    expect(api.updateCooperativeGovernance).not.toHaveBeenCalled();
  });

  it('saves a valid policy and refreshes history', async () => {
    api.previewCooperativeGovernance.mockResolvedValueOnce({
      data: { signer_count: 2, required_approvals: 1, effective_ledger: 501, valid: true, errors: [] },
    });
    api.updateCooperativeGovernance.mockResolvedValueOnce({
      data: {
        policy: { cooperative_id: 5, signers: ['1', '2'], threshold: 1, effective_ledger: 501 },
        preview: { signer_count: 2, required_approvals: 1, effective_ledger: 501, valid: true, errors: [] },
      },
    });
    render(<CooperativeGovernancePanel cooperativeId={5} />);
    await screen.findByText(/2 of 2 signer\(s\) required/i);

    fireEvent.change(screen.getByLabelText(/Required approvals/i), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview policy' }));
    await screen.findByRole('region', { name: 'Policy preview' });
    fireEvent.click(screen.getByRole('button', { name: 'Save policy' }));

    await waitFor(() =>
      expect(api.updateCooperativeGovernance).toHaveBeenCalledWith(5, { signers: ['1', '2'], threshold: 1 }),
    );
    expect(await screen.findByText(/Cooperative treasury policy updated/i)).toBeInTheDocument();
    expect(api.getCooperativeGovernanceHistory).toHaveBeenCalledTimes(2);
  });
});

import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CooperativeWithdrawalsPanel from '../components/CooperativeWithdrawalsPanel';
import { api } from '../api/client';

vi.mock('../api/client', () => ({
  api: {
    getCooperativeWithdrawals: vi.fn(),
    createCooperativeWithdrawal: vi.fn(),
    updateCooperativeWithdrawal: vi.fn(),
    approveCooperativeWithdrawal: vi.fn(),
    executeCooperativeWithdrawal: vi.fn(),
  },
}));

const FUTURE = '2099-01-01T00:00:00.000Z';

const pendingProposal = {
  id: 10,
  cooperative_id: 5,
  destination: 'GDESTINATION123',
  asset: 'XLM',
  amount: 100,
  proposal_hash: 'abcdef1234567890',
  expires_at: FUTURE,
  status: 'pending',
  expired: false,
  approvals_count: 1,
  required_approvals: 2,
  can_execute: false,
  tx_hash: null,
};

const readyProposal = {
  ...pendingProposal,
  id: 11,
  destination: 'GREADYDEST',
  amount: 250,
  approvals_count: 2,
  can_execute: true,
};

const executedProposal = {
  ...readyProposal,
  id: 12,
  status: 'executed',
  can_execute: false,
  tx_hash: 'FINAL_TX_HASH_123',
  executed_at: FUTURE,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.getCooperativeWithdrawals.mockResolvedValue({
    data: [pendingProposal, readyProposal, executedProposal],
  });
});

describe('CooperativeWithdrawalsPanel', () => {
  it('shows destination, asset, amount, expiration, approvals and final transaction hash', async () => {
    render(<CooperativeWithdrawalsPanel cooperativeId={5} />);

    const pending = await screen.findByTestId('withdrawal-proposal-10');
    expect(within(pending).getAllByText(/GDESTINATION123/).length).toBeGreaterThan(0);
    expect(within(pending).getByText(/Asset: XLM/)).toBeInTheDocument();
    expect(within(pending).getByText(/Amount: 100/)).toBeInTheDocument();
    expect(within(pending).getByText(/Expires:/)).toBeInTheDocument();
    expect(within(pending).getByText(/Approvals: 1\/2/)).toBeInTheDocument();

    const executed = screen.getByTestId('withdrawal-proposal-12');
    expect(within(executed).getByText(/Transaction hash: FINAL_TX_HASH_123/)).toBeInTheDocument();
  });

  it('enables execution only when the required approvals are met', async () => {
    api.executeCooperativeWithdrawal.mockResolvedValueOnce({
      data: { ...readyProposal, status: 'executed', tx_hash: 'NEW_TX_HASH' },
    });
    render(<CooperativeWithdrawalsPanel cooperativeId={5} />);

    const pending = await screen.findByTestId('withdrawal-proposal-10');
    expect(within(pending).getByRole('button', { name: 'Execute withdrawal' })).toBeDisabled();

    const ready = screen.getByTestId('withdrawal-proposal-11');
    const executeBtn = within(ready).getByRole('button', { name: 'Execute withdrawal' });
    expect(executeBtn).toBeEnabled();
    fireEvent.click(executeBtn);

    await waitFor(() => expect(api.executeCooperativeWithdrawal).toHaveBeenCalledWith(5, 11));
    expect(await screen.findByText(/Transaction hash: NEW_TX_HASH/)).toBeInTheDocument();
  });

  it('creates a withdrawal proposal with destination, asset, amount and expiration', async () => {
    api.createCooperativeWithdrawal.mockResolvedValueOnce({ data: { ...pendingProposal, id: 13 } });
    render(<CooperativeWithdrawalsPanel cooperativeId={5} />);
    await screen.findByTestId('withdrawal-proposal-10');

    fireEvent.change(screen.getByLabelText('Destination'), { target: { value: 'GNEW' } });
    fireEvent.change(screen.getByLabelText('Asset'), { target: { value: 'XLM' } });
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '300' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create withdrawal proposal' }));

    await waitFor(() =>
      expect(api.createCooperativeWithdrawal).toHaveBeenCalledWith(5, {
        destination: 'GNEW',
        asset: 'XLM',
        amount: 300,
      }),
    );
    expect(await screen.findByText(/Withdrawal proposal created/i)).toBeInTheDocument();
  });

  it('approves a pending proposal', async () => {
    api.approveCooperativeWithdrawal.mockResolvedValueOnce({
      data: { approvals_count: 2, required_approvals: 2, threshold_met: true },
    });
    render(<CooperativeWithdrawalsPanel cooperativeId={5} />);

    const pending = await screen.findByTestId('withdrawal-proposal-10');
    fireEvent.click(within(pending).getByRole('button', { name: 'Approve' }));

    await waitFor(() => expect(api.approveCooperativeWithdrawal).toHaveBeenCalledWith(5, 10));
    expect(await screen.findByText(/Proposal is ready to execute/i)).toBeInTheDocument();
  });

  it('changing details invalidates earlier approvals', async () => {
    api.updateCooperativeWithdrawal.mockResolvedValueOnce({
      data: {
        ...pendingProposal,
        destination: 'GNEWDEST',
        amount: 400,
        approvals_count: 0,
        invalidated_approvals: true,
      },
    });
    render(<CooperativeWithdrawalsPanel cooperativeId={5} />);

    const pending = await screen.findByTestId('withdrawal-proposal-10');
    fireEvent.click(within(pending).getByRole('button', { name: 'Change details' }));
    fireEvent.change(screen.getByLabelText('Edit amount'), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save details' }));

    await waitFor(() =>
      expect(api.updateCooperativeWithdrawal).toHaveBeenCalledWith(
        5,
        10,
        expect.objectContaining({ amount: 400, destination: 'GDESTINATION123', asset: 'XLM' }),
      ),
    );
    expect(
      await screen.findByText(/Earlier approvals were invalidated and members must approve again/i),
    ).toBeInTheDocument();
  });
});

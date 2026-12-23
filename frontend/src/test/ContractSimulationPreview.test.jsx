import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ContractSimulationPreview from '../components/ContractSimulationPreview';
import { api } from '../api/client';

vi.mock('../api/client', () => ({
  api: {
    simulateContractCall: vi.fn(),
    validateContractSimulation: vi.fn(),
  },
}));

const CONTRACT_ID = `C${'A'.repeat(55)}`;

const successPreview = {
  simulation_id: 12,
  fingerprint: 'fp',
  network: 'testnet',
  contract_id: CONTRACT_ID,
  method: 'deposit',
  operation: { method: 'deposit', label: 'Deposit funds into escrow', args: [{ type: 'u64', value: 42 }] },
  state_change: {
    supported: true,
    summary: { order_id: 42, status: 'Pending' },
    note: 'Predicted result of the call. It is not confirmed on-chain.',
  },
  required_signers: ['GWALLET123'],
  fee_stroops: '1500',
  success: true,
  signing_allowed: true,
  expires_at: '2099-01-01T00:00:00.000Z',
  confirmed_on_chain: false,
};

function renderPanel(extra = {}) {
  return render(
    <ContractSimulationPreview
      contractId={CONTRACT_ID}
      method="deposit"
      args={[{ type: 'u64', value: 42 }]}
      walletAccount="GWALLET123"
      network="testnet"
      {...extra}
    />,
  );
}

async function simulate() {
  fireEvent.click(screen.getByRole('button', { name: 'Simulate contract call' }));
  return screen.findByRole('region', { name: 'Simulation preview' });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ContractSimulationPreview', () => {
  it('shows network, contract, method, operation, required signer and never claims on-chain confirmation', async () => {
    api.simulateContractCall.mockResolvedValueOnce({ data: successPreview });
    renderPanel();

    const preview = await simulate();
    expect(within(preview).getByText('testnet')).toBeInTheDocument();
    expect(within(preview).getByText(CONTRACT_ID)).toBeInTheDocument();
    expect(within(preview).getByText('deposit')).toBeInTheDocument();
    expect(within(preview).getByText('Deposit funds into escrow')).toBeInTheDocument();
    expect(within(preview).getByText('GWALLET123')).toBeInTheDocument();
    expect(within(preview).getAllByText(/not confirmed on-chain/i).length).toBeGreaterThan(0);
    expect(within(preview).getByRole('button', { name: 'Sign with wallet' })).toBeEnabled();
  });

  it('blocks signing and explains the next step when the simulation fails', async () => {
    api.simulateContractCall.mockResolvedValueOnce({
      data: {
        ...successPreview,
        success: false,
        signing_allowed: false,
        state_change: { supported: false, summary: null },
        blocked: {
          reason: 'simulation_failed',
          message: 'Contract panic',
          next_step: 'Fix the contract or argument error, then run the simulation again before signing.',
        },
      },
    });
    renderPanel();

    const preview = await simulate();
    expect(within(preview).getByText('Contract panic')).toBeInTheDocument();
    expect(within(preview).getByText(/run the simulation again before signing/i)).toBeInTheDocument();
    expect(within(preview).getByRole('button', { name: 'Sign with wallet' })).toBeDisabled();
    expect(api.validateContractSimulation).not.toHaveBeenCalled();
  });

  it('marks the simulation stale and blocks signing when call details change', async () => {
    api.simulateContractCall.mockResolvedValueOnce({ data: successPreview });
    renderPanel();

    await simulate();
    fireEvent.change(screen.getByLabelText('Method'), { target: { value: 'release' } });

    expect(screen.getByText(/call details changed after this simulation/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign with wallet' })).toBeDisabled();
  });

  it('validates the simulation before requesting a signature', async () => {
    api.simulateContractCall.mockResolvedValueOnce({ data: successPreview });
    api.validateContractSimulation.mockResolvedValueOnce({
      data: { valid: true, signing_allowed: true, confirmed_on_chain: false },
    });
    const onSignRequested = vi.fn();
    renderPanel({ onSignRequested });

    await simulate();
    fireEvent.click(screen.getByRole('button', { name: 'Sign with wallet' }));

    await waitFor(() => expect(onSignRequested).toHaveBeenCalledWith(successPreview));
    expect(api.validateContractSimulation).toHaveBeenCalledWith({
      simulationId: 12,
      contractId: CONTRACT_ID,
      method: 'deposit',
      args: [{ type: 'u64', value: 42 }],
      walletAccount: 'GWALLET123',
    });
  });

  it('blocks signing and explains the next step when validation rejects the simulation', async () => {
    api.simulateContractCall.mockResolvedValueOnce({ data: successPreview });
    api.validateContractSimulation.mockResolvedValueOnce({
      data: {
        valid: false,
        signing_allowed: false,
        reason: 'simulation_stale',
        message: 'The call details or wallet account changed after the simulation.',
        next_step: 'Run the simulation again for the current call and account.',
        confirmed_on_chain: false,
      },
    });
    const onSignRequested = vi.fn();
    renderPanel({ onSignRequested });

    await simulate();
    fireEvent.click(screen.getByRole('button', { name: 'Sign with wallet' }));

    expect(await screen.findByText('The call details or wallet account changed after the simulation.')).toBeInTheDocument();
    expect(screen.getByText('Run the simulation again for the current call and account.')).toBeInTheDocument();
    expect(onSignRequested).not.toHaveBeenCalled();
  });
});

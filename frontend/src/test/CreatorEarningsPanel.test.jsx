import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CreatorEarningsPanel from '../components/dashboard/CreatorEarningsPanel';

describe('CreatorEarningsPanel', () => {
  it('shows a dash and disables claiming while earnings are loading', () => {
    render(<CreatorEarningsPanel earnings={null} claiming={false} claimMsg={null} onClaim={vi.fn()} />);
    expect(screen.getByText('- XLM')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /claim earnings/i })).toBeDisabled();
  });

  it('enables claiming for a positive balance and calls the handler', () => {
    const onClaim = vi.fn();
    render(<CreatorEarningsPanel earnings={{ balance: 12.5 }} claiming={false} claimMsg={null} onClaim={onClaim} />);
    const button = screen.getByRole('button', { name: /claim earnings/i });
    expect(screen.getByText('12.50 XLM')).toBeInTheDocument();
    fireEvent.click(button);
    expect(onClaim).toHaveBeenCalledOnce();
  });

  it('disables claiming while the request is in flight', () => {
    render(<CreatorEarningsPanel earnings={{ balance: 12.5 }} claiming claimMsg={null} onClaim={vi.fn()} />);
    expect(screen.getByRole('button', { name: /claiming/i })).toBeDisabled();
  });

  it('shows the zero balance and success message after a successful claim', () => {
    const { rerender } = render(
      <CreatorEarningsPanel earnings={{ balance: 12.5 }} claiming claimMsg={null} onClaim={vi.fn()} />,
    );
    rerender(
      <CreatorEarningsPanel
        earnings={{ balance: 0 }}
        claiming={false}
        claimMsg={{ type: 'ok', text: 'Earnings claimed successfully' }}
        onClaim={vi.fn()}
      />,
    );

    expect(screen.getByText('0.00 XLM')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Earnings claimed successfully');
    expect(screen.getByRole('button', { name: /claim earnings/i })).toBeDisabled();
  });

  it('shows a claim error without changing the balance', () => {
    render(<CreatorEarningsPanel earnings={{ balance: 8 }} claiming={false} claimMsg={{ type: 'err', text: 'Claim failed' }} onClaim={vi.fn()} />);
    expect(screen.getByText('8.00 XLM')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Claim failed');
  });
});

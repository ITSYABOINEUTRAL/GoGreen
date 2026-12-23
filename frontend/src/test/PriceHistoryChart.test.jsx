import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({
  api: {
    getPriceHistory: vi.fn().mockResolvedValue({ data: [] }),
  },
}));

import PriceHistoryChart from '../components/PriceHistoryChart';
import { api } from '../api/client';

const twoPoints = [
  { recorded_at: '2024-01-01', price: '1.5' },
  { recorded_at: '2024-01-02', price: '2.0' },
];

describe('PriceHistoryChart (#432)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the insufficient-history state for null data (no productId)', () => {
    render(<PriceHistoryChart data={null} />);
    expect(screen.getByText('Not enough price history yet.')).toBeInTheDocument();
  });

  it('shows "No price history available" for empty array', () => {
    render(<PriceHistoryChart data={[]} />);
    expect(screen.getByText('Not enough price history yet.')).toBeInTheDocument();
  });

  it('shows "No price history available" for single data point', () => {
    render(<PriceHistoryChart data={[{ recorded_at: '2024-01-01', price: '1.5' }]} />);
    expect(screen.getByText('Not enough price history yet.')).toBeInTheDocument();
  });

  it('renders chart for multiple data points', () => {
    render(<PriceHistoryChart data={twoPoints} />);
    expect(screen.queryByText('Not enough price history yet.')).not.toBeInTheDocument();
    expect(screen.getByText(/Price History/i)).toBeInTheDocument();
  });

  it('renders range toggle buttons', () => {
    render(<PriceHistoryChart data={twoPoints} />);
    expect(screen.getByRole('button', { name: '7D' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '30D' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All' })).toBeInTheDocument();
  });

  it('shows a text summary with metric, period and trend', () => {
    render(<PriceHistoryChart data={twoPoints} />);
    const summary = screen.getByTestId('price-history-summary');
    expect(summary).toHaveTextContent(/Price summary/);
    expect(summary).toHaveTextContent(/last 30 days/);
    expect(summary).toHaveTextContent(/rose/);
    expect(summary).toHaveTextContent(/1.5 XLM/);
    expect(summary).toHaveTextContent(/2 XLM/);
  });

  it('shows a legend marker and text label for the price series', () => {
    render(<PriceHistoryChart data={twoPoints} />);
    const legend = screen.getByRole('list', { name: /price history series/i });
    expect(legend).toHaveTextContent('●');
    expect(legend).toHaveTextContent('Price (XLM)');
  });

  it('exposes the underlying values in an accessible table', () => {
    render(<PriceHistoryChart data={twoPoints} />);
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent(/Date/);
    expect(table).toHaveTextContent(/Price \(XLM\)/);
    expect(table).toHaveTextContent('1.50');
    expect(table).toHaveTextContent('2.00');
  });

  it('updates the summary and table when the range changes', async () => {
    api.getPriceHistory
      .mockResolvedValueOnce({ data: twoPoints })
      .mockResolvedValueOnce({
        data: [
          { recorded_at: '2024-02-01', price: '5.0' },
          { recorded_at: '2024-02-02', price: '2.0' },
        ],
      });
    render(<PriceHistoryChart productId={42} />);
    await waitFor(() =>
      expect(screen.getByTestId('price-history-summary')).toHaveTextContent(/rose/)
    );

    fireEvent.click(screen.getByRole('button', { name: '7D' }));
    await waitFor(() =>
      expect(screen.getByTestId('price-history-summary')).toHaveTextContent(/fell/)
    );
    expect(screen.getByRole('table')).toHaveTextContent('2.00');
  });

  it('fetches with 7d range when productId provided and 7D clicked', async () => {
    api.getPriceHistory.mockResolvedValue({ data: twoPoints });
    render(<PriceHistoryChart productId={42} />);
    fireEvent.click(screen.getByRole('button', { name: '7D' }));
    await waitFor(() => expect(api.getPriceHistory).toHaveBeenCalledWith(42, '7d'));
  });

  it('fetches with all range when All clicked', async () => {
    api.getPriceHistory.mockResolvedValue({ data: twoPoints });
    render(<PriceHistoryChart productId={42} />);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await waitFor(() => expect(api.getPriceHistory).toHaveBeenCalledWith(42, 'all'));
  });

  it('shows empty state when range returns no data', async () => {
    api.getPriceHistory.mockResolvedValue({ data: [] });
    render(<PriceHistoryChart productId={42} />);
    await waitFor(() => expect(screen.getByText('Not enough price history yet.')).toBeInTheDocument());
  });
});

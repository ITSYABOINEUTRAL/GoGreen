import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../api/client', () => ({
  api: {
    getListingReport: vi.fn(),
    getAnalytics: vi.fn(),
    getCarbonSummary: vi.fn(),
  },
}));

import Insights from '../pages/Insights';
import { api } from '../api/client';

const initialReport = {
  from: '2026-11-24',
  to: '2026-12-23',
  listings: [
    { product_id: 1, name: 'Tomatoes', impressions: 100, views: 40, cart_additions: 10, completed_orders: 8 },
    { product_id: 2, name: 'Carrots', impressions: 50, views: 20, cart_additions: 4, completed_orders: 2 },
  ],
  totals: { impressions: 150, views: 60, cart_additions: 14, completed_orders: 10 },
};

const updatedReport = {
  from: '2026-12-01',
  to: '2026-12-23',
  listings: [
    { product_id: 1, name: 'Tomatoes', impressions: 20, views: 10, cart_additions: 2, completed_orders: 2 },
  ],
  totals: { impressions: 20, views: 10, cart_additions: 2, completed_orders: 2 },
};

const analyticsData = {
  total_revenue: '1400.00',
  order_count: '28',
  top_products: [],
  monthly: [
    { month: '2026-07', revenue: '100.00', orders: '2' },
    { month: '2026-08', revenue: '200.00', orders: '4' },
    { month: '2026-09', revenue: '150.00', orders: '3' },
    { month: '2026-10', revenue: '300.00', orders: '6' },
    { month: '2026-11', revenue: '250.00', orders: '5' },
    { month: '2026-12', revenue: '400.00', orders: '8' },
  ],
};

const carbonData = {
  listings: [
    {
      product_id: 1,
      name: 'Tomatoes',
      category: 'vegetables',
      unit: 'kg',
      quantity: 10,
      source: 'farmer',
      carbon_kg_per_unit: 0.3,
      supermarket_carbon_kg_per_unit: 0.75,
      stock_carbon_kg: 3,
      stock_supermarket_carbon_kg: 7.5,
      savings_percent: 60,
    },
    {
      product_id: 2,
      name: 'Milk',
      category: 'dairy',
      unit: 'L',
      quantity: 5,
      source: 'category',
      carbon_kg_per_unit: 1.2,
      supermarket_carbon_kg_per_unit: 3,
      stock_carbon_kg: 6,
      stock_supermarket_carbon_kg: 15,
      savings_percent: 60,
    },
  ],
  totals: {
    listings: 2,
    carbon_kg_per_unit: 1.5,
    supermarket_carbon_kg_per_unit: 3.75,
    stock_carbon_kg: 9,
    stock_supermarket_carbon_kg: 22.5,
  },
};

function renderPage() {
  return render(
    <HelmetProvider>
      <Insights />
    </HelmetProvider>
  );
}

describe('Farm insights accessible charts (#449)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getListingReport.mockImplementation((params) =>
      Promise.resolve({ data: params.from === '2026-12-01' ? updatedReport : initialReport })
    );
    api.getAnalytics.mockResolvedValue({ data: analyticsData });
    api.getCarbonSummary.mockResolvedValue({ data: carbonData });
  });

  it('shows listing performance text summary, series markers, and data table', async () => {
    renderPage();
    const summary = await screen.findByTestId('listing-performance-chart-summary');
    expect(summary).toHaveTextContent(/Listing performance/);
    expect(summary).toHaveTextContent(/2026-11-24 to 2026-12-23/);
    expect(summary).toHaveTextContent(/150 impressions/);
    expect(summary).toHaveTextContent(/10 completed orders/);
    expect(summary).toHaveTextContent(/71% of cart additions/);
    expect(summary).toHaveTextContent(/top listing by completed orders is Tomatoes/);

    const legend = screen.getByRole('list', { name: /listing performance series/i });
    expect(legend).toHaveTextContent('●');
    expect(legend).toHaveTextContent('Impressions');
    expect(legend).toHaveTextContent('▲');
    expect(legend).toHaveTextContent('Views');
    expect(legend).toHaveTextContent('■');
    expect(legend).toHaveTextContent('Cart additions');
    expect(legend).toHaveTextContent('◆');
    expect(legend).toHaveTextContent('Completed orders');

    const table = screen.getByRole('table', { name: /Listing performance values/ });
    expect(within(table).getByRole('columnheader', { name: 'Impressions' })).toBeInTheDocument();
    expect(within(table).getByRole('rowheader', { name: 'Tomatoes' })).toBeInTheDocument();
    expect(table).toHaveTextContent('150');
  });

  it('updates listing performance summary and table when the date range changes', async () => {
    renderPage();
    await screen.findByTestId('listing-performance-chart-summary');

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });

    await waitFor(() =>
      expect(api.getListingReport).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-12-01' }))
    );
    await waitFor(() =>
      expect(screen.getByTestId('listing-performance-chart-summary')).toHaveTextContent(/2026-12-01 to 2026-12-23/)
    );
    expect(screen.getByTestId('listing-performance-chart-summary')).toHaveTextContent(/20 impressions/);
    const table = screen.getByRole('table', { name: /Listing performance values from 2026-12-01/ });
    expect(table).toHaveTextContent('20');
  });

  it('shows sales summary, markers, table, and updates with the period filter', async () => {
    renderPage();
    const summary = await screen.findByTestId('sales-trend-chart-summary');
    expect(summary).toHaveTextContent(/last 6 months/);
    expect(summary).toHaveTextContent(/1400.00 XLM/);
    expect(summary).toHaveTextContent(/28 paid orders/);
    expect(summary).toHaveTextContent(/highest month was 2026-12/);

    const legend = screen.getByRole('list', { name: /sales trend series/i });
    expect(legend).toHaveTextContent('●');
    expect(legend).toHaveTextContent('Revenue (XLM)');
    expect(legend).toHaveTextContent('▲');
    expect(legend).toHaveTextContent('Paid orders');

    const table = screen.getByRole('table', { name: /Monthly sales values/ });
    expect(within(table).getAllByRole('row')).toHaveLength(7);

    fireEvent.click(screen.getByRole('button', { name: '3M' }));
    expect(screen.getByTestId('sales-trend-chart-summary')).toHaveTextContent(/last 3 months/);
    expect(screen.getByTestId('sales-trend-chart-summary')).toHaveTextContent(/950.00 XLM/);
    expect(screen.getByTestId('sales-trend-chart-summary')).toHaveTextContent(/19 paid orders/);
    expect(within(screen.getByRole('table', { name: /last 3 months/ })).getAllByRole('row')).toHaveLength(4);
  });

  it('shows carbon summary, series labels, table, and updates with the view filter', async () => {
    renderPage();
    const summary = await screen.findByTestId('carbon-footprint-chart-summary');
    expect(summary).toHaveTextContent(/one unit of each listing/);
    expect(summary).toHaveTextContent(/1.50 kg CO2/);
    expect(summary).toHaveTextContent(/3.75 kg CO2/);
    expect(summary).toHaveTextContent(/60% lower/);
    expect(summary).toHaveTextContent(/highest footprint listing is Milk/);

    const legend = screen.getByRole('list', { name: /carbon footprint series/i });
    expect(legend).toHaveTextContent('●');
    expect(legend).toHaveTextContent('GoGreen estimate (kg CO2)');
    expect(legend).toHaveTextContent('▲');
    expect(legend).toHaveTextContent('Supermarket equivalent (kg CO2)');

    const table = screen.getByRole('table', { name: /Carbon footprint values for one unit/ });
    expect(within(table).getByRole('columnheader', { name: /GoGreen estimate/ })).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: /Savings/ })).toBeInTheDocument();
    expect(table).toHaveTextContent('0.3');

    fireEvent.click(screen.getByRole('button', { name: 'Current stock' }));
    expect(screen.getByTestId('carbon-footprint-chart-summary')).toHaveTextContent(/current stock quantities/);
    expect(screen.getByTestId('carbon-footprint-chart-summary')).toHaveTextContent(/9 kg CO2/);
    expect(screen.getByTestId('carbon-footprint-chart-summary')).toHaveTextContent(/22.50 kg CO2/);
    const stockTable = screen.getByRole('table', { name: /Carbon footprint values for current stock/ });
    expect(stockTable).toHaveTextContent('7.5');
  });
});

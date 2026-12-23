import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProductCarbonEstimate, { OrderCarbonEstimate } from '../CarbonEstimate';

const api = vi.hoisted(() => ({ getProductCarbon: vi.fn() }));
vi.mock('../../api/client', () => ({ api }));

const productEstimate = {
  productId: 10,
  carbonKgPerUnit: 1.5,
  supermarketCarbonKg: 3.75,
  savingsPercent: 60,
  isEstimate: true,
  methodology: { version: 'carbon-estimate-v1', url: '/carbon-methodology' },
  inputs: {
    quantity: 1,
    category: 'vegetables',
    farmerProvidedKgPerUnit: 1.5,
    categoryDefaultKgPerUnit: 0.4,
    baseKgPerUnit: 1.5,
    baseSource: 'farmer_provided',
    distanceKm: null,
    transportKgPerUnit: 0,
    supermarketMultiplier: 2.5,
  },
  missingInputs: [
    { field: 'distance_km', message: 'The farm-to-buyer distance is unknown, so transport emissions are left out of this estimate.' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  api.getProductCarbon.mockResolvedValue({ success: true, data: productEstimate });
});

describe('ProductCarbonEstimate (#421)', () => {
  it('labels the value as an estimate and shows the inputs', async () => {
    render(
      <MemoryRouter>
        <ProductCarbonEstimate productId={10} unit="kg" />
      </MemoryRouter>
    );

    expect(await screen.findByText('1.5 kg CO2e per kg')).toBeInTheDocument();
    expect(screen.getByText('Estimated')).toBeInTheDocument();
    expect(screen.getByText(/category default|recorded by the farmer/i)).toBeInTheDocument();
    expect(screen.getByText(/The farm-to-buyer distance is unknown/)).toBeInTheDocument();
    expect(screen.getByText('carbon-estimate-v1', { exact: false })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /read the method/i });
    expect(link).toHaveAttribute('href', '/carbon-methodology');
  });

  it('renders nothing when the estimate is unavailable', () => {
    api.getProductCarbon.mockRejectedValue(new Error('offline'));
    const { container } = render(
      <MemoryRouter>
        <ProductCarbonEstimate productId={10} unit="kg" />
      </MemoryRouter>
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('OrderCarbonEstimate (#421)', () => {
  it('shows the snapshot and the method version stored with the order', () => {
    render(
      <MemoryRouter>
        <OrderCarbonEstimate
          order={{
            id: 43,
            carbon_estimate_kg: 4.5,
            carbon_methodology_version: 'carbon-estimate-v1',
            carbon_estimate_inputs: JSON.stringify({
              inputs: { quantity: 3, category: 'vegetables', baseSource: 'category_default', distanceKm: null },
              missingInputs: [{ field: 'carbon_kg_per_unit', message: 'The farmer did not record a footprint, so the vegetables category default (0.4 kg CO2e per unit) is used.' }],
              savingsPercent: 60,
            }),
          }}
        />
      </MemoryRouter>
    );

    expect(screen.getByText('4.5 kg CO2e for this order')).toBeInTheDocument();
    expect(screen.getByText('Estimated')).toBeInTheDocument();
    expect(screen.getByText(/The farmer did not record a footprint/)).toBeInTheDocument();
  });

  it('renders nothing for an order without a stored estimate', () => {
    const { container } = render(
      <MemoryRouter>
        <OrderCarbonEstimate order={{ id: 44 }} />
      </MemoryRouter>
    );
    expect(container).toBeEmptyDOMElement();
  });
});

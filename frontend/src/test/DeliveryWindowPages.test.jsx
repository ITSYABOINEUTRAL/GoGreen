import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import Marketplace from '../pages/Marketplace';
import Orders from '../pages/Orders';
import { api } from '../api/client';

const { slot, user } = vi.hoisted(() => ({
  user: { id: 7, role: 'buyer' },
  slot: { delivery_window_starts_at: '2030-03-04T08:00:00Z', delivery_window_ends_at: '2030-03-04T10:00:00Z', delivery_window_timezone: 'Africa/Nairobi', delivery_slot_status: 'confirmed' },
}));
vi.mock('../api/client', () => ({
  api: {
    getProducts: vi.fn().mockResolvedValue({ data: [], total: 0, totalPages: 1 }),
    searchProducts: vi.fn().mockResolvedValue({ data: [] }),
    getSavedSearches: vi.fn().mockResolvedValue({ data: [] }),
    getAuctions: vi.fn().mockResolvedValue({ data: [] }),
    getRecommendations: vi.fn().mockResolvedValue({ data: [] }),
    getBundles: vi.fn().mockResolvedValue({ data: [{ id: 8, farmer_id: 2, farmer_name: 'Bob', name: 'Box', price: 5, items: [] }] }),
    getFulfillmentSettings: vi.fn().mockResolvedValue({ data: { pickup_enabled: true } }),
    getDeliveryWindows: vi.fn().mockResolvedValue({
      selection_required: true,
      data: [{ id: 5, starts_at: '2030-03-04T08:00:00Z', ends_at: '2030-03-04T10:00:00Z', timezone: 'Africa/Nairobi', remaining: 1 }],
    }),
    purchaseBundle: vi.fn().mockResolvedValue({ txHash: 'ABC' }),
    getOrders: vi.fn().mockResolvedValue({ data: [{ id: 1, product_name: 'Tomatoes', quantity: 2, unit: 'kg', farmer_name: 'Bob', status: 'paid', total_price: '10', created_at: '2024-01-01T00:00:00Z', fulfillment_method: 'delivery', ...slot }] }),
    getOrdersStreamUrl: vi.fn().mockResolvedValue('/api/orders/stream?token=test'),
    getFulfillmentEvents: vi.fn().mockResolvedValue({ data: [] }),
    getBundleOrders: vi.fn().mockResolvedValue({ data: [{ id: 2, bundle_name: 'Box', status: 'paid', total_price: 5, created_at: '2024-01-01T00:00:00Z', ...slot }] }),
  },
}));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user }) }));
vi.mock('../context/FavoritesContext', () => ({ useFavorites: () => ({ isFavorited: () => false, toggleFavorite: vi.fn() }) }));
vi.mock('../context/CompareContext', () => ({
  useCompare: () => ({ compareList: [], addToCompare: vi.fn(), removeFromCompare: vi.fn(), clearCompare: vi.fn(), isInCompare: () => false }),
}));
vi.mock('../utils/useXlmRate', () => ({ useXlmRate: () => ({ usd: () => null }) }));
vi.mock('../components/RecentlyCompared', () => ({ default: () => null }));

const show = (page) => render(<HelmetProvider><MemoryRouter>{page}</MemoryRouter></HelmetProvider>);

describe('delivery windows on the marketplace and orders pages (#336)', () => {
  it('needs a slot, or pickup, to buy a bundle', async () => {
    show(<Marketplace />);
    const picker = await screen.findByLabelText('Delivery window', {}, { timeout: 10000 });
    fireEvent.click(screen.getByRole('button', { name: 'Buy Bundle' }));
    expect(await screen.findByText('Choose a delivery window before ordering.')).toBeInTheDocument();
    expect(api.purchaseBundle).not.toHaveBeenCalled();

    fireEvent.change(picker, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buy Bundle' }));
    await waitFor(() => expect(api.purchaseBundle).toHaveBeenCalledWith(8, { delivery_window_id: 5 }));
    await waitFor(() => expect(picker).toHaveValue(''));

    fireEvent.change(picker, { target: { value: 'pickup' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buy Bundle' }));
    await waitFor(() => expect(api.purchaseBundle).toHaveBeenLastCalledWith(8, { fulfillment_method: 'pickup' }));
  }, 20000);

  it('shows the buyer the slot of an order and of a bundle order', async () => {
    show(<Orders />);
    await waitFor(() => expect(screen.getAllByText(/Africa\/Nairobi/)).toHaveLength(2));
  });
});

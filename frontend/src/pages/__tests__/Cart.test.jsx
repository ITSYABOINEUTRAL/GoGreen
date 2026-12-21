import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Cart from '../Cart';

const mocks = vi.hoisted(() => ({ getCart: vi.fn(), user: { id: 7, role: 'buyer' } }));

vi.mock('../../api/client', () => ({ api: { getCart: (...args) => mocks.getCart(...args) } }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: mocks.user, loading: false }) }));

describe('Cart', () => {
  beforeEach(() => {
    mocks.user = { id: 7, role: 'buyer' };
    mocks.getCart.mockReset();
  });

  it('shows the empty cart state', async () => {
    mocks.getCart.mockResolvedValue({ items: [] });
    render(<MemoryRouter><Cart /></MemoryRouter>);
    expect(await screen.findByText('Your cart is empty.')).toBeInTheDocument();
  });

  it('groups cart lines by farmer and previews the grouped total', async () => {
    mocks.getCart.mockResolvedValue({ items: [
      { product_id: 10, name: 'Carrots', farmer_id: 2, farmer_name: 'Farm A', cart_quantity: 2, current_unit_price: 3, stock: 4, available: true },
      { product_id: 11, name: 'Beans', farmer_id: 2, farmer_name: 'Farm A', cart_quantity: 1, current_unit_price: 5, stock: 4, available: true },
      { product_id: 12, name: 'Apples', farmer_id: 3, farmer_name: 'Farm B', cart_quantity: 1, current_unit_price: 4, stock: 4, available: true },
    ] });
    render(<MemoryRouter><Cart /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('Seller subtotal: 11.00 XLM')).toBeInTheDocument());
    expect(screen.getByText('Seller subtotal: 4.00 XLM')).toBeInTheDocument();
    expect(screen.getByText('Current estimated total: 15.00 XLM')).toBeInTheDocument();
  });
});

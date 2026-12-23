import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Cart from '../pages/Cart';
import DeliveryWindowManager from '../components/DeliveryWindowManager';
import DeliveryWindowSelect from '../components/DeliveryWindowSelect';
import OrderManagementPanel from '../components/dashboard/OrderManagementPanel';
import { formatDeliveryWindow, orderDeliverySlot, zonedTimeToIso } from '../utils/deliveryWindow';

const { api, user } = vi.hoisted(() => ({ api: {}, user: { id: 7, role: 'buyer' } }));
vi.mock('../api/client', () => ({ api }));
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ user, loading: false }) }));

const slot = { id: 5, starts_at: '2030-03-04T08:00:00.000Z', ends_at: '2030-03-04T10:00:00.000Z', cutoff_at: '2030-03-03T08:00:00.000Z', timezone: 'Africa/Nairobi', capacity: 3, remaining: 2 };

beforeEach(() => { for (const key of Object.keys(api)) delete api[key]; });

describe('delivery window times', () => {
  it('reads wall time in the chosen zone, across daylight saving', () => {
    expect(zonedTimeToIso('2030-03-04T11:00', 'Africa/Nairobi')).toBe('2030-03-04T08:00:00.000Z');
    expect(zonedTimeToIso('2030-01-10T09:00', 'America/New_York')).toBe('2030-01-10T14:00:00.000Z');
    expect(zonedTimeToIso('2030-07-10T09:00', 'America/New_York')).toBe('2030-07-10T13:00:00.000Z');
    expect(zonedTimeToIso('2030-03-10T03:30', 'America/New_York')).toBe('2030-03-10T07:30:00.000Z');
    expect(() => zonedTimeToIso('', 'UTC')).toThrow();
  });

  it('shows the farmer\'s time zone, and no slot once it was released', () => {
    expect(formatDeliveryWindow(slot)).toMatch(/11:00.*(13|01):00.*\(Africa\/Nairobi\)/);
    const order = { delivery_window_starts_at: slot.starts_at, delivery_window_ends_at: slot.ends_at, delivery_window_timezone: slot.timezone };
    expect(orderDeliverySlot({ ...order, delivery_slot_status: 'confirmed' })).toBe(formatDeliveryWindow(slot));
    expect(orderDeliverySlot({ ...order, delivery_slot_status: 'released' })).toBe('');
    expect(orderDeliverySlot({})).toBe('');
  });
});

describe('DeliveryWindowSelect', () => {
  it('is hidden unless a slot is required, and says when all are full', () => {
    const { container, rerender } = render(<DeliveryWindowSelect windows={[]} required={false} value="" onChange={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DeliveryWindowSelect windows={[]} required value="" onChange={() => {}} />);
    expect(screen.getByRole('status')).toHaveTextContent('All delivery windows are full');
  });

  it('lists slots with the capacity left', () => {
    const onChange = vi.fn();
    render(<DeliveryWindowSelect windows={[slot]} required allowPickup value="" onChange={onChange} />);
    expect(screen.getByRole('option', { name: /2 slots left/ })).toHaveValue('5');
    fireEvent.change(screen.getByLabelText('Delivery window'), { target: { value: 'pickup' } });
    expect(onChange).toHaveBeenCalledWith('pickup');
  });
});

describe('Cart checkout with delivery windows', () => {
  const line = (id, farmerId, farmer) => ({ product_id: id, name: `P${id}`, farmer_id: farmerId, farmer_name: farmer, cart_quantity: 1, current_unit_price: 2, stock: 9, available: true });

  beforeEach(() => {
    api.getCart = vi.fn().mockResolvedValue({ items: [line(1, 2, 'Farm A'), line(2, 2, 'Farm A'), line(3, 3, 'Farm B')] });
    api.getFulfillmentSettings = vi.fn().mockResolvedValue({ data: { delivery_enabled: true } });
    api.getDeliveryWindows = vi.fn(async (id) => (String(id) === '2' ? { data: [slot], selection_required: true } : { data: [], selection_required: false }));
    api.reserveDeliverySlot = vi.fn().mockResolvedValue({ reservation_id: 'hold-1' });
    api.releaseDeliverySlot = vi.fn().mockResolvedValue({});
    api.reserveCartInventory = vi.fn().mockResolvedValue({});
    api.releaseCartReservation = vi.fn().mockResolvedValue({});
    api.removeCartItem = vi.fn().mockResolvedValue({});
    api.placeOrder = vi.fn().mockResolvedValue({ orderId: 1, status: 'paid' });
    render(<MemoryRouter><Cart /></MemoryRouter>);
  });

  it('asks for a slot first, then holds one per farm and shares it between its lines', async () => {
    const picker = await screen.findByLabelText('Delivery window: Farm A');
    expect(screen.queryByLabelText('Delivery window: Farm B')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Checkout 2 farms/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a delivery window for each farm');
    expect(api.reserveCartInventory).not.toHaveBeenCalled();

    fireEvent.change(picker, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Checkout 2 farms/ }));
    await waitFor(() => expect(api.releaseDeliverySlot).toHaveBeenCalledWith('hold-1'));
    expect(api.reserveDeliverySlot).toHaveBeenCalledTimes(1);
    expect(api.placeOrder.mock.calls.map(([body]) => [body.product_id, body.delivery_reservation_id])).toEqual([[1, 'hold-1'], [2, 'hold-1'], [3, undefined]]);
  });

  it('places nothing when the slot has just been taken', async () => {
    api.reserveDeliverySlot.mockRejectedValue(new Error('The selected delivery window is full or closed'));
    fireEvent.change(await screen.findByLabelText('Delivery window: Farm A'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Checkout 2 farms/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('full or closed');
    expect(api.placeOrder).not.toHaveBeenCalled();
  });
});

describe('farmer views', () => {
  it('publishes in the chosen time zone and manages booked windows', async () => {
    const booked = { ...slot, active: true, bookings: [{ id: 'r1', buyer_name: 'Ada', status: 'confirmed', orders: [{ id: 9, kind: 'order', name: 'Carrots' }] }] };
    api.getMyDeliveryWindows = vi.fn().mockResolvedValue({ data: [booked] });
    api.createDeliveryWindow = vi.fn().mockResolvedValue({});
    api.updateDeliveryWindow = vi.fn().mockResolvedValue({});
    render(<DeliveryWindowManager />);
    expect(await screen.findByText(/Ada · confirmed/)).toHaveTextContent('Order #9 Carrots');
    expect(screen.getByText(/1 of 3 slots taken/)).toBeInTheDocument();

    const type = (label, value) => fireEvent.change(screen.getAllByLabelText(label)[0], { target: { value } });
    type('Time zone', 'Africa/Nairobi');
    type('Starts', '2030-03-04T11:00');
    type('Ends', '2030-03-04T13:00');
    type('Order cutoff', '2030-03-03T11:00');
    type('Capacity', '4');
    fireEvent.click(screen.getByRole('button', { name: 'Publish window' }));
    await waitFor(() => expect(api.createDeliveryWindow).toHaveBeenCalledWith({
      starts_at: slot.starts_at, ends_at: slot.ends_at, cutoff_at: slot.cutoff_at, capacity: 4, timezone: 'Africa/Nairobi',
    }));

    await screen.findByText('Delivery window published.');
    fireEvent.click(screen.getByRole('button', { name: 'Close to new orders' }));
    await waitFor(() => expect(api.updateDeliveryWindow).toHaveBeenCalledWith(5, { active: false }));
  });

  it('shows the slot on the farmer\'s sales', () => {
    const sale = {
      id: 1, product_name: 'Carrots', buyer_name: 'Ada', quantity: 1, total_price: 2, status: 'paid', created_at: '2030-03-01T00:00:00Z',
      fulfillment_method: 'delivery', delivery_window_starts_at: slot.starts_at, delivery_window_ends_at: slot.ends_at, delivery_window_timezone: slot.timezone, delivery_slot_status: 'confirmed',
    };
    const { container } = render(<MemoryRouter><OrderManagementPanel sales={[sale]} salesMsg="" onStatusUpdate={() => {}} /></MemoryRouter>);
    expect(within(container).getByText(/Africa\/Nairobi/)).toBeInTheDocument();
  });
});

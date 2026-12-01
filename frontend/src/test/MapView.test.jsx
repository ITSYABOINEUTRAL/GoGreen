import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  map: { setView: vi.fn(), getZoom: () => 7 },
  navigate: vi.fn(),
  mapEvents: null,
}));

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }) => <div data-testid="map">{children}</div>,
  TileLayer: () => null,
  Marker: ({ children, icon, eventHandlers }) => (
    <div
      role="button"
      tabIndex={0}
      data-testid={icon?.kind === 'cluster' ? 'cluster-marker' : icon?.kind === 'user' ? 'user-marker' : 'farm-marker'}
      onClick={eventHandlers?.click}
    >
      {children}
    </div>
  ),
  Popup: ({ children }) => <div>{children}</div>,
  Circle: ({ center, radius, pathOptions }) => (
    <div
      data-testid="radius-circle"
      data-center={center.join(',')}
      data-radius={radius}
      data-fill={pathOptions?.fillColor}
    />
  ),
  useMap: () => mocks.map,
  useMapEvents: (handlers) => {
    mocks.mapEvents = handlers;
    return null;
  },
}));

vi.mock('leaflet', () => ({
  default: {
    Icon: { Default: { prototype: {}, mergeOptions: vi.fn() } },
    divIcon: vi.fn(({ html }) => ({
      kind: html.includes('farms clustered') ? 'cluster' : 'user',
    })),
  },
}));

vi.mock('leaflet/dist/leaflet.css', () => ({}));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));

import MapView, { buildClusters, groupByFarmer } from '../components/MapView';

const products = [
  { id: 1, name: 'Apples', price: '2', unit: 'kg', farmer_name: 'Ada', farmer_lat: 6.5, farmer_lng: 3.4 },
  { id: 2, name: 'Corn', price: '3', unit: 'kg', farmer_name: 'Bola', farmer_lat: 6.6, farmer_lng: 3.5 },
  { id: 3, name: 'Beans', price: '1', unit: 'kg', farmer_name: 'Chidi', farmer_lat: 40, farmer_lng: -73 },
];

let originalGeoDescriptor;

beforeEach(() => {
  originalGeoDescriptor = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
  vi.clearAllMocks();
});

afterEach(() => {
  if (originalGeoDescriptor) {
    Object.defineProperty(navigator, 'geolocation', originalGeoDescriptor);
  } else {
    delete navigator.geolocation;
  }
  vi.restoreAllMocks();
});

describe('MapView location helpers', () => {
  it('groups products from the same farm and ignores products without coordinates', () => {
    const groups = groupByFarmer([
      { id: 1, farmer_name: 'Ada', farmer_lat: 6.5, farmer_lng: 3.4 },
      { id: 2, farmer_name: 'Ada', farmer_lat: 6.5, farmer_lng: 3.4 },
      { id: 3, farmer_name: 'No location' },
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].products.map(({ id }) => id)).toEqual([1, 2]);
  });

  it('clusters nearby farms and keeps distant farms as individual pins', () => {
    const groups = [
      { lat: 6.5, lng: 3.4, farmerName: 'Ada', products: [] },
      { lat: 6.6, lng: 3.5, farmerName: 'Bola', products: [] },
      { lat: 40, lng: -73, farmerName: 'Chidi', products: [] },
    ];

    const clusters = buildClusters(groups, 7);
    expect(clusters).toHaveLength(2);
    expect(clusters.find(({ type }) => type === 'cluster').count).toBe(2);
    expect(clusters.find(({ type }) => type === 'pin').farmerName).toBe('Chidi');
  });
});

describe('MapView rendering', () => {
  it('shows a location fallback when browser geolocation is denied', async () => {
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        getCurrentPosition: (_success, error) => error({ code: 1, message: 'User denied' }),
      },
    });

    render(<MapView products={products} />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Location access denied. Showing default location.',
    );
    expect(screen.getByTestId('geo-fallback')).toHaveTextContent(
      'Location access is turned off',
    );
    expect(screen.getByTestId('map')).toBeInTheDocument();
  });

  it('renders the buyer location and a radius circle in metres', () => {
    render(<MapView products={products} userLat={51.5} userLng={-0.1} radius={50} />);

    const circle = screen.getByTestId('radius-circle');
    expect(circle).toHaveAttribute('data-center', '51.5,-0.1');
    expect(circle).toHaveAttribute('data-radius', '50000');
    expect(circle).toHaveAttribute('data-fill', '#d8f3dc');
    expect(screen.getByTestId('user-marker')).toBeInTheDocument();
  });

  it('zooms in when a cluster marker is activated', () => {
    render(<MapView products={products} />);

    fireEvent.click(screen.getByTestId('cluster-marker'));

    expect(mocks.map.setView).toHaveBeenLastCalledWith([6.55, 3.45], 9);
  });
});

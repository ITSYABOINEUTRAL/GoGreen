import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import React from 'react';
import UpdatePrompt from '../components/UpdatePrompt';

function dispatchSwUpdated() {
  const event = new MessageEvent('message', { data: { type: 'SW_UPDATED' } });
  act(() => {
    navigator.serviceWorker.dispatchEvent(event);
  });
}

describe('UpdatePrompt (#1185)', () => {
  let swListeners;
  let reload;

  beforeEach(() => {
    reload = vi.fn();
    swListeners = new Map();
    Object.defineProperty(navigator, 'serviceWorker', {
      value: {
        addEventListener: vi.fn((type, fn) => {
          if (!swListeners.has(type)) swListeners.set(type, new Set());
          swListeners.get(type).add(fn);
        }),
        removeEventListener: vi.fn((type, fn) => swListeners.get(type)?.delete(fn)),
        controller: { postMessage: vi.fn() },
        ready: Promise.resolve({
          waiting: null,
          installing: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
        dispatchEvent: (e) => swListeners.get(e.type)?.forEach((fn) => fn(e)),
      },
      configurable: true,
    });
  });

  afterEach(() => { vi.restoreAllMocks(); });

  it('is hidden on initial render', () => {
    render(<UpdatePrompt reload={reload} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('appears when service worker sends SW_UPDATED message', () => {
    render(<UpdatePrompt reload={reload} />);
    dispatchSwUpdated();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('clicking Refresh posts SKIP_WAITING and reloads', () => {
    render(<UpdatePrompt reload={reload} />);
    dispatchSwUpdated();

    fireEvent.click(screen.getByRole('button', { name: /refresh/i }));

    expect(navigator.serviceWorker.controller.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).toHaveBeenCalled();
  });

  it('clicking Dismiss hides the banner', () => {
    render(<UpdatePrompt reload={reload} />);
    dispatchSwUpdated();

    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not show for unrelated SW messages', () => {
    render(<UpdatePrompt reload={reload} />);
    act(() => {
      const e = new MessageEvent('message', { data: { type: 'OTHER_EVENT' } });
      navigator.serviceWorker.dispatchEvent(e);
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

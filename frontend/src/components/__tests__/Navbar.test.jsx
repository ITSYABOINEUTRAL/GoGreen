import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import Navbar from '../Navbar';
import { SUPPORTED_LOCALES } from '../../i18n';

const { api, i18nMock } = vi.hoisted(() => ({
  api: { getUnreadMessageCount: vi.fn(), getMessagesStreamUrl: vi.fn(() => '/stream') },
  i18nMock: { language: 'en', changeLanguage: vi.fn() },
}));
vi.mock('../../api/client', () => ({ api }));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { name: 'A', role: 'buyer' }, logout: vi.fn() }) }));
vi.mock('../../context/ThemeContext', () => ({ useTheme: () => ({ theme: 'light', toggleTheme: vi.fn(), setSystemTheme: vi.fn(), isUsingSystemTheme: false }) }));
vi.mock('../../context/NetworkContext', () => ({ useNetwork: () => ({ network: 'mainnet' }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: i18nMock }) }));

let stream;
class FakeEventSource { constructor() { this.listeners = {}; this.close = vi.fn(); stream = this; } addEventListener(name, fn) { this.listeners[name] = fn; } }

beforeEach(() => { global.EventSource = FakeEventSource; api.getUnreadMessageCount.mockResolvedValue({ count: 2 }); i18nMock.changeLanguage.mockClear(); });

// **Validates: Requirements 1.5, 2.5, 5.4**
// Property 1: the selector offers exactly the bundled locales — every
// SUPPORTED_LOCALES entry appears as an option, no unbundled locale does.
it('offers exactly the bundled locales with native-language labels', () => {
  render(<MemoryRouter><Navbar /></MemoryRouter>);
  const select = screen.getByLabelText('Select language');
  const options = within(select).getAllByRole('option');
  const values = options.map((o) => o.getAttribute('value'));
  expect(values).toEqual(SUPPORTED_LOCALES.map(({ code }) => code));
  expect(values).toEqual(['en', 'sw', 'ar', 'ha', 'ig']);
  expect(values).not.toContain('es');
  expect(values).not.toContain('fr');
  expect(options.map((o) => o.textContent)).toEqual(['English', 'Kiswahili', 'العربية', 'Hausa', 'Igbo']);
});

// **Validates: Requirements 1.5, 2.5, 5.4**
// Property 2: choosing a newly bundled locale routes through the shared
// language-change path rather than an unbundled locale code.
it.each([['ha', 'Hausa'], ['ig', 'Igbo']])(
  'selecting %s renders its native label and triggers the language change path',
  (code, label) => {
    render(<MemoryRouter><Navbar /></MemoryRouter>);
    const select = screen.getByLabelText('Select language');
    const option = within(select).getByRole('option', { name: label });
    expect(option).toHaveAttribute('value', code);
    fireEvent.change(select, { target: { value: code } });
    expect(i18nMock.changeLanguage).toHaveBeenCalledWith(code);
  }
);


it('handles unread updates and drawer dismissal', async () => {
  const { unmount } = render(<MemoryRouter><Navbar /></MemoryRouter>);
  await screen.findByLabelText('2 unread messages');
  stream.listeners.new_message(new Event('new_message'));
  await screen.findByLabelText('3 unread messages');
  api.getUnreadMessageCount.mockResolvedValueOnce({ count: 0 }); fireEvent(window, new Event('messages:read'));
  await waitFor(() => expect(screen.queryByLabelText(/unread message/)).toBeNull());
  const toggle = screen.getByLabelText('Toggle menu'); fireEvent.click(toggle); fireEvent.keyDown(document, { key: 'Escape' });
  expect(toggle).toHaveFocus();
  fireEvent.click(toggle); fireEvent.mouseDown(document.body); expect(toggle).toHaveAttribute('aria-expanded', 'false');
  unmount(); expect(stream.close).toHaveBeenCalled();
});

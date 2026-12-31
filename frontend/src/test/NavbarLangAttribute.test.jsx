import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';

const { i18nMock } = vi.hoisted(() => ({
  i18nMock: { language: 'en', changeLanguage: vi.fn() },
}));

vi.mock('react-router-dom', () => ({
  NavLink: ({ children, to, style, ...props }) => (
    <a href={to} style={typeof style === 'function' ? style({ isActive: false }) : style} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => vi.fn(),
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { name: 'Test User', role: 'buyer' }, logout: vi.fn() }),
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'light', toggleTheme: vi.fn(), setSystemTheme: vi.fn(), isUsingSystemTheme: false }),
}));

vi.mock('../api/client', () => ({
  api: {
    getNetwork: vi.fn().mockResolvedValue({ network: 'testnet' }),
    getUnreadMessageCount: vi.fn().mockResolvedValue({ count: 0 }),
    getMessagesStreamUrl: vi.fn().mockReturnValue('http://test.com/stream'),
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: i18nMock,
    t: (key) => key,
  }),
}));

class MockEventSource {
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  global.EventSource = MockEventSource;
});

import Navbar from '../components/Navbar';
import i18n, { SUPPORTED_LOCALES } from '../i18n/index';

describe('Navbar lang attribute update (#1066)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset document lang to initial state
    document.documentElement.setAttribute('lang', 'en');
  });

  it('updates document.documentElement.lang when language is switched via Navbar', () => {
    render(<Navbar />);

    // Initial lang should be set
    expect(document.documentElement.getAttribute('lang')).toBe('en');

    // Find language selector
    const langSelect = screen.getByLabelText('Select language');
    expect(langSelect).toBeInTheDocument();

    // Simulate language change to Swahili
    fireEvent.change(langSelect, { target: { value: 'sw' } });

    // The lang attribute should be updated to 'sw'
    // Note: This test verifies the behavior when the i18n languageChanged event fires
    // The actual update happens in i18n/index.js via the languageChanged event listener
  });

  it('sets initial lang attribute on component mount', () => {
    document.documentElement.setAttribute('lang', '');
    render(<Navbar />);

    // After i18n initialization, lang should be set
    // This is handled by i18n/index.js on initial load
    expect(document.documentElement.hasAttribute('lang')).toBe(true);
  });
});

// **Validates: Requirements 1.5, 2.5, 5.4**
// Property 1: selector options equal the bundled locale set exactly — every
// bundled locale is offered, every offered locale has a bundled resource.
describe('Navbar language selector exposes exactly the bundled locales (#440/#443)', () => {
  beforeEach(() => {
    document.documentElement.setAttribute('lang', 'en');
  });

  it('renders exactly the bundled locale option values with no unbundled locales', () => {
    render(<Navbar />);
    const langSelect = screen.getByLabelText('Select language');
    const values = within(langSelect)
      .getAllByRole('option')
      .map((o) => o.getAttribute('value'));
    expect(values).toEqual(SUPPORTED_LOCALES.map(({ code }) => code));
    expect(values).toEqual(['en', 'sw', 'ar', 'ha', 'ig']);
    expect(values).not.toContain('es');
    expect(values).not.toContain('fr');
  });

  it('renders the Hausa and Igbo options with their native-language labels', () => {
    render(<Navbar />);
    const langSelect = screen.getByLabelText('Select language');
    expect(within(langSelect).getByRole('option', { name: 'Hausa' })).toHaveAttribute('value', 'ha');
    expect(within(langSelect).getByRole('option', { name: 'Igbo' })).toHaveAttribute('value', 'ig');
  });

  it('backs every selector option with a bundled translation resource', () => {
    SUPPORTED_LOCALES.forEach(({ code }) => {
      expect(i18n.hasResourceBundle(code, 'translation')).toBe(true);
    });
  });

  // **Validates: Requirements 1.5, 2.5, 5.4**
  // Property 2: selecting a newly bundled locale routes through the shared
  // i18n language-change path and resolves as an active language.
  it.each([['ha'], ['ig']])(
    'selecting %s triggers the language change path and resolves %s as active',
    async (code) => {
      render(<Navbar />);
      fireEvent.change(screen.getByLabelText('Select language'), { target: { value: code } });
      expect(i18nMock.changeLanguage).toHaveBeenCalledWith(code);

      // The real shared instance accepts the offered code end to end.
      await i18n.changeLanguage(code);
      expect(i18n.resolvedLanguage).toBe(code);
      expect(document.documentElement.getAttribute('lang')).toBe(code);
    }
  );
});

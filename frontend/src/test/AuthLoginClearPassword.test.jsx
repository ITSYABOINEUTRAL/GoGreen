import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';

vi.mock('../api/client', () => ({
  api: {
    login: vi.fn(),
    login2FA: vi.fn(),
  },
}));

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ login: vi.fn() }),
}));

import { api } from '../api/client';
import { LoginPage } from '../pages/Auth';
import { expectNoA11yViolations } from './a11y';

function renderLogin() {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>
    </HelmetProvider>
  );
}

function renderLoginWithRoutes() {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/admin" element={<div>Admin dashboard destination</div>} />
          <Route path="/marketplace" element={<div>Marketplace destination</div>} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
}

/**
 * Covers #784: on a failed login (non-2xx response) the password field is
 * cleared by resetting the controlled state, the email is retained, the
 * password input regains focus, and the error is shown inline in the
 * form's error region rather than via alert/toast.
 */
describe('Auth login failed behaviour (#784)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('clears the password field but retains the email after a failed login', async () => {
    api.login.mockRejectedValue(new Error('Invalid credentials'));
    renderLogin();

    const email = screen.getByLabelText(/email/i);
    const password = screen.getByLabelText(/password/i);

    fireEvent.change(email, { target: { value: 'user@example.com' } });
    fireEvent.change(password, { target: { value: 'wrongpass' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => expect(screen.getByText(/incorrect email or password/i)).toBeInTheDocument());

    expect(email.value).toBe('user@example.com');
    expect(password.value).toBe('');
  });

  it('refocuses the password field after a failed login', async () => {
    api.login.mockRejectedValue(new Error('Invalid credentials'));
    renderLogin();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'wrongpass' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => expect(screen.getByLabelText(/password/i)).toHaveFocus());
  });

  it('shows the error inline in the form error region, not via alert/toast', async () => {
    const alertSpy = vi.spyOn(window, 'alert');
    api.login.mockRejectedValue(new Error('Invalid credentials'));
    renderLogin();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'wrongpass' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    const errorRegion = await screen.findByText(/incorrect email or password/i);
    expect(errorRegion).toBeInTheDocument();
    expect(errorRegion).toHaveAttribute('role', 'alert');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('does not clear the password on successful login', async () => {
    api.login.mockResolvedValue({ token: 't', user: { role: 'buyer' } });
    renderLogin();

    const password = screen.getByLabelText(/password/i);
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'user@example.com' } });
    fireEvent.change(password, { target: { value: 'Correct1' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => expect(api.login).toHaveBeenCalled());
    // Success path navigates away rather than clearing the password field.
    expect(password.value).toBe('Correct1');
  });

  it('routes admins to the admin dashboard after login', async () => {
    api.login.mockResolvedValue({ token: 't', user: { id: 1, role: 'admin' } });
    renderLoginWithRoutes();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'admin@example.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'TestPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    expect(await screen.findByText('Admin dashboard destination')).toBeInTheDocument();
  });

  it('verifies the MFA challenge before completing login', async () => {
    api.login.mockResolvedValue({ mfa_required: true, mfa_token: 'challenge-token' });
    api.login2FA.mockResolvedValue({ token: 'access-token', user: { id: 1, role: 'buyer' } });
    renderLoginWithRoutes();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'buyer@example.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'TestPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    const code = await screen.findByLabelText(/authentication code/i);
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    fireEvent.change(code, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and sign in/i }));

    expect(api.login2FA).toHaveBeenCalledWith({ mfa_token: 'challenge-token', code: '123456' });
    expect(await screen.findByText('Marketplace destination')).toBeInTheDocument();
  });

  it('keeps the MFA challenge open and clears a rejected code', async () => {
    api.login.mockResolvedValue({ mfa_required: true, mfa_token: 'challenge-token' });
    api.login2FA.mockRejectedValue(new Error('Invalid verification code'));
    renderLogin();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'buyer@example.com' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'TestPass1!' } });
    fireEvent.click(screen.getByRole('button', { name: /login/i }));

    const code = await screen.findByLabelText(/authentication code/i);
    fireEvent.change(code, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: /verify and sign in/i }));

    expect(await screen.findByText(/invalid verification code/i)).toBeInTheDocument();
    expect(code).toHaveValue('');
    expect(screen.getByLabelText(/authentication code/i)).toBeInTheDocument();
  });
});

describe('accessibility (#1397)', () => {
  it('has no detectable axe violations', async () => {
    const { container } = renderLogin();
    await expectNoA11yViolations(container);
  }, 15000);
});

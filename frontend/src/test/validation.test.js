import { describe, expect, it } from 'vitest';
import {
  isValidEmail,
  validateLogin,
  validatePassword,
  validateProduct,
  validateRegister,
} from '../utils/validation.js';

describe('isValidEmail', () => {
  it('accepts a valid email address', () => {
    expect(isValidEmail('user@example.com')).toBe(true);
  });

  it.each(['not-an-email', 'user@', '', 'user@example..com'])('rejects %j', (email) => {
    expect(isValidEmail(email)).toBe(false);
  });
});

describe('validatePassword', () => {
  it('returns no issues for a strong password', () => {
    expect(validatePassword('Secret123')).toEqual([]);
  });

  it('reports missing length, case, and number requirements', () => {
    expect(validatePassword('abc')).toEqual([
      'At least 8 characters',
      'One uppercase letter',
      'One number',
    ]);
  });

  it('rejects commonly used passwords that meet the basic rules', () => {
    expect(validatePassword('Password1')).toContain('Not a commonly used password');
  });
});

describe('validateLogin and validateRegister', () => {
  it('accepts valid login credentials', () => {
    expect(validateLogin({ email: 'user@example.com', password: 'Secret123' })).toEqual({});
  });

  it('reports missing login credentials', () => {
    expect(validateLogin({ email: ' ', password: '' })).toEqual({
      email: 'Email is required',
      password: 'Password is required',
    });
  });

  it('accepts valid registration details', () => {
    expect(
      validateRegister({ name: 'Jane Doe', email: 'jane@example.com', password: 'Secret123' }),
    ).toEqual({});
  });
});

describe('validateProduct', () => {
  it('accepts a valid product listing', () => {
    expect(validateProduct({ name: 'Tomatoes', price: '19.99', quantity: '5' })).toEqual({});
  });

  it('reports invalid price and quantity', () => {
    expect(validateProduct({ name: 'Tomatoes', price: '-1', quantity: 'many' })).toMatchObject({
      price: 'Price must be a positive number',
      quantity: 'Quantity must be a positive whole number',
    });
  });
});

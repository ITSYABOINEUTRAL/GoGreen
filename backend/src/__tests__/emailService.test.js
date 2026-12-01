const mockSendWithRetry = jest.fn();

jest.mock('../utils/mailer', () => ({
  sendWithRetry: (...args) => mockSendWithRetry(...args),
}));

const {
  sendVerificationEmail,
  sendPasswordResetEmail,
} = require('../services/emailService');

const SMTP_ENV_KEYS = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'];

const setSmtpConfigured = () => {
  process.env.SMTP_HOST = 'smtp.example.com';
  process.env.SMTP_USER = 'user@example.com';
  process.env.SMTP_PASS = 'secret';
};

const clearSmtp = () => {
  SMTP_ENV_KEYS.forEach((key) => {
    delete process.env[key];
  });
};

describe('emailService', () => {
  beforeEach(() => {
    mockSendWithRetry.mockReset();
    clearSmtp();
  });

  afterEach(() => {
    clearSmtp();
  });

  describe('sendVerificationEmail', () => {
    it('returns null and does not send when SMTP is unconfigured', async () => {
      const result = await sendVerificationEmail({ to: 'recipient@example.com', name: 'Test', token: 'token-123' });

      expect(result).toBeNull();
      expect(mockSendWithRetry).not.toHaveBeenCalled();
    });

    it('returns null when any SMTP variable is missing', async () => {
      process.env.SMTP_HOST = 'smtp.example.com';
      process.env.SMTP_USER = 'user@example.com';
      delete process.env.SMTP_PASS;

      const result = await sendVerificationEmail({ to: 'recipient@example.com', name: 'Test', token: 'token-123' });

      expect(result).toBeNull();
      expect(mockSendWithRetry).not.toHaveBeenCalled();
    });

    it('delegates to sendWithRetry with the expected payload when SMTP is configured', async () => {
      setSmtpConfigured();
      mockSendWithRetry.mockResolvedValue({ messageId: 'verification-1' });

      const result = await sendVerificationEmail({ to: 'recipient@example.com', name: 'Test', token: 'token-123' });

      expect(mockSendWithRetry).toHaveBeenCalledTimes(1);
      const [payload, tag] = mockSendWithRetry.mock.calls[0];
      expect(payload.to).toBe('recipient@example.com');
      expect(payload.subject).toBe('Verify your GoGreen account');
      expect(payload.from).toBe(process.env.SMTP_USER);
      expect(payload.text).toContain('token-123');
      expect(tag).toBe('email_verification');
      expect(result).toEqual({ messageId: 'verification-1' });
    });
  });

  describe('sendPasswordResetEmail', () => {
    it('returns null and does not send when SMTP is unconfigured', async () => {
      const result = await sendPasswordResetEmail({ to: 'recipient@example.com', name: 'Test', token: 'reset-token' });

      expect(result).toBeNull();
      expect(mockSendWithRetry).not.toHaveBeenCalled();
    });

    it('returns null when any SMTP variable is missing', async () => {
      process.env.SMTP_HOST = 'smtp.example.com';
      delete process.env.SMTP_USER;
      process.env.SMTP_PASS = 'secret';

      const result = await sendPasswordResetEmail({ to: 'recipient@example.com', name: 'Test', token: 'reset-token' });

      expect(result).toBeNull();
      expect(mockSendWithRetry).not.toHaveBeenCalled();
    });

    it('delegates to sendWithRetry with the expected payload when SMTP is configured', async () => {
      setSmtpConfigured();
      mockSendWithRetry.mockResolvedValue({ messageId: 'reset-1' });

      const result = await sendPasswordResetEmail({ to: 'recipient@example.com', name: 'Test', token: 'reset-token' });

      expect(mockSendWithRetry).toHaveBeenCalledTimes(1);
      const [payload, tag] = mockSendWithRetry.mock.calls[0];
      expect(payload.to).toBe('recipient@example.com');
      expect(payload.subject).toBe('Reset your GoGreen password');
      expect(payload.from).toBe(process.env.SMTP_USER);
      expect(payload.text).toContain('reset-token');
      expect(tag).toBe('password_reset');
      expect(result).toEqual({ messageId: 'reset-1' });
    });
  });
});

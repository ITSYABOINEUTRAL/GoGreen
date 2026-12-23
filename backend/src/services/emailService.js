const { sendWithRetry } = require('../utils/mailer');
const logger = require('../logger');

function smtpConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

async function sendVerificationEmail({ to, name, token }) {
  if (!smtpConfigured()) {
    logger.warn('[emailService] SMTP not configured — skipping verification email');
    return null;
  }
  const verifyUrl = `${process.env.APP_URL || 'http://localhost:3000'}/verify-email?token=${token}`;
  return sendWithRetry(
    {
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject: 'Verify your GoGreen account',
      text: `Hi ${name},\n\nPlease verify your email by visiting:\n${verifyUrl}\n\nGoGreen`,
    },
    'email_verification'
  );
}

async function sendPasswordResetEmail({ to, name, token }) {
  if (!smtpConfigured()) {
    logger.warn('[emailService] SMTP not configured — skipping password reset email');
    return null;
  }
  const resetUrl = `${process.env.APP_URL || 'http://localhost:3000'}/reset-password?token=${token}`;
  return sendWithRetry(
    {
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject: 'Reset your GoGreen password',
      text: `Hi ${name},\n\nReset your password by visiting:\n${resetUrl}\n\nGoGreen`,
    },
    'password_reset'
  );
}

async function sendNewDeviceSignInEmail({ to, name, signInTime, reviewUrl, ip }) {
  if (!smtpConfigured()) {
    logger.warn('[emailService] SMTP not configured — skipping new-device sign-in email');
    return null;
  }
  const when = signInTime instanceof Date ? signInTime.toISOString() : String(signInTime);
  return sendWithRetry(
    {
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject: 'New sign-in to your GoGreen account',
      text: `Hi ${name},\n\nWe noticed a sign-in to your GoGreen account from a new device at ${when}.\n\nIf this was you, no action is needed. To review your active sessions, visit:\n${reviewUrl}\n\nIf this wasn't you, change your password immediately.\n\nGoGreen`,
    },
    'new_device_signin'
  );
}

module.exports = {
  smtpConfigured,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendNewDeviceSignInEmail,
};

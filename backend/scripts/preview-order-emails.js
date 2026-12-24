#!/usr/bin/env node
/**
 * Preview localized order email templates with safe fixture data.
 *
 * Usage:
 *   node scripts/preview-order-emails.js [--locale=en] [--template=order_confirmation_buyer] [--json]
 *
 * This script only renders templates in-process. It never imports the mailer
 * or nodemailer, so it cannot trigger outbound email delivery.
 */

const {
  SUPPORTED_LOCALES,
  TEMPLATES,
  renderOrderEmail,
  renderAllOrderEmails,
} = require('../src/utils/orderEmailTemplates');

const FIXTURE = {
  orderId: 1001,
  productName: 'Organic Tomatoes',
  category: 'Vegetables',
  quantity: 5,
  unit: 'kg',
  totalPrice: '125.00',
  txHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
  date: 'Mon, 01 Jan 2026 00:00:00 GMT',
  buyerName: 'Ada Buyer',
  buyerEmail: 'ada.buyer@example.com',
  farmerName: 'Fred Farmer',
  farmerEmail: 'fred.farmer@example.com',
  status: 'shipped',
};

function parseArgs(argv) {
  const args = {};
  for (const arg of argv) {
    const match = /^--([\w-]+)(?:=(.*))?$/.exec(arg);
    if (match) args[match[1]] = match[2] === undefined ? true : match[2];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const locale = args.locale;
  const template = args.template;

  if (locale && !SUPPORTED_LOCALES.includes(locale)) {
    console.error(`Unsupported locale "${locale}". Supported: ${SUPPORTED_LOCALES.join(', ')}`);
    process.exit(1);
  }
  if (template && !TEMPLATES[template]) {
    console.error(`Unknown template "${template}". Available: ${Object.keys(TEMPLATES).join(', ')}`);
    process.exit(1);
  }

  let results;
  if (template) {
    const locales = locale ? [locale] : SUPPORTED_LOCALES;
    results = locales.map((l) => renderOrderEmail(template, FIXTURE, l));
  } else if (locale) {
    results = Object.keys(TEMPLATES).map((t) => renderOrderEmail(t, FIXTURE, locale));
  } else {
    results = renderAllOrderEmails(FIXTURE);
  }

  if (args.json) {
    console.log(JSON.stringify(results, null, 2));
    return;
  }

  for (const r of results) {
    console.log('='.repeat(72));
    console.log(`Template: ${r.template}  |  Locale: ${r.locale}`);
    console.log('-'.repeat(72));
    console.log(`Subject: ${r.subject}`);
    console.log('');
    console.log('TEXT:');
    console.log(r.text);
    console.log('');
    console.log('HTML:');
    console.log(r.html);
    console.log('');
  }
}

main();

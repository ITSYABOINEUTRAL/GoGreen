/**
 * Order email templates with locale support and a pure (no-delivery) renderer.
 *
 * Every template is a function of a single `data` object and returns
 * `{ subject, text, html }`. Rendering never touches nodemailer, so previews
 * can never trigger outbound email delivery.
 */

const SUPPORTED_LOCALES = ['en', 'es', 'fr', 'ar'];

const STRINGS = {
  en: {
    orderConfirmedSubject: 'Order #{orderId} Confirmed – {productName}',
    orderConfirmedGreeting: 'Hi {buyerName},',
    orderConfirmedIntro: 'Your order has been confirmed!',
    summaryProduct: 'Product',
    summaryQuantity: 'Quantity',
    summaryTotal: 'Total',
    summaryTxHash: 'TX Hash',
    summaryDate: 'Date',
    deliveryInstructions: 'Delivery instructions: Contact the farmer ({farmerName}) to arrange delivery.',
    thanks: 'Thank you for shopping at GoGreen!',
    newSaleSubject: 'New Sale #{orderId} – {productName}',
    newSaleIntro: 'You have a new sale!',
    buyerLabel: 'Buyer',
    arrangeDelivery: 'Please arrange delivery with the buyer at your earliest convenience.',
    statusUpdateSubject: 'Order #{orderId} Status Update – {status}',
    statusUpdateIntro: 'Your order status has been updated.',
    statusLabel: 'New Status',
    signoff: 'GoGreen',
  },
  es: {
    orderConfirmedSubject: 'Pedido #{orderId} confirmado – {productName}',
    orderConfirmedGreeting: 'Hola {buyerName},',
    orderConfirmedIntro: '¡Tu pedido ha sido confirmado!',
    summaryProduct: 'Producto',
    summaryQuantity: 'Cantidad',
    summaryTotal: 'Total',
    summaryTxHash: 'Hash de TX',
    summaryDate: 'Fecha',
    deliveryInstructions: 'Instrucciones de entrega: Contacta al agricultor ({farmerName}) para coordinar la entrega.',
    thanks: '¡Gracias por comprar en GoGreen!',
    newSaleSubject: 'Nueva venta #{orderId} – {productName}',
    newSaleIntro: '¡Tienes una nueva venta!',
    buyerLabel: 'Comprador',
    arrangeDelivery: 'Coordina la entrega con el comprador lo antes posible.',
    statusUpdateSubject: 'Pedido #{orderId} actualización de estado – {status}',
    statusUpdateIntro: 'El estado de tu pedido ha sido actualizado.',
    statusLabel: 'Nuevo estado',
    signoff: 'GoGreen',
  },
  fr: {
    orderConfirmedSubject: 'Commande #{orderId} confirmée – {productName}',
    orderConfirmedGreeting: 'Bonjour {buyerName},',
    orderConfirmedIntro: 'Votre commande a été confirmée !',
    summaryProduct: 'Produit',
    summaryQuantity: 'Quantité',
    summaryTotal: 'Total',
    summaryTxHash: 'Hash TX',
    summaryDate: 'Date',
    deliveryInstructions: 'Instructions de livraison : Contactez l’agriculteur ({farmerName}) pour organiser la livraison.',
    thanks: 'Merci d’avoir acheté sur GoGreen !',
    newSaleSubject: 'Nouvelle vente #{orderId} – {productName}',
    newSaleIntro: 'Vous avez une nouvelle vente !',
    buyerLabel: 'Acheteur',
    arrangeDelivery: 'Veuillez organiser la livraison avec l’acheteur dès que possible.',
    statusUpdateSubject: 'Commande #{orderId} mise à jour du statut – {status}',
    statusUpdateIntro: 'Le statut de votre commande a été mis à jour.',
    statusLabel: 'Nouveau statut',
    signoff: 'GoGreen',
  },
  ar: {
    orderConfirmedSubject: 'تم تأكيد الطلب #{orderId} – {productName}',
    orderConfirmedGreeting: 'مرحباً {buyerName}،',
    orderConfirmedIntro: 'تم تأكيد طلبك!',
    summaryProduct: 'المنتج',
    summaryQuantity: 'الكمية',
    summaryTotal: 'الإجمالي',
    summaryTxHash: 'هاش المعاملة',
    summaryDate: 'التاريخ',
    deliveryInstructions: 'تعليمات التسليم: تواصل مع المزارع ({farmerName}) لترتيب التسليم.',
    thanks: 'شكراً لتسوقك من GoGreen!',
    newSaleSubject: 'بيع جديد #{orderId} – {productName}',
    newSaleIntro: 'لديك عملية بيع جديدة!',
    buyerLabel: 'المشتري',
    arrangeDelivery: 'يرجى ترتيب التسليم مع المشتري في أقرب وقت ممكن.',
    statusUpdateSubject: 'الطلب #{orderId} تحديث الحالة – {status}',
    statusUpdateIntro: 'تم تحديث حالة طلبك.',
    statusLabel: 'الحالة الجديدة',
    signoff: 'GoGreen',
  },
};

const REQUIRED_VARS = {
  order_confirmation_buyer: ['orderId', 'productName', 'buyerName', 'farmerName', 'quantity', 'unit', 'totalPrice', 'txHash', 'date'],
  order_confirmation_farmer: ['orderId', 'productName', 'farmerName', 'buyerName', 'buyerEmail', 'quantity', 'unit', 'totalPrice', 'txHash', 'date'],
  order_status_update: ['orderId', 'productName', 'buyerName', 'status'],
};

function interpolate(template, vars) {
  return template.replace(/\{(\w+)\}/g, (match, key) => {
    if (vars[key] === undefined || vars[key] === null) return match;
    return String(vars[key]);
  });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toHtml(lines) {
  return lines
    .map((line) => (line === '' ? '<br>' : `<p>${escapeHtml(line)}</p>`))
    .join('\n');
}

function resolveLocale(locale) {
  if (locale && SUPPORTED_LOCALES.includes(locale)) return locale;
  return 'en';
}

function buildOrderConfirmationBuyer(data, locale) {
  const s = STRINGS[locale];
  const subject = interpolate(s.orderConfirmedSubject, data);
  const lines = [
    interpolate(s.orderConfirmedGreeting, data),
    '',
    s.orderConfirmedIntro,
    '',
    `${s.summaryProduct}: ${data.productName} (${data.category})`,
    `${s.summaryQuantity}: ${data.quantity} ${data.unit}`,
    `${s.summaryTotal}: ${data.totalPrice} XLM`,
    `${s.summaryTxHash}: ${data.txHash}`,
    `${s.summaryDate}: ${data.date}`,
    '',
    interpolate(s.deliveryInstructions, data),
    '',
    s.thanks,
  ];
  return { subject, text: lines.join('\n'), html: toHtml(lines) };
}

function buildOrderConfirmationFarmer(data, locale) {
  const s = STRINGS[locale];
  const subject = interpolate(s.newSaleSubject, data);
  const lines = [
    interpolate(s.orderConfirmedGreeting, data),
    '',
    s.newSaleIntro,
    '',
    `${s.buyerLabel}: ${data.buyerName} (${data.buyerEmail})`,
    '',
    `${s.summaryProduct}: ${data.productName} (${data.category})`,
    `${s.summaryQuantity}: ${data.quantity} ${data.unit}`,
    `${s.summaryTotal}: ${data.totalPrice} XLM`,
    `${s.summaryTxHash}: ${data.txHash}`,
    `${s.summaryDate}: ${data.date}`,
    '',
    s.arrangeDelivery,
    '',
    s.signoff,
  ];
  return { subject, text: lines.join('\n'), html: toHtml(lines) };
}

function buildOrderStatusUpdate(data, locale) {
  const s = STRINGS[locale];
  const subject = interpolate(s.statusUpdateSubject, { ...data, status: String(data.status).toUpperCase() });
  const lines = [
    interpolate(s.orderConfirmedGreeting, data),
    '',
    s.statusUpdateIntro,
    '',
    `Order #${data.orderId}`,
    `${s.summaryProduct}: ${data.productName}`,
    `${s.statusLabel}: ${data.status}`,
    '',
    s.thanks,
  ];
  return { subject, text: lines.join('\n'), html: toHtml(lines) };
}

const TEMPLATES = {
  order_confirmation_buyer: buildOrderConfirmationBuyer,
  order_confirmation_farmer: buildOrderConfirmationFarmer,
  order_status_update: buildOrderStatusUpdate,
};

/**
 * Validate that all required variables for a template are present and non-empty.
 * Returns an array of missing variable names (empty when valid).
 */
function validateTemplateVariables(templateName, data) {
  const required = REQUIRED_VARS[templateName];
  if (!required) throw new Error(`Unknown order email template: ${templateName}`);
  return required.filter((key) => data[key] === undefined || data[key] === null || data[key] === '');
}

/**
 * Render a single order email template for a locale. Pure function — never sends email.
 */
function renderOrderEmail(templateName, data, locale = 'en') {
  const builder = TEMPLATES[templateName];
  if (!builder) throw new Error(`Unknown order email template: ${templateName}`);
  const missing = validateTemplateVariables(templateName, data);
  if (missing.length > 0) {
    throw new Error(`Missing required variables for ${templateName}: ${missing.join(', ')}`);
  }
  const resolved = resolveLocale(locale);
  const rendered = builder(data, resolved);
  return { template: templateName, locale: resolved, ...rendered };
}

/**
 * Render every order email template across all supported locales.
 */
function renderAllOrderEmails(data) {
  const results = [];
  for (const templateName of Object.keys(TEMPLATES)) {
    for (const locale of SUPPORTED_LOCALES) {
      results.push(renderOrderEmail(templateName, data, locale));
    }
  }
  return results;
}

module.exports = {
  SUPPORTED_LOCALES,
  REQUIRED_VARS,
  TEMPLATES,
  validateTemplateVariables,
  renderOrderEmail,
  renderAllOrderEmails,
};

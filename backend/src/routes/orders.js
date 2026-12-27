const router = require('express').Router();
const jwt = require('jsonwebtoken');
const logger = require('../logger');
const db = require('../db/schema');
const auth = require('../middleware/auth');
const validate = require('../middleware/validate');
const requireEmailVerified = require('../middleware/requireEmailVerified');
const createPerUserRateLimiter = require('../middleware/rateLimitPerUser');

const orderRateLimit = createPerUserRateLimiter(
  parseInt(process.env.RATE_LIMIT_ORDER_USER_MAX || '10', 10),
  60 * 1000,
);
const {
  sendPayment,
  pathPayment,
  getPathPaymentEstimate,
  getBalance,
  getPlatformFeeInfo,
  claimBalance,
  createPreorderClaimableBalance,
  mintRewardTokens,
  invokeEscrowContract,
  parseEscrowError,
  recordCarbonOffset,
  getCarbonOffset,
  generatePaymentLink,
  getMemo,
} = require('../utils/stellar');
const {
  estimateCarbonFootprint,
  explainCarbonFootprint,
  calculateDistance,
  METHODOLOGY_URL,
} = require('../utils/carbon');
const { getCarbonInputsForProduct } = require('../utils/carbonInputs');
const {
  buildCarbonEstimateRecord,
  saveCarbonEstimate,
  findCarbonEstimate,
} = require('../utils/carbonEstimates');
const { getProjectForProduct, projectCanAcceptOffsets } = require('../utils/carbonProjects');
const { getPathPaymentSendMax } = require('../utils/stellar-payments');
const {
  sendOrderEmails,
  sendLowStockAlert,
  sendStatusUpdateEmail,
} = require('../utils/mailer');
const { sendPushToUser } = require('../utils/pushNotifications');
const { err } = require('../middleware/error');
const {
  claimIdempotencyKey,
  releaseIdempotencyKey,
  cacheResponse,
} = require('../utils/idempotency');
const { getTierPrice, reserveCoupon, releaseCoupon } = require('./coupons');
const { checkGeoFence, checkCoordinateGeoFence } = require('../utils/geocheck');
const { broadcastStockUpdate } = require('../utils/stockUpdates');
const batchAllocations = require('../utils/batchAllocations');
const { couponNowExpression } = require('../utils/couponTime');
const { isPreorder } = require('../utils/availability');
const deliverySlots = require('../services/deliverySlots');
const { decryptUserSecretKey } = require('../utils/crypto');

// XLM per kg per km

function parsePreorderUnlockUnix(preorderDeliveryDate) {
  const ms = Date.parse(`${preorderDeliveryDate}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return Math.floor(ms / 1000);
}

function isFlashSaleActive(product) {
  if (!product?.flash_sale_price || !product?.flash_sale_ends_at) return false;
  const now = Date.now();
  const endsAt = new Date(product.flash_sale_ends_at).getTime();
  if (endsAt <= now) return false;
  if (product.flash_sale_starts_at) {
    const startsAt = new Date(product.flash_sale_starts_at).getTime();
    if (startsAt > now) return false;
  }
  return true;
}

async function getEffectiveUnitPrice(product, productId, quantity) {
  if (isFlashSaleActive(product)) return Number(product.flash_sale_price);
  if (product?.price != null) return Number(product.price);
  return getTierPrice(productId, quantity);
}

async function restoreProductStock(productId, quantity, batchTracked = false) {
  const { rows } = await db.query(
    'UPDATE products SET quantity = quantity + $1 WHERE id = $2 RETURNING quantity',
    [quantity, productId]
  );
  if (rows[0]) broadcastStockUpdate(productId, rows[0].quantity);
  if (batchTracked) {
    try {
      await batchAllocations.restore(productId, quantity);
    } catch (e) {
      logger.error('[orders] Failed to restore batch allocation', { productId, error: e.message });
    }
  }
}

// GET /api/orders/quote — itemized, server-calculated total for a prospective order.
// Query: product_id, quantity, weight?, custom_price?, coupon_code?
// There is no delivery charge in this system, so `delivery` is always 0. The
// platform fee is taken out of the farmer's share, so it is shown but is not
// added to what the buyer pays. POST /orders recomputes everything itself and
// rejects a stale `expected_total` (409 quote_changed).
async function computeQuote(userId, input) {
  const productId = parseInt(input.product_id, 10);
  const quantity = parseInt(input.quantity, 10);
  if (!productId || !(quantity >= 1)) return { status: 400, error: 'product_id and a positive quantity are required', code: 'validation_error' };
  const { rows } = await db.query('SELECT * FROM products WHERE id = $1', [productId]);
  const product = rows[0];
  if (!product) return { status: 404, error: 'Product not found', code: 'not_found' };

  let selectedVariant = null;
  if (input.variant_id) {
    const { rows: variantRows } = await db.query(
      'SELECT * FROM product_variants WHERE id = $1 AND product_id = $2 AND active = true',
      [input.variant_id, productId]
    );
    selectedVariant = variantRows[0];
    if (!selectedVariant) return { status: 404, error: 'Product variant not found or inactive', code: 'variant_unavailable' };
  } else {
    const { rows: variantRows } = await db.query(
      'SELECT id FROM product_variants WHERE product_id = $1 AND active = true LIMIT 1',
      [productId]
    );
    if (variantRows.length) return { status: 400, error: 'Choose a product variant before ordering', code: 'variant_required' };
  }

  let unitPrice;
  if (product.pricing_model === 'pwyw' || product.pricing_model === 'donation') {
    unitPrice = parseFloat(input.custom_price);
    if (!(unitPrice > 0)) return { status: 400, error: 'custom_price is required for this listing', code: 'validation_error' };
  } else if (selectedVariant) {
    unitPrice = Number(selectedVariant.price);
  } else {
    unitPrice = await getEffectiveUnitPrice(product, productId, quantity);
  }
  let multiplier = quantity;
  if (product.pricing_type === 'weight') {
    multiplier = parseFloat(input.weight);
    if (!(multiplier > 0)) return { status: 400, error: 'weight is required for weight-based products', code: 'validation_error' };
  }
  const subtotal = parseFloat((unitPrice * multiplier).toFixed(7));

  let discount = 0;
  if (input.coupon_code) {
    const { rows: cRows } = await db.query(
      `SELECT * FROM coupons WHERE code = $1 AND farmer_id = $2 AND (expires_at IS NULL OR expires_at > ${couponNowExpression(db)}) AND (max_uses IS NULL OR used_count < max_uses)`,
      [String(input.coupon_code).trim().toUpperCase(), product.farmer_id]
    );
    if (!cRows[0]) return { status: 400, error: 'Invalid or expired coupon', code: 'invalid_coupon' };
    const c = cRows[0];
    discount = c.discount_type === 'percent'
      ? parseFloat((subtotal * c.discount_value / 100).toFixed(7))
      : Math.min(parseFloat(c.discount_value), subtotal);
  }

  let bundleDiscount = 0;
  try {
    const { rows: pending } = await db.query(
      `SELECT COUNT(DISTINCT product_id) as cnt FROM orders
       WHERE buyer_id = $1 AND status IN ('paid', 'processing', 'shipped', 'delivered')
         AND product_id <> $3 AND product_id IN (SELECT id FROM products WHERE farmer_id = $2)`,
      [userId, product.farmer_id, productId]
    );
    const distinct = parseInt(pending[0]?.cnt || 0, 10) + 1;
    if (distinct >= 2) {
      const { rows: tiers } = await db.query(
        'SELECT * FROM bundle_discounts WHERE farmer_id = $1 AND min_products <= $2 ORDER BY min_products DESC LIMIT 1',
        [product.farmer_id, distinct]
      );
      if (tiers[0]) bundleDiscount = parseFloat((((subtotal - discount) * tiers[0].discount_percent) / 100).toFixed(7));
    }
  } catch (e) {
    logger.warn('[orders] Bundle discount lookup failed for quote', { error: e.message });
  }

  let fulfillmentMethod = input.fulfillment_method || 'delivery';
  if (!['pickup', 'delivery'].includes(fulfillmentMethod)) {
    return { status: 400, error: 'fulfillment_method must be pickup or delivery', code: 'validation_error' };
  }
  const { rows: settingsRows } = await db.query(
    'SELECT * FROM farmer_fulfillment_settings WHERE farmer_id = $1',
    [product.farmer_id]
  );
  const settings = settingsRows[0] || { pickup_enabled: false, delivery_enabled: true, delivery_fee: 0 };
  const pickupEnabled = settings.pickup_enabled === true || settings.pickup_enabled === 1;
  const deliveryEnabled = settings.delivery_enabled !== false && settings.delivery_enabled !== 0;
  if (!input.fulfillment_method && !deliveryEnabled && pickupEnabled) fulfillmentMethod = 'pickup';
  if (fulfillmentMethod === 'pickup' && !pickupEnabled) {
    return { status: 409, error: 'This farmer does not offer pickup', code: 'fulfillment_unavailable' };
  }
  if (fulfillmentMethod === 'delivery' && !deliveryEnabled) {
    return { status: 409, error: 'This farmer does not offer delivery', code: 'fulfillment_unavailable' };
  }
  const deliveryFee = fulfillmentMethod === 'delivery' ? Number(settings.delivery_fee || 0) : 0;
  const total = parseFloat((subtotal - discount - bundleDiscount + deliveryFee).toFixed(7));
  const fee = getPlatformFeeInfo(total);
  return {
    quote: {
      product_id: productId,
      quantity,
      unit_price: unitPrice,
      subtotal,
      coupon_discount: discount,
      bundle_discount: bundleDiscount,
      delivery: deliveryFee,
      platform_fee: { percent: fee.feePercent, amount: fee.feeAmount, paid_by: 'farmer' },
      total,
      currency: 'XLM',
    },
  };
}

router.get('/quote', auth, async (req, res) => {
  const result = await computeQuote(req.user.id, req.query);
  if (result.error) return err(res, result.status, result.error, result.code);
  res.json({ success: true, data: result.quote });
});

// GET /api/orders/fee-preview
router.get('/fee-preview', (req, res) => {
  const amount = parseFloat(req.query.amount);
  if (!amount || amount <= 0) return res.status(400).json({ error: 'amount is required' });
  const info = getPlatformFeeInfo(amount);
  res.json({ success: true, total: amount, ...info });
});

// GET /api/orders/path-estimate — public DEX routing estimate (no auth required)
router.get('/path-estimate', async (req, res) => {
  const { source_asset, source_asset_issuer, amount_xlm } = req.query;

  if (!source_asset || source_asset === 'XLM') {
    return err(res, 400, 'source_asset must be a non-XLM asset code', 'validation_error');
  }
  const destAmount = parseFloat(amount_xlm);
  if (!amount_xlm || Number.isNaN(destAmount) || destAmount <= 0) {
    return err(res, 400, 'amount_xlm must be a positive number', 'validation_error');
  }

  try {
    const estimate = await getPathPaymentEstimate({
      sourceAssetCode: source_asset,
      sourceAssetIssuer: source_asset_issuer || undefined,
      destAmount,
    });
    const slippagePct = parseFloat(process.env.PATH_PAYMENT_SLIPPAGE_PCT ?? '0.5');
    const sendMax = getPathPaymentSendMax(estimate.sourceAmount, slippagePct);
    return res.json({
      success: true,
      source_asset,
      source_amount: estimate.sourceAmount,
      send_max: sendMax,
      dest_asset: 'XLM',
      dest_amount: destAmount,
      path: estimate.path,
      slippage_pct: slippagePct,
    });
  } catch (e) {
    if (e.code === 'no_path') {
      return res.status(402).json({ success: false, code: 'no_payment_path', message: e.message });
    }
    throw e;
  }
});

/**
 * Validates the delivery-window part of an order before anything is reserved.
 * A farmer with open windows takes deliveries only through them: letting an order
 * in without a slot would bypass the capacity the farmer published.
 */
async function checkSlotRequest(body, fulfillmentMethod, listing) {
  const chosen = body.delivery_window_id || body.delivery_reservation_id;
  if (fulfillmentMethod !== 'delivery') {
    if (chosen) return { status: 400, error: 'Delivery windows are only available for delivery orders', code: 'invalid_delivery_window' };
    // Single orders have already checked the farmer's settings.
    if (body.bundle_id) {
      const { rows } = await db.query('SELECT pickup_enabled FROM farmer_fulfillment_settings WHERE farmer_id = $1', [listing.farmer_id]);
      if (!rows[0]?.pickup_enabled) return { status: 409, error: 'This farmer does not offer pickup', code: 'fulfillment_unavailable' };
    }
    return {};
  }
  if (!chosen && listing.delivery_window_required) {
    return { status: 409, error: 'Choose a delivery window before ordering from this farmer', code: 'delivery_window_required' };
  }
  return {};
}

/**
 * Takes the slot for an order. `explicit` means the buyer already held it, so a
 * failed payment hands it back to the hold instead of releasing it.
 */
async function acquireSlot(body, buyerId, farmerId) {
  if (body.delivery_reservation_id) return { id: body.delivery_reservation_id, explicit: true };
  if (!body.delivery_window_id) return { id: null, explicit: false };
  const hold = await deliverySlots.holdSlot({ windowId: body.delivery_window_id, buyerId, farmerId });
  return { id: hold.id, explicit: false };
}

// Handle bundle orders atomically
async function handleBundleOrder(req, res, bundle_id, address_id, coupon_code, use_soroban_escrow, idempotencyKey) {
  const { rows: bundleRows } = await db.query(
    `SELECT b.*, u.stellar_public_key as farmer_wallet, u.id as farmer_id,
            ${deliverySlots.openWindowExistsSql('b.farmer_id', '$2')} AS delivery_window_required
     FROM bundles b JOIN users u ON b.farmer_id = u.id
     WHERE b.id = $1`,
    [bundle_id, new Date().toISOString()]
  );
  const bundle = bundleRows[0];
  if (!bundle) return err(res, 404, 'Bundle not found', 'not_found');

  const fulfillmentMethod = req.body.fulfillment_method || 'delivery';
  const slotRequest = await checkSlotRequest(req.body, fulfillmentMethod, bundle);
  if (slotRequest.error) return err(res, slotRequest.status, slotRequest.error, slotRequest.code);

  const { rows: bundleItems } = await db.query(
    `SELECT bi.*, p.name as product_name, p.quantity as stock, p.price as product_price,
            p.pricing_type, p.min_weight, p.max_weight, p.unit, p.min_order_quantity,
            p.flash_sale_price, p.flash_sale_starts_at, p.flash_sale_ends_at
     FROM bundle_items bi
     JOIN products p ON bi.product_id = p.id
     WHERE bi.bundle_id = $1`,
    [bundle_id]
  );
  if (bundleItems.length === 0) return err(res, 400, 'Bundle has no products', 'invalid_bundle');

  for (const item of bundleItems) {
    if (item.stock < item.quantity)
      return err(res, 400, `Insufficient stock for "${item.product_name}" in bundle`, 'insufficient_stock');
  }

  const { rows: buyerRows } = await db.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  const buyer = buyerRows[0];
  if (!buyer) return err(res, 404, 'Buyer not found', 'not_found');

  const clientIp = req.ip || req.socket?.remoteAddress || '';
  const { allowed: geoAllowed } = await checkGeoFence({ farmer_id: bundle.farmer_id }, buyer, clientIp);
  if (!geoAllowed) return err(res, 403, 'Not available in your region', 'region_restricted');

  let individualTotal = 0;
  for (const item of bundleItems) {
    individualTotal += (isFlashSaleActive(item) ? Number(item.flash_sale_price) : item.product_price) * item.quantity;
  }

  let discount = 0;
  let appliedCoupon = null;
  if (coupon_code) {
    const { rows: cRows } = await db.query(
      `SELECT * FROM coupons WHERE code = $1 AND farmer_id = $2 AND (expires_at IS NULL OR expires_at > ${couponNowExpression(db)}) AND (max_uses IS NULL OR used_count < max_uses)`,
      [coupon_code.trim().toUpperCase(), bundle.farmer_id]
    );
    if (!cRows[0]) return err(res, 400, 'Invalid or expired coupon', 'invalid_coupon');
    appliedCoupon = cRows[0];
    if (appliedCoupon.max_uses_per_user != null) {
      const { rows: useRows } = await db.query(
        'SELECT COUNT(*) as cnt FROM coupon_uses WHERE coupon_id = $1 AND user_id = $2',
        [appliedCoupon.id, req.user.id]
      );
      if (parseInt(useRows[0].cnt, 10) >= appliedCoupon.max_uses_per_user)
        return err(res, 409, 'Coupon already used', 'coupon_already_used');
    }
    discount = appliedCoupon.discount_type === 'percent'
      ? parseFloat((bundle.price * appliedCoupon.discount_value / 100).toFixed(7))
      : Math.min(parseFloat(appliedCoupon.discount_value), bundle.price);
  }

  const totalPrice = parseFloat((bundle.price - discount).toFixed(7));
  if (totalPrice <= 0)
    return err(res, 422, 'Coupon discount must leave a positive order total', 'zero_order_total');

  const balance = await getBalance(buyer.stellar_public_key);
  if (balance < totalPrice + 0.00001) {
    return res.status(402).json({ success: false, message: 'Insufficient XLM balance', code: 'insufficient_balance' });
  }

  let couponUseId = null;
  if (appliedCoupon) {
    couponUseId = await reserveCoupon(appliedCoupon.id, req.user.id);
    if (couponUseId == null)
      return err(res, 409, 'Coupon usage limit reached', 'coupon_exhausted');
  }

  // The whole bundle is one delivery, so its orders share one slot.
  let slot;
  try {
    slot = await acquireSlot(req.body, req.user.id, bundle.farmer_id);
  } catch (e) {
    if (couponUseId != null) await releaseCoupon(appliedCoupon.id, req.user.id, couponUseId);
    if (!e.slotError) throw e;
    return err(res, e.status, e.message, e.code);
  }

  let orderIds = [];
  const runBundleTransaction = async (work) => {
    if (typeof db.withTransaction === 'function') return db.withTransaction(work);

    await db.query('BEGIN');
    try {
      const result = await work(db);
      await db.query('COMMIT');
      return result;
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    }
  };

  const executeBundleTransaction = async (tx) => {
    const productIds = bundleItems.map((i) => i.product_id);
    const placeholders = productIds.map((_, i) => `$${i + 1}`).join(',');
    const lockClause = db.isPostgres ? ' FOR UPDATE' : '';
    const { rows: lockedProducts } = await tx.query(
      `SELECT id, name, quantity FROM products WHERE id IN (${placeholders}) ORDER BY id${lockClause}`,
      productIds
    );
    const stockMap = {};
    for (const product of lockedProducts) stockMap[product.id] = product;

    const outOfStock = [];
    for (const item of bundleItems) {
      const stock = stockMap[item.product_id];
      if (!stock || stock.quantity < item.quantity)
        outOfStock.push({ product_id: item.product_id, product_name: item.product_name, available: stock?.quantity ?? 0, required: item.quantity });
    }
    if (outOfStock.length > 0) return { outOfStock, orderIds: [] };

    const windowId = slot.id
      ? await deliverySlots.claimSlot(tx, { reservationId: slot.id, buyerId: req.user.id, farmerId: bundle.farmer_id })
      : null;
    const createdOrderIds = [];
    for (const item of bundleItems) {
      await tx.query('UPDATE products SET quantity = quantity - $1 WHERE id = $2', [item.quantity, item.product_id]);
    }
    for (const item of bundleItems) {
      const itemPrice = (item.product_price * item.quantity) / individualTotal * bundle.price;
      const { rows: orderRows } = await tx.query(
        `INSERT INTO orders (buyer_id, product_id, quantity, total_price, status, address_id, bundle_id, fulfillment_method, delivery_window_id, delivery_reservation_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [req.user.id, item.product_id, item.quantity, itemPrice, 'pending', address_id || null, bundle_id, fulfillmentMethod, windowId, slot.id]
      );
      createdOrderIds.push(orderRows[0].id);
    }
    return { outOfStock: [], orderIds: createdOrderIds };
  };

  try {
    const result = await runBundleTransaction(executeBundleTransaction);
    orderIds = result.orderIds;
    const { outOfStock } = result;
    if (outOfStock.length > 0) {
      if (couponUseId != null) await releaseCoupon(appliedCoupon.id, req.user.id, couponUseId);
      await deliverySlots.settleSlotSafely(slot.id, { keepHold: slot.explicit });
      return res.status(409).json({ success: false, code: 'insufficient_stock', outOfStock });
    }
  } catch (e) {
    // runBundleTransaction has already rolled back.
    if (couponUseId != null) await releaseCoupon(appliedCoupon.id, req.user.id, couponUseId);
    await deliverySlots.settleSlotSafely(slot.id, { keepHold: slot.explicit });
    if (e.slotError) return err(res, e.status, e.message, e.code);
    return err(res, 400, e.message || 'Failed to process bundle order', 'bundle_order_failed');
  }

  let paymentSubmitted = false;
  try {
    const txHash = await sendPayment({
      senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
      receiverPublicKey: bundle.farmer_wallet,
      amount: totalPrice,
      memo: `Bundle#${bundle_id}`,
    });
    paymentSubmitted = true;
    for (const orderId of orderIds) {
      await db.query('UPDATE orders SET status = $1, stellar_tx_hash = $2 WHERE id = $3', ['paid', txHash, orderId]);
    }
    await deliverySlots.settleSlotSafely(slot.id);
    const savings = parseFloat((individualTotal - totalPrice).toFixed(7));
    const responseData = {
      success: true,
      orderIds,
      bundleId: bundle_id,
      status: 'paid',
      txHash,
      totalPrice,
      bundlePrice: bundle.price,
      individualTotal,
      savings: savings > 0 ? savings : undefined,
      discount: discount > 0 ? discount : undefined,
      coupon: appliedCoupon ? { code: appliedCoupon.code, discount_type: appliedCoupon.discount_type } : undefined,
    };
    if (idempotencyKey) await cacheResponse(idempotencyKey, { ...responseData, _status: 200 }, undefined, req.user.id);

    // Send bundle receipt email (non-fatal)
    const { sendBundleReceiptEmail } = require('../utils/mailer');
    sendBundleReceiptEmail({ buyer, bundle, items: bundleItems, totalPrice, discount, txHash })
      .catch(() => {});

    return res.json(responseData);
  } catch (e) {
    if (couponUseId != null && !paymentSubmitted)
      await releaseCoupon(appliedCoupon.id, req.user.id, couponUseId);
    await runBundleTransaction(async (tx) => {
      for (const orderId of orderIds) {
        await tx.query('UPDATE orders SET status = $1 WHERE id = $2', ['failed', orderId]);
      }
      for (const item of bundleItems) {
        await tx.query('UPDATE products SET quantity = quantity + $1 WHERE id = $2', [item.quantity, item.product_id]);
      }
    });
    await deliverySlots.settleSlotSafely(slot.id, { keepHold: slot.explicit });
    const errorData = { success: false, message: 'Payment failed: ' + e.message, code: 'payment_failed', orderIds };
    if (idempotencyKey) await cacheResponse(idempotencyKey, { ...errorData, _status: 402 }, undefined, req.user.id);
    return res.status(402).json(errorData);
  }
}

/**
 * @swagger
 * /api/orders:
 *   post:
 *     summary: Place and pay for an order (buyer only)
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 */
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

router.post('/', auth, requireEmailVerified, orderRateLimit, validate.order, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Only buyers can place orders', 'forbidden');

  const { product_id, variant_id, quantity, address_id, coupon_code, use_soroban_escrow, custom_price, weight, source_asset, bundle_id, source_asset_code, source_asset_issuer, max_source_amount, fulfillment_method, substitution_policy, substitution_product_id, delivery_window_id, reservation_id, checkout_group_id } = req.body;
  let fulfillmentMethod = req.body.fulfillment_method || 'delivery';
  if (!['pickup', 'delivery'].includes(fulfillmentMethod)) return err(res, 400, 'fulfillment_method must be pickup or delivery', 'validation_error');
  const substitutionPolicy = req.body.substitution_policy || 'none';
  if (!['none', 'contact', 'approved'].includes(substitutionPolicy)) return err(res, 400, 'Invalid substitution policy', 'validation_error');

  // Resolve path-payment asset from flat fields (preferred) or legacy nested object
  const _sourceAssetCode = source_asset_code || (source_asset && source_asset.code);
  const _sourceAssetIssuer = source_asset_issuer || (source_asset && source_asset.issuer);
  const idempotencyKey = req.headers['x-idempotency-key'];

  if (!idempotencyKey || !UUID_V4_RE.test(idempotencyKey)) {
    return err(res, 400, 'X-Idempotency-Key header must be a valid UUID v4', 'invalid_idempotency_key');
  }

  try {
    const claim = await claimIdempotencyKey(req.user.id, idempotencyKey);
    if (claim.status === 'cached') {
      const cached = claim.response;
      return res.status(cached._status || (cached.success ? 201 : 402)).json(cached);
    }
    if (claim.status === 'in_progress') {
      return err(res, 409, 'An order with this idempotency key is still processing', 'idempotency_in_progress');
    }
    res.once('finish', () => {
      releaseIdempotencyKey(idempotencyKey, req.user.id).catch((error) => {
        logger.error('[orders] Failed to release pending idempotency key', { error: error.message });
      });
    });
  } catch (e) {
    logger.error('[orders] idempotency cache error', { error: e.message });
    return res.status(503).json({ success: false, error: 'Service temporarily unavailable', code: 'idempotency_unavailable' });
  }

  if (address_id) {
    const { rows: addrRows } = await db.query('SELECT * FROM addresses WHERE id = $1 AND user_id = $2', [address_id, req.user.id]);
    if (!addrRows[0]) return err(res, 400, 'Invalid address_id', 'validation_error');
  }

  if (bundle_id) {
    return await handleBundleOrder(req, res, bundle_id, address_id, coupon_code, use_soroban_escrow, idempotencyKey);
  }

  const { rows: prodRows } = await db.query(
    `SELECT p.*, u.stellar_public_key as farmer_wallet, u.id as farmer_id, u.location as farm_location,
            ${deliverySlots.openWindowExistsSql('p.farmer_id', '$2')} AS delivery_window_required
     FROM products p JOIN users u ON p.farmer_id = u.id WHERE p.id = $1`,
    [product_id, new Date().toISOString()]
  );
  const product = prodRows[0];
  if (!product) return err(res, 404, 'Product not found', 'not_found');
  const { rows: settingsRows } = await db.query('SELECT * FROM farmer_fulfillment_settings WHERE farmer_id = $1', [product.farmer_id]);
  const settings = settingsRows[0] || { pickup_enabled: false, delivery_enabled: true, delivery_fee: 0 };
  const pickupEnabled = settings.pickup_enabled === true || settings.pickup_enabled === 1;
  const deliveryEnabled = settings.delivery_enabled !== false && settings.delivery_enabled !== 0;
  if (!req.body.fulfillment_method && !deliveryEnabled && pickupEnabled) fulfillmentMethod = 'pickup';
  if (fulfillmentMethod === 'pickup' && !pickupEnabled) return err(res, 409, 'This farmer does not offer pickup', 'fulfillment_unavailable');
  if (fulfillmentMethod === 'delivery' && !deliveryEnabled) return err(res, 409, 'This farmer does not offer delivery', 'fulfillment_unavailable');
  const deliveryFee = fulfillmentMethod === 'delivery' ? Number(settings.delivery_fee || 0) : 0;
  if (substitutionPolicy === 'approved') {
    if (!substitution_product_id) return err(res, 400, 'Choose the approved replacement product', 'replacement_required');
    const { rows: replacements } = await db.query('SELECT id FROM products WHERE id = $1 AND farmer_id = $2 AND active = true', [substitution_product_id, product.farmer_id]);
    if (!replacements.length) return err(res, 400, 'Replacement must be an active product from this farmer', 'invalid_replacement');
  } else if (substitution_product_id) {
    return err(res, 400, 'A replacement product is only valid with the approved policy', 'invalid_replacement');
  }
  const slotRequest = await checkSlotRequest(req.body, fulfillmentMethod, product);
  if (slotRequest.error) return err(res, slotRequest.status, slotRequest.error, slotRequest.code);
  let selectedVariant = null;
  if (variant_id) {
    const { rows: variantRows } = await db.query('SELECT * FROM product_variants WHERE id = $1 AND product_id = $2 AND active = true', [variant_id, product_id]);
    selectedVariant = variantRows[0];
    if (!selectedVariant) return err(res, 404, 'Product variant not found or inactive', 'variant_unavailable');
    product.price = Number(selectedVariant.price);
    product.quantity = Number(selectedVariant.quantity);
    product.unit = selectedVariant.unit;
  } else {
    const { rows: variantRows } = await db.query('SELECT id FROM product_variants WHERE product_id = $1 AND active = true LIMIT 1', [product_id]);
    if (variantRows.length) return err(res, 400, 'Choose a product variant before ordering', 'variant_required');
  }
  if (reservation_id && selectedVariant) return err(res, 400, 'Cart reservations do not support product variants', 'variant_reservation_unsupported');
  if (String(product.farmer_id) === String(req.user.id))
    return err(res, 403, 'You cannot order your own product', 'self_purchase_not_allowed');
  if (product.active === false || product.active === 0)
    return err(res, 404, 'Product is not active', 'product_unavailable');

  const now = Date.now();
  if (product.best_before && String(product.best_before).slice(0, 10) < new Date(now).toISOString().slice(0, 10))
    return err(res, 410, 'Product has expired', 'product_expired');
  if (product.available_from) {
    const availableFrom = new Date(product.available_from).getTime();
    if (Number.isNaN(availableFrom))
      return err(res, 409, 'Product availability schedule is invalid', 'invalid_product_schedule');
    // A pre-order listing is orderable before its window opens.
    if (availableFrom > now && !isPreorder(product))
      return err(res, 422, 'Product is not available yet', 'product_not_yet_available');
  }
  if (product.available_until) {
    const availableUntil = new Date(product.available_until).getTime();
    if (Number.isNaN(availableUntil))
      return err(res, 409, 'Product availability schedule is invalid', 'invalid_product_schedule');
    if (availableUntil < now)
      return err(res, 410, 'Product availability period has ended', 'product_unavailable');
  }
  if (!reservation_id && Number(product.quantity) < quantity)
    return err(res, 409, 'Insufficient stock for this product', 'out_of_stock');

  // Flash sale timing — server time is the source of truth
  if (product.flash_sale_price && product.flash_sale_ends_at) {
    const now = Date.now();
    if (product.flash_sale_starts_at && new Date(product.flash_sale_starts_at).getTime() > now)
      return err(res, 422, 'Flash sale has not started yet', 'flash_sale_not_started');
    if (new Date(product.flash_sale_ends_at).getTime() <= now)
      return err(res, 422, 'Flash sale has ended', 'flash_sale_ended');
  }

  const { rows: buyerRows } = await db.query('SELECT * FROM users WHERE id = $1', [req.user.id]);
  const buyer = buyerRows[0];

  const clientIp = req.ip || req.socket?.remoteAddress || '';
  const skipGeofence = req.user.role === 'admin' && req.body.skip_geofence === true;

  if (!skipGeofence) {
    // Country-code geo-fence check
    const { allowed: geoAllowed } = await checkGeoFence(product, buyer, clientIp);
    if (!geoAllowed) return err(res, 403, 'Not available in your region', 'region_restricted');

    // Block order if product has allowed_regions but buyer provides no coordinates
    const { delivery_lat, delivery_lng } = req.body;
    let allowedRegions = [];
    try { allowedRegions = product.allowed_regions ? JSON.parse(product.allowed_regions) : []; } catch { allowedRegions = []; }
    if (Array.isArray(allowedRegions) && allowedRegions.length > 0 && delivery_lat == null && delivery_lng == null) {
      return err(res, 403, 'Location coordinates are required to order this product. Please enable location services.', 'geofence_required');
    }

    // Coordinate-based geo-fence check
    const coordFence = checkCoordinateGeoFence(product, delivery_lat, delivery_lng);
    if (!coordFence.allowed)
      return err(res, 403, 'Delivery location is outside the permitted area for this product', coordFence.reason || 'outside_delivery_area');
  }

  const parsedWeight = weight != null ? parseFloat(weight) : null;
  if (product.pricing_type === 'weight') {
    if (!parsedWeight || isNaN(parsedWeight) || parsedWeight <= 0)
      return err(res, 400, 'weight is required for weight-based products', 'validation_error');
    if (parsedWeight < product.min_weight)
      return err(res, 400, `weight must be at least ${product.min_weight} ${product.unit}`, 'validation_error');
    if (parsedWeight > product.max_weight)
      return err(res, 400, `weight cannot exceed ${product.max_weight} ${product.unit}`, 'validation_error');
  }

  const moq = product.min_order_quantity || 1;
  if (quantity < moq) return err(res, 400, `Minimum order is ${moq} units`, 'below_moq');

  // Determine unit price based on pricing model
  let unitPrice;
  if (product.pricing_model === 'pwyw') {
    if (custom_price == null || custom_price < product.min_price)
      return err(res, 422, `Offered price is below the minimum of ${product.min_price} XLM`, 'below_min_price');
    unitPrice = parseFloat(custom_price);
  } else if (product.pricing_model === 'donation') {
    if (!custom_price || custom_price <= 0)
      return err(res, 400, 'Donation amount must be positive', 'validation_error');
    unitPrice = parseFloat(custom_price);
  } else {
    unitPrice = await getEffectiveUnitPrice(product, product_id, quantity);
  }

  const subtotal = product.pricing_type === 'weight'
    ? unitPrice * parsedWeight
    : unitPrice * quantity;

  // Coupon discount
  let discount = 0;
  let appliedCoupon = null;
  if (coupon_code) {
    const { rows: cRows } = await db.query(
      `SELECT * FROM coupons WHERE code = $1 AND farmer_id = $2 AND (expires_at IS NULL OR expires_at > ${couponNowExpression(db)}) AND (max_uses IS NULL OR used_count < max_uses)`,
      [coupon_code.trim().toUpperCase(), product.farmer_id]
    );
    if (!cRows[0]) return err(res, 400, 'Invalid or expired coupon', 'invalid_coupon');
    appliedCoupon = cRows[0];
    if (appliedCoupon.max_uses_per_user != null) {
      const { rows: useRows } = await db.query(
        'SELECT COUNT(*) as cnt FROM coupon_uses WHERE coupon_id = $1 AND user_id = $2',
        [appliedCoupon.id, req.user.id]
      );
      if (parseInt(useRows[0].cnt, 10) >= appliedCoupon.max_uses_per_user)
        return err(res, 409, 'Coupon already used', 'coupon_already_used');
    }
    discount = appliedCoupon.discount_type === 'percent'
      ? parseFloat((subtotal * appliedCoupon.discount_value / 100).toFixed(7))
      : Math.min(parseFloat(appliedCoupon.discount_value), subtotal);
  }

  // Bundle discount (multi-product from same farmer)
  let bundleDiscount = 0;
  let appliedBundleDiscount = null;
  try {
    const { rows: pendingItems } = await db.query(
      `SELECT COUNT(DISTINCT product_id) as cnt FROM orders
       WHERE buyer_id = $1
         AND status IN ('paid', 'processing', 'shipped', 'delivered')
         AND product_id <> $3
         AND product_id IN (SELECT id FROM products WHERE farmer_id = $2)`,
      [req.user.id, product.farmer_id, product_id]
    );
    const distinctProducts = parseInt(pendingItems[0]?.cnt || 0, 10) + 1;
    if (distinctProducts >= 2) {
      const { rows: tiers } = await db.query(
        `SELECT * FROM bundle_discounts WHERE farmer_id = $1 AND min_products <= $2
         ORDER BY min_products DESC LIMIT 1`,
        [product.farmer_id, distinctProducts]
      );
      if (tiers[0]) {
        appliedBundleDiscount = tiers[0];
        bundleDiscount = parseFloat(((subtotal - discount) * tiers[0].discount_percent / 100).toFixed(7));
      }
    }
  } catch (error) {
    logger.warn('[orders] Bundle discount lookup failed', { error: error.message });
  }

  const totalPrice = parseFloat((subtotal - discount - bundleDiscount + deliveryFee).toFixed(7));
  if (totalPrice <= 0)
    return err(res, 422, 'Coupon discount must leave a positive order total', 'zero_order_total');
  // The buyer confirmed a quote; refuse if the real total has moved since.
  if (req.body.expected_total != null && Math.abs(parseFloat(req.body.expected_total) - totalPrice) > 1e-7) {
    return res.status(409).json({ success: false, code: 'quote_changed', message: 'The order total changed. Review the new total and confirm again.', total: totalPrice });
  }

  const usePathPayment = !!(_sourceAssetCode && _sourceAssetCode !== 'XLM');

  // Path payment pre-flight — verify the DEX path and compute sendMax BEFORE creating the
  // order so that the order is never persisted when no valid path exists.
  let pathSendMax = null;
  if (usePathPayment) {
    const slippagePct = parseFloat(process.env.PATH_PAYMENT_SLIPPAGE_PCT ?? '0.5');
    let estimate;
    try {
      estimate = await getPathPaymentEstimate({
        sourceAssetCode: _sourceAssetCode,
        sourceAssetIssuer: _sourceAssetIssuer,
        destAmount: totalPrice,
      });
    } catch {
      return res.status(402).json({ success: false, code: 'no_payment_path', message: 'No payment path found' });
    }
    const slippageAdjusted = getPathPaymentSendMax(estimate.sourceAmount, slippagePct);
    if (max_source_amount != null && parseFloat(max_source_amount) < estimate.sourceAmount) {
      return res.status(402).json({ success: false, code: 'no_payment_path', message: 'max_source_amount is below the current path rate' });
    }
    pathSendMax = max_source_amount != null
      ? parseFloat(parseFloat(max_source_amount).toFixed(7))
      : slippageAdjusted;
  } else {
    // Standard XLM balance check (skipped for path payments)
    const balance = await getBalance(buyer.stellar_public_key);
    if (balance < totalPrice + 0.00001)
      return res.status(402).json({ success: false, message: 'Insufficient XLM balance', code: 'insufficient_balance' });
  }

  let reservedRows = [];
  // A listing supplied by harvest batches can only sell what its batches hold.
  if (product.batch_tracked) {
    const batchSupply = await batchAllocations.listingSummary(product_id);
    if (batchSupply.hasAllocations && quantity > batchSupply.sellable) {
      return err(res, 409, `Only ${batchSupply.sellable} unit(s) are available from the harvest batches for this listing`, 'batch_stock_exceeded');
    }
  }

  let slot;
  try {
    slot = await acquireSlot(req.body, req.user.id, product.farmer_id);
  } catch (e) {
    if (!e.slotError) throw e;
    return err(res, e.status, e.message, e.code);
  }
  // Call after the order's own status has been written: the slot follows the order.
  const releaseReservedWindow = () => deliverySlots.settleSlotSafely(slot.id, { keepHold: slot.explicit });

  if (reservation_id) {
    const reservationExpiryPredicate = db.isPostgres ? 'expires_at > CURRENT_TIMESTAMP' : "datetime(expires_at) > CURRENT_TIMESTAMP";
    const { rows: holdRows } = await db.query(
      `SELECT id FROM inventory_reservations WHERE id = $1 AND buyer_id = $2 AND ${reservationExpiryPredicate}`,
      [reservation_id, req.user.id]
    );
    if (!holdRows.length) {
      await releaseReservedWindow();
      return err(res, 409, 'Inventory reservation expired or is unavailable', 'reservation_expired');
    }
    const { rows: consumedRows } = await db.query(
      `UPDATE inventory_reservation_items SET status = 'consumed'
       WHERE reservation_id = $1 AND product_id = $2 AND quantity = $3 AND status = 'active'
       RETURNING product_id`,
      [reservation_id, product_id, quantity]
    );
    if (!consumedRows.length) {
      await releaseReservedWindow();
      return err(res, 409, 'Reservation does not include this product and quantity', 'reservation_mismatch');
    }
  } else {
    const stockResult = selectedVariant
      ? await db.query(
        `UPDATE product_variants SET quantity = quantity - $1
         WHERE id = $2 AND quantity >= $1 AND active = true RETURNING quantity`,
        [quantity, selectedVariant.id]
      )
      : await db.query(
        `UPDATE products SET quantity = quantity - $1
         WHERE id = $2 AND quantity >= $1 AND active = true
           AND (available_from IS NULL OR is_preorder = true OR available_from <= CURRENT_TIMESTAMP)
           AND (available_until IS NULL OR available_until >= CURRENT_TIMESTAMP)
           AND (best_before IS NULL OR best_before >= CURRENT_DATE)
         RETURNING quantity`, [quantity, product_id]
      );
    const { rows: stockRows, rowCount: stockReserved } = stockResult;
    reservedRows = stockRows;
    if (!stockReserved) {
      await releaseReservedWindow();
      return err(res, 409, 'Insufficient stock or product no longer available', 'out_of_stock');
    }
    if (reservedRows[0] && !selectedVariant) broadcastStockUpdate(product_id, reservedRows[0].quantity);
  }

  if (product.batch_tracked) {
    try {
      await batchAllocations.consume(product_id, quantity);
    } catch (e) {
      logger.error('[orders] Failed to record batch allocation sale', { productId: product_id, error: e.message });
    }
  }

  const restoreReservedStock = async () => {
    if (selectedVariant) {
      await db.query('UPDATE product_variants SET quantity = quantity + $1 WHERE id = $2', [quantity, selectedVariant.id]);
      if (product.batch_tracked) {
        try {
          await batchAllocations.restore(product_id, quantity);
        } catch (e) {
          logger.error('[orders] Failed to restore batch allocation', { productId: product_id, error: e.message });
        }
      }
    } else {
      await restoreProductStock(product_id, quantity, !!product.batch_tracked);
    }
    await releaseReservedWindow();
  };

  // Snapshot the current, explainable carbon estimate at purchase time.
  let carbonEstimate = null;
  try {
    const carbonInputs = await getCarbonInputsForProduct(db, product.farmer_id, product_id);
    let distanceKm = null;
    const farmMatch = product.farm_location
      ? String(product.farm_location).match(/(-?\d+\.?\d*),\s*(-?\d+\.?\d*)/)
      : null;
    const deliveryLat = parseFloat(req.body.delivery_lat);
    const deliveryLng = parseFloat(req.body.delivery_lng);
    if (farmMatch && Number.isFinite(deliveryLat) && Number.isFinite(deliveryLng)) {
      const measured = calculateDistance(
        deliveryLat,
        deliveryLng,
        parseFloat(farmMatch[1]),
        parseFloat(farmMatch[2]),
      );
      if (Number.isFinite(measured)) distanceKm = measured;
    }
    carbonEstimate = explainCarbonFootprint(product, quantity, distanceKm, { carbonInputs });
  } catch (error) {
    logger.warn('[orders] Carbon estimate failed (non-fatal)', { error: error.message, productId: product_id });
  }
  const carbonSnapshot = carbonEstimate
    ? {
      kg: carbonEstimate.carbonKg,
      version: carbonEstimate.methodology.version,
      inputs: JSON.stringify({
        inputs: carbonEstimate.inputs,
        missingInputs: carbonEstimate.missingInputs,
        supermarketCarbonKg: carbonEstimate.supermarketCarbonKg,
        savingsPercent: carbonEstimate.savingsPercent,
        factorSource: carbonEstimate.factorSource,
      }),
    }
    : null;

  let orderRows;
  try {
    const insertOrder = (q, windowId) => q.query(
      `INSERT INTO orders (buyer_id, product_id, quantity, total_price, custom_price, status, address_id, product_variant_id, variant_name_snapshot, variant_unit_price, checkout_group_id, fulfillment_method, delivery_fee, delivery_window_id, substitution_policy, substitution_product_id, delivery_reservation_id, carbon_estimate_kg, carbon_methodology_version, carbon_estimate_inputs, carbon_estimated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
      [req.user.id, product_id, quantity, totalPrice, custom_price || null, 'pending', address_id || null, selectedVariant?.id || null, selectedVariant?.name || null, selectedVariant?.price || null, checkout_group_id || null, fulfillmentMethod, deliveryFee, windowId, substitutionPolicy, substitution_product_id || null, slot.id, carbonSnapshot?.kg ?? null, carbonSnapshot?.version ?? null, carbonSnapshot?.inputs ?? null, carbonSnapshot ? new Date().toISOString() : null]
    );
    ({ rows: orderRows } = slot.id
      ? await db.withTransaction(async (tx) => insertOrder(tx, await deliverySlots.claimSlot(tx, {
        reservationId: slot.id, buyerId: req.user.id, farmerId: product.farmer_id,
      })))
      : await insertOrder(db, null));
  } catch (error) {
    try {
      await restoreReservedStock();
    } catch (restoreError) {
      logger.error('[orders] Failed to restore stock after order insert failure', {
        productId: product_id,
        error: restoreError.message,
      });
    }
    if (error.slotError) return err(res, error.status, error.message, error.code);
    logger.error('[orders] Failed to create order after stock reservation', { error: error.message });
    return err(res, 500, 'Unable to create order', 'order_creation_failed');
  }
  const orderId = orderRows[0].id;

  // SEP-0007 wallet flow — return payment link without processing
  if (req.body.payment_method === 'sep7') {
    const memo = `order:${orderId}`;
    try {
      await db.query('UPDATE orders SET stellar_memo = $1 WHERE id = $2', [memo, orderId]);
    } catch (error) {
      await db.query('UPDATE orders SET status = $1 WHERE id = $2', ['failed', orderId]);
      try {
        await restoreReservedStock();
      } catch (restoreError) {
        logger.error('[orders] Failed to restore stock after SEP-0007 setup failure', {
          productId: product_id,
          error: restoreError.message,
        });
      }
      logger.error('[orders] Failed to persist SEP-0007 payment memo', { error: error.message });
      return err(res, 500, 'Unable to create payment link', 'payment_link_creation_failed');
    }
    if (appliedCoupon) {
      await db.query('UPDATE coupons SET used_count = used_count + 1 WHERE id = $1', [appliedCoupon.id]);
      await db.query('INSERT INTO coupon_uses (coupon_id, user_id) VALUES ($1, $2)', [appliedCoupon.id, req.user.id]);
    }
    const paymentLink = generatePaymentLink({
      destination: product.farmer_wallet,
      amount: String(totalPrice),
      assetCode: 'XLM',
      assetIssuer: '',
      memo,
    });
    const responseData = {
      success: true,
      orderId,
      status: 'pending',
      totalPrice,
      paymentLink,
      message: 'Order created for SEP-0007 payment',
    };
    if (idempotencyKey) await cacheResponse(idempotencyKey, { ...responseData, _status: 200 });
    return res.json(responseData);
  }

  let couponUseId = null;
  if (appliedCoupon) {
    couponUseId = await reserveCoupon(appliedCoupon.id, req.user.id);
    if (couponUseId == null) {
      await db.query('UPDATE orders SET status = $1 WHERE id = $2', ['failed', orderId]);
      await restoreProductStock(product_id, quantity);
      await releaseReservedWindow();
      return err(res, 409, 'Coupon usage limit reached', 'coupon_exhausted');
    }
  }

  // Payment processing
  let paymentSubmitted = false;
  try {
    let txHash;
    let balanceId = null;

    if (use_soroban_escrow) {
      const timeoutDays = parseInt(process.env.SOROBAN_ESCROW_TIMEOUT_DAYS || '14', 10);
      const timeoutUnix = Math.floor(Date.now() / 1000) + timeoutDays * 24 * 60 * 60;

      // #860: Look up cooperative membership and royalty rate for the farmer.
      let cooperativeAddress = null;
      let cooperativeRoyaltyBps = 0;
      try {
        const { rows: coopRows } = await db.query(
          `SELECT c.stellar_public_key, c.royalty_bps
           FROM cooperatives c
           JOIN cooperative_members cm ON cm.cooperative_id = c.id
           WHERE cm.user_id = $1
           ORDER BY c.created_at DESC
           LIMIT 1`,
          [product.farmer_id]
        );
        if (coopRows[0] && coopRows[0].stellar_public_key) {
          cooperativeAddress = coopRows[0].stellar_public_key;
          cooperativeRoyaltyBps = coopRows[0].royalty_bps || 0;
        }
      } catch (coopErr) {
        logger.warn('[orders] cooperative lookup failed (non-fatal):', { error: coopErr.message });
      }

      const result = await invokeEscrowContract({
        action: 'deposit',
        senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
        orderId,
        buyerPublicKey: buyer.stellar_public_key,
        farmerPublicKey: product.farmer_wallet,
        amount: totalPrice,
        timeoutUnix,
        userId: req.user.id,
        cooperativeAddress,
        cooperativeRoyaltyBps,
        releaseAfterUnix: product.is_preorder && product.preorder_delivery_date
          ? parsePreorderUnlockUnix(product.preorder_delivery_date) || 0
          : 0,
      });
      txHash = result.txHash;
      paymentSubmitted = true;
      balanceId = `soroban:${orderId}`;
      await db.query(
        'UPDATE orders SET status = $1, stellar_tx_hash = $2, escrow_balance_id = $3, escrow_status = $4 WHERE id = $5',
        ['paid', txHash, balanceId, 'funded', orderId]
      );
    } else if (product.is_preorder && product.preorder_delivery_date) {
      const unlockAtUnix = parsePreorderUnlockUnix(product.preorder_delivery_date);
      if (!unlockAtUnix) throw new Error('Invalid pre-order delivery date on product');
      const hold = await createPreorderClaimableBalance({
        senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
        farmerPublicKey: product.farmer_wallet,
        amount: totalPrice,
        unlockAtUnix,
      });
      txHash = hold.txHash;
      paymentSubmitted = true;
      balanceId = hold.balanceId;
      await db.query(
        'UPDATE orders SET status = $1, stellar_tx_hash = $2, escrow_balance_id = $3, escrow_status = $4 WHERE id = $5',
        ['paid', txHash, balanceId, 'funded', orderId]
      );
    } else if (usePathPayment) {
      txHash = await pathPayment({
        senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
        sourceAssetCode: _sourceAssetCode,
        sourceAssetIssuer: _sourceAssetIssuer,
        sendMax: pathSendMax,
        receiverPublicKey: product.farmer_wallet,
        destAmount: totalPrice,
        memo: `Order#${orderId}`,
      });
      paymentSubmitted = true;
      await db.query('UPDATE orders SET status = $1, stellar_tx_hash = $2 WHERE id = $3', ['paid', txHash, orderId]);
    } else {
      txHash = await sendPayment({
        senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
        receiverPublicKey: product.farmer_wallet,
        amount: totalPrice,
        memo: `Order#${orderId}`,
      });
      paymentSubmitted = true;
      await db.query('UPDATE orders SET status = $1, stellar_tx_hash = $2 WHERE id = $3', ['paid', txHash, orderId]);
    }

    await deliverySlots.settleSlotSafely(slot.id);

    const { rows: farmerRows } = await db.query(
      'SELECT id, name, email, stellar_public_key FROM users WHERE id = $1',
      [product.farmer_id]
    );
    const farmer = farmerRows[0];

    // One-time referral bonus
    if (buyer.referred_by && buyer.referral_bonus_sent === 0) {
      const { rows: refPeek } = await db.query('SELECT stellar_public_key FROM users WHERE id = $1', [buyer.referred_by]);
      const treasurySecret = process.env.MARKETPLACE_TREASURY_SECRET;
      if (refPeek[0] && treasurySecret) {
        try {
          await sendPayment({ senderSecret: treasurySecret, receiverPublicKey: refPeek[0].stellar_public_key, amount: 1.0, memo: `Referral Bonus: ${buyer.name}`.slice(0, 28) });
          await db.query('UPDATE users SET referral_bonus_sent = 1 WHERE id = $1', [buyer.id]);
        } catch (bonusErr) {
          logger.error('[Referral] Failed to send bonus:', { error: bonusErr.message });
        }
      }
    }

    Promise.resolve(
      sendOrderEmails({ order: { id: orderId, quantity, total_price: totalPrice, stellar_tx_hash: txHash }, product, buyer, farmer })
    ).catch((mailErr) => logger.error('Email notification failed:', { error: mailErr.message }));

    if (farmer) {
      Promise.resolve(
        sendPushToUser(farmer.id, { title: 'New order received', body: `${buyer.name} ordered ${quantity} ${product.unit || 'unit'} of ${product.name}`, url: '/dashboard' })
      ).catch((pushErr) => logger.error('Push notification failed:', { error: pushErr.message }));
    }

    const { rows: updRows } = await db.query(
      'SELECT quantity, low_stock_threshold, low_stock_alerted FROM products WHERE id = $1',
      [product_id]
    );
    const updated = updRows[0];
    if (updated && updated.low_stock_threshold > 0 && updated.quantity <= updated.low_stock_threshold && !updated.low_stock_alerted) {
      await db.query('UPDATE products SET low_stock_alerted = 1 WHERE id = $1', [product_id]);
      Promise.resolve(sendLowStockAlert({ product: { ...product, quantity: updated.quantity }, farmer }))
        .catch((e) => logger.error('Low-stock alert failed:', { error: e.message }));
    }
    const rewardAmount = Math.floor(totalPrice);
    if (rewardAmount > 0 && buyer.stellar_public_key) {
      try {
        Promise.resolve(mintRewardTokens(buyer.stellar_public_key, rewardAmount))
          .catch((e) => logger.warn('[Rewards] Mint failed (non-fatal):', { error: e.message }));
      } catch (e) {
        logger.warn('[Rewards] Mint failed (non-fatal):', { error: e.message });
      }
    }

    const feeInfo = getPlatformFeeInfo(totalPrice);
    const responseData = {
      success: true,
      orderId,
      status: 'paid',
      txHash,
      totalPrice,
      quantity,
      sorobanEscrow: !!use_soroban_escrow,
      discount: discount > 0 ? discount : undefined,
      bundleDiscount: bundleDiscount > 0 ? { amount: bundleDiscount, percent: appliedBundleDiscount.discount_percent, minProducts: appliedBundleDiscount.min_products } : undefined,
      fee: feeInfo.feeAmount > 0 ? { percent: feeInfo.feePercent, amount: feeInfo.feeAmount, farmerAmount: feeInfo.farmerAmount } : undefined,
      preorder: !!product.is_preorder,
      preorderDeliveryDate: product.preorder_delivery_date || null,
      claimableBalanceId: balanceId,
      sourceAsset: usePathPayment ? _sourceAssetCode : 'XLM',
    };
    if (idempotencyKey) await cacheResponse(idempotencyKey, { ...responseData, _status: 201 }, undefined, req.user.id);
    return res.status(201).json(responseData);
  } catch (e) {
    if (couponUseId != null && !paymentSubmitted)
      await releaseCoupon(appliedCoupon.id, req.user.id, couponUseId);
    if (usePathPayment) {
      // Path payment orders must not be persisted on failure — delete the pending row
      await db.query('DELETE FROM orders WHERE id = $1', [orderId]);
      await restoreReservedStock();
      return res.status(402).json({ success: false, code: 'no_payment_path', message: e.message || 'Path payment could not be completed' });
    }
    await db.query('UPDATE orders SET status = $1 WHERE id = $2', ['failed', orderId]);
    await restoreReservedStock();

    if (e.code === 'account_not_found') {
      return res.status(402).json({ success: false, message: 'Please fund your wallet before purchasing', code: 'unfunded_account', orderId });
    }

    const errorData = { success: false, message: 'Payment failed: ' + e.message, code: 'payment_failed', orderId };
    if (idempotencyKey) await cacheResponse(idempotencyKey, { ...errorData, _status: 402 }, undefined, req.user.id);
    return res.status(402).json(errorData);
  }
});

// GET /api/orders
router.get('/', auth, async (req, res) => {
  const { status } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const conditions = ['o.buyer_id = $1'];
  const params = [req.user.id];
  if (status) { conditions.push(`o.status = $${params.length + 1}`); params.push(status); }

  const where = `WHERE ${conditions.join(' AND ')}`;
  const { rows: countRows } = await db.query(`SELECT COUNT(*) as count FROM orders o ${where}`, params);
  const total = parseInt(countRows[0].count, 10);

  const { rows: data } = await db.query(
    `SELECT o.*, p.name as product_name, p.unit, p.is_preorder, p.preorder_delivery_date, u.name as farmer_name,
            hb.batch_code as harvest_batch_code, hb.harvest_date as harvest_batch_date, hb.notes as harvest_batch_notes,
            a.label as address_label, a.street as address_street, a.city as address_city,
            a.country as address_country, a.postal_code as address_postal_code,
            rr.status as return_status, rr.reason as return_reason, rr.reject_reason, rr.refund_tx_hash,
            dw.starts_at as delivery_window_starts_at, dw.ends_at as delivery_window_ends_at,
            dw.timezone as delivery_window_timezone, dsr.status as delivery_slot_status,
            sp.name as substitution_product_name
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN users u ON p.farmer_id = u.id
     LEFT JOIN harvest_batches hb ON hb.id = p.batch_id
     LEFT JOIN addresses a ON o.address_id = a.id
     LEFT JOIN return_requests rr ON rr.order_id = o.id
     LEFT JOIN delivery_windows dw ON dw.id = o.delivery_window_id
     LEFT JOIN delivery_slot_reservations dsr ON dsr.id = o.delivery_reservation_id
     LEFT JOIN products sp ON sp.id = o.substitution_product_id
     ${where}
     ORDER BY o.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );

  await Promise.all(data.map(async (o) => {
    if (o.status !== 'paid' || !o.stellar_tx_hash || o.stellar_memo) return;
    const memo = await getMemo(o.stellar_tx_hash);
    if (memo) {
      o.stellar_memo = memo;
      db.query('UPDATE orders SET stellar_memo = $1 WHERE id = $2', [memo, o.id]).catch(() => {});
    }
  }));

  res.json({ success: true, data, total, page, limit, totalPages: Math.ceil(total / limit) });
});

/**
 * @swagger
 * /api/orders/sales:
 *   get:
 *     summary: Get farmer's incoming sales
 *     tags: [Orders]
 */
router.get('/sales', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const offset = (page - 1) * limit;

  const { rows: countRows } = await db.query(
    `SELECT COUNT(*) as count
     FROM orders o
     JOIN products p ON p.id = o.product_id
     WHERE p.farmer_id = $1`,
    [req.user.id]
  );
  const total = parseInt(countRows[0].count, 10);

  const { rows: data } = await db.query(
    `SELECT o.*, p.name as product_name, p.is_preorder, p.preorder_delivery_date, u.name as buyer_name,
            hb.batch_code as harvest_batch_code, hb.harvest_date as harvest_batch_date, hb.notes as harvest_batch_notes,
            a.label as address_label, a.street as address_street, a.city as address_city,
            a.country as address_country, a.postal_code as address_postal_code,
            rr.status as return_status, rr.reason as return_reason, rr.reject_reason, rr.refund_tx_hash,
            dw.starts_at as delivery_window_starts_at, dw.ends_at as delivery_window_ends_at,
            dw.timezone as delivery_window_timezone, dsr.status as delivery_slot_status,
            sp.name as substitution_product_name
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN users u ON o.buyer_id = u.id
     LEFT JOIN harvest_batches hb ON hb.id = p.batch_id
     LEFT JOIN addresses a ON o.address_id = a.id
     LEFT JOIN return_requests rr ON rr.order_id = o.id
     LEFT JOIN delivery_windows dw ON dw.id = o.delivery_window_id
     LEFT JOIN delivery_slot_reservations dsr ON dsr.id = o.delivery_reservation_id
     LEFT JOIN products sp ON sp.id = o.substitution_product_id
     WHERE p.farmer_id = $1
     ORDER BY o.created_at DESC
     LIMIT $2 OFFSET $3`,
    [req.user.id, limit, offset]
  );

  await Promise.all(data.map(async (o) => {
    if (o.status !== 'paid' || !o.stellar_tx_hash || o.stellar_memo) return;
    const memo = await getMemo(o.stellar_tx_hash);
    if (memo) {
      o.stellar_memo = memo;
      db.query('UPDATE orders SET stellar_memo = $1 WHERE id = $2', [memo, o.id]).catch(() => {});
    }
  }));

  res.json({ success: true, data, total, page, limit, totalPages: Math.ceil(total / limit) });
});

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderPackingSlip(order) {
  const generatedAt = new Date().toISOString();
  const reference = `ORD-${String(order.id).padStart(6, '0')}`;
  const notes = order.harvest_batch_notes || order.fulfillment_notes || '';
  const buyerLine = [order.buyer_name, order.address_street, order.address_city,
    order.address_postal_code, order.address_country].filter(Boolean).map(escapeHtml).join(', ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Packing Slip ${escapeHtml(reference)}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; margin: 0; padding: 12mm; font-size: 12pt; }
  h1 { font-size: 18pt; margin: 0 0 4mm; }
  .meta { margin-bottom: 6mm; }
  .meta div { margin-bottom: 1mm; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6mm; }
  th, td { border: 1px solid #000; padding: 2mm 3mm; text-align: left; vertical-align: top; }
  th { font-weight: bold; }
  .notes { border: 1px solid #000; padding: 3mm; white-space: pre-wrap; }
  .notes h2 { font-size: 12pt; margin: 0 0 2mm; }
  @media print {
    body { padding: 0; }
    .no-print { display: none; }
  }
</style>
</head>
<body>
  <h1>Packing Slip</h1>
  <div class="meta">
    <div><strong>Order reference:</strong> ${escapeHtml(reference)}</div>
    <div><strong>Generated:</strong> ${escapeHtml(generatedAt)}</div>
    <div><strong>Ship to:</strong> ${buyerLine || 'N/A'}</div>
  </div>
  <table>
    <thead>
      <tr><th>Product</th><th>Quantity</th><th>Unit</th></tr>
    </thead>
    <tbody>
      <tr>
        <td>${escapeHtml(order.product_name)}</td>
        <td>${escapeHtml(order.quantity)}</td>
        <td>${escapeHtml(order.unit || 'unit')}</td>
      </tr>
    </tbody>
  </table>
  <div class="notes">
    <h2>Fulfillment notes</h2>
    <div>${notes ? escapeHtml(notes) : 'None'}</div>
  </div>
</body>
</html>`;
}

// GET /api/orders/:id/packing-slip
router.get('/:id/packing-slip', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');

  const { rows } = await db.query(
    `SELECT o.id, o.quantity, o.status, o.created_at,
            p.name as product_name, p.unit,
            u.name as buyer_name,
            hb.notes as harvest_batch_notes,
            a.street as address_street, a.city as address_city,
            a.country as address_country, a.postal_code as address_postal_code
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN users u ON o.buyer_id = u.id
     LEFT JOIN harvest_batches hb ON hb.id = p.batch_id
     LEFT JOIN addresses a ON o.address_id = a.id
     WHERE o.id = $1 AND p.farmer_id = $2`,
    [req.params.id, req.user.id]
  );
  const order = rows[0];
  if (!order) return err(res, 404, 'Order not found or not yours', 'not_found');

  const html = renderPackingSlip(order);
  if (req.query.format === 'json') {
    return res.json({
      success: true,
      data: {
        order_reference: `ORD-${String(order.id).padStart(6, '0')}`,
        generated_at: new Date().toISOString(),
        line_items: [{ product: order.product_name, quantity: order.quantity, unit: order.unit || 'unit' }],
        fulfillment_notes: order.harvest_batch_notes || null,
      },
    });
  }

  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('Content-Disposition', `inline; filename="packing-slip-${order.id}.html"`);
  res.send(html);
});

// PATCH /api/orders/:id/status
router.get('/:id/status', auth, async (req, res) => {
  const { rows } = await db.query(
    'SELECT id, status FROM orders WHERE id = $1 AND buyer_id = $2',
    [req.params.id, req.user.id]
  );
  if (!rows[0]) return err(res, 404, 'Order not found', 'not_found');
  res.json({ success: true, ...rows[0] });
});

router.post('/:id/cancel', auth, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Buyers only', 'forbidden');
  const result = await db.withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `UPDATE orders SET buyer_cancelled = 1
       WHERE id = $1 AND buyer_id = $2 AND status = 'pending' AND buyer_cancelled = 0
       RETURNING id, product_id, quantity, delivery_reservation_id`, [req.params.id, req.user.id]
    );
    if (!rows[0]) {
      const { rows: existing } = await tx.query('SELECT status FROM orders WHERE id = $1 AND buyer_id = $2', [req.params.id, req.user.id]);
      if (!existing[0]) return { kind: 'missing' };
      if (['paid', 'processing', 'shipped', 'delivered'].includes(existing[0].status)) return { kind: 'paid' };
      return { kind: 'conflict' };
    }
    const cancelled = rows[0];
    const { rows: stock } = await tx.query(
      'UPDATE products SET quantity = quantity + $1 WHERE id = $2 RETURNING quantity',
      [cancelled.quantity, cancelled.product_id]
    );
    // Products before window, the order bundle checkout locks them in.
    if (cancelled.delivery_reservation_id) await deliverySlots.settleSlot(cancelled.delivery_reservation_id, { tx });
    return { kind: 'cancelled', orderId: cancelled.id, productId: cancelled.product_id, quantity: stock[0]?.quantity };
  });
  if (result.kind === 'missing') return err(res, 404, 'Order not found', 'not_found');
  if (result.kind === 'paid') return err(res, 409, 'Paid orders must use the return or refund flow', 'use_return_flow');
  if (result.kind !== 'cancelled') return err(res, 409, 'Order cannot be cancelled', 'invalid_order_state');
  if (result.quantity != null) broadcastStockUpdate(result.productId, result.quantity);
  res.json({ success: true, orderId: result.orderId, cancelled: true });
});

router.patch('/:id/fulfillment', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const quantity = Number(req.body?.fulfilled_quantity);
  if (!Number.isInteger(quantity) || quantity < 0) return err(res, 400, 'fulfilled_quantity must be a non-negative integer', 'validation_error');
  const { rows } = await db.query(
    `UPDATE orders AS o SET fulfilled_quantity = $1
     WHERE o.id = $2 AND o.status IN ('paid','processing','shipped','delivered')
       AND EXISTS (SELECT 1 FROM products p WHERE p.id = o.product_id AND p.farmer_id = $3)
       AND $1 <= o.quantity RETURNING o.id, o.quantity, o.fulfilled_quantity`,
    [quantity, req.params.id, req.user.id]
  );
  if (!rows[0]) return err(res, 404, 'Order not found or quantity exceeds ordered amount', 'not_found');
  res.json({ success: true, data: { ...rows[0], remaining_quantity: rows[0].quantity - rows[0].fulfilled_quantity } });
});

// Farmer fulfillment updates and participant-only chronological shipment history.
router.post('/:id/fulfillment-events', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const { type, carrier_reference, note } = req.body || {};
  const allowedTypes = ['preparing', 'dispatched', 'handed_off'];
  if (!allowedTypes.includes(type)) return err(res, 400, 'Invalid fulfillment event type', 'validation_error');
  if (carrier_reference != null && (typeof carrier_reference !== 'string' || carrier_reference.length > 160)) {
    return err(res, 400, 'Carrier reference is too long', 'validation_error');
  }
  if (note != null && (typeof note !== 'string' || note.length > 1000)) {
    return err(res, 400, 'Event note is too long', 'validation_error');
  }
  const { rows } = await db.query(
    `SELECT o.id, o.status FROM orders o JOIN products p ON p.id = o.product_id
     WHERE o.id = $1 AND p.farmer_id = $2`, [req.params.id, req.user.id]
  );
  const order = rows[0];
  if (!order) return err(res, 404, 'Order not found or not yours', 'not_found');
  const allowed = { paid: ['preparing'], processing: ['preparing', 'dispatched'], shipped: ['dispatched', 'handed_off'] };
  if (!allowed[order.status]?.includes(type)) return err(res, 409, 'Event is not valid for the current order status', 'invalid_order_state');
  const { rows: inserted } = await db.query(
    `INSERT INTO fulfillment_events (order_id, actor_id, event_type, carrier_reference, note)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, event_type, carrier_reference, note, created_at`,
    [order.id, req.user.id, type, carrier_reference || null, note || null]
  );
  res.status(201).json({ success: true, data: inserted[0] });
});

router.get('/:id/fulfillment-events', auth, async (req, res) => {
  const { rows: orders } = await db.query(
    `SELECT o.id FROM orders o JOIN products p ON p.id = o.product_id
     WHERE o.id = $1 AND (o.buyer_id = $2 OR p.farmer_id = $2)`,
    [req.params.id, req.user.id]
  );
  if (!orders[0]) return err(res, 404, 'Order not found', 'not_found');
  const { rows } = await db.query(
    `SELECT e.id, e.event_type, e.carrier_reference, e.note, e.created_at, u.name AS actor_name
     FROM fulfillment_events e JOIN users u ON u.id = e.actor_id
     WHERE e.order_id = $1 ORDER BY e.created_at ASC, e.id ASC`, [req.params.id]
  );
  res.json({ success: true, data: rows });
});

router.patch('/:id/status', auth, validate.updateOrderStatus, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Farmers only', 'forbidden');
  const { status } = req.body;
  const { rows } = await db.query(
    `SELECT o.*, p.name as product_name, p.unit, p.category, p.carbon_kg_per_unit,
            p.farmer_id as farmer_id,
            u.name as buyer_name, u.email as buyer_email, u.stellar_public_key as buyer_stellar_address,
           f.stellar_public_key as farmer_wallet, f.stellar_secret_key as farmer_secret
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN users u ON o.buyer_id = u.id
     JOIN users f ON p.farmer_id = f.id
     WHERE o.id = $1 AND p.farmer_id = $2`,
    [req.params.id, req.user.id]
  );
  const order = rows[0];
  if (!order) return err(res, 404, 'Order not found or not yours', 'not_found');

  const allowedNextStatuses = {
    paid: ['processing'],
    processing: ['shipped'],
    shipped: ['delivered'],
  };
  if (!allowedNextStatuses[order.status]?.includes(status)) {
    return err(res, 409, `Cannot change order status from ${order.status} to ${status}`, 'invalid_status_transition');
  }

  let updateResult;
  if (status === 'delivered') {
    updateResult = await db.query(
      'UPDATE orders SET status = $1, delivered_at = $2 WHERE id = $3 AND status = $4',
      [status, new Date().toISOString(), order.id, order.status]
    );
  } else {
    updateResult = await db.query(
      'UPDATE orders SET status = $1 WHERE id = $2 AND status = $3',
      [status, order.id, order.status]
    );
  }
  if (updateResult.rowCount === 0) {
    return err(res, 409, 'Order status changed before the update could be applied', 'invalid_status_transition');
  }

  if (status === 'completed' && order.buyer_stellar_address) {
    const rewardAmount = parseInt(process.env.REWARD_TOKENS_PER_ORDER || '100', 10);
    if (rewardAmount > 0) {
      try {
        Promise.resolve(mintRewardTokens(order.buyer_stellar_address, rewardAmount))
          .catch((e) => logger.warn(`[Rewards] Mint failed for order ${order.id} (non-fatal):`, { error: e.message }));
      } catch (e) {
        logger.warn(`[Rewards] Mint failed for order ${order.id} (non-fatal):`, { error: e.message });
      }
    }
  }

  broadcastOrderUpdate(order.buyer_id, order.id, status);

  Promise.resolve(sendStatusUpdateEmail({
    order,
    product: { name: order.product_name, unit: order.unit },
    buyer: { name: order.buyer_name, email: order.buyer_email },
    newStatus: status,
  })).catch((e) => logger.error('Status email failed:', { error: e.message }));

  Promise.resolve(sendPushToUser(order.buyer_id, {
    title: 'Order status updated',
    body: `Order #${order.id} is now ${status}`,
    url: '/orders',
  })).catch((pushErr) => logger.error('Push notification failed:', { error: pushErr.message }));

  if (status === 'delivered') {
    const project = await getProjectForProduct(db, order.product_id);
    let storedSnapshot = {};
    try {
      storedSnapshot = order.carbon_estimate_inputs ? JSON.parse(order.carbon_estimate_inputs) : {};
    } catch (error) {
      logger.warn('[orders] Stored carbon estimate inputs are not valid JSON', { orderId: order.id, error: error.message });
    }
    const snapshotKg = Number(order.carbon_estimate_kg);
    let estimate;
    if (order.carbon_estimate_kg != null && Number.isFinite(snapshotKg) && snapshotKg >= 0 && order.carbon_methodology_version) {
      estimate = {
        carbonKg: snapshotKg,
        supermarketCarbonKg: storedSnapshot.supermarketCarbonKg ?? 0,
        savingsPercent: storedSnapshot.savingsPercent ?? 0,
        methodologyVersion: order.carbon_methodology_version,
        factorSource: storedSnapshot.factorSource ?? null,
        inputs: storedSnapshot.inputs ?? {},
      };
    } else {
      const carbonInputs = await getCarbonInputsForProduct(db, order.farmer_id, order.product_id);
      estimate = estimateCarbonFootprint(
        { category: order.category, carbon_kg_per_unit: order.carbon_kg_per_unit },
        order.quantity,
        0,
        { carbonInputs },
      );
    }
    // Preserve the methodology version and inputs alongside the estimate so the
    // recorded result stays reproducible after factor tables change.
    try {
      const record = buildCarbonEstimateRecord({
        orderId: order.id,
        productId: order.product_id ?? null,
        estimate,
      });
      await saveCarbonEstimate(db, record);
    } catch (e) {
      logger.warn('Carbon estimate persistence failed (non-fatal):', {
        error: e.message,
        orderId: order.id,
      });
    }

    if (!projectCanAcceptOffsets(project)) {
      logger.warn('Carbon offset recording blocked by project review status', {
        orderId: order.id,
        projectId: project.id,
        projectStatus: project.status,
      });
    } else {
      Promise.resolve(recordCarbonOffset({
        orderId: order.id,
        kgCo2: estimate.carbonKg,
        verifierPublicKey: order.farmer_wallet,
        verifierSecret: order.farmer_secret,
        projectId: project?.id,
      })).catch((e) => logger.error('Carbon offset recording failed:', { error: e.message, orderId: order.id }));
    }
  }

  res.json({ success: true, message: 'Order status updated' });
});

// POST /api/orders/:id/escrow — fund escrow for an existing pending order
router.post('/:id/escrow', auth, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Only buyers can fund escrow', 'forbidden');

  const { rows } = await db.query(
    `SELECT o.*, u.stellar_public_key as farmer_wallet
     FROM orders o JOIN products p ON o.product_id = p.id JOIN users u ON p.farmer_id = u.id
     WHERE o.id = $1 AND o.buyer_id = $2`,
    [req.params.id, req.user.id]
  );
  const order = rows[0];
  if (!order) return err(res, 404, 'Order not found', 'not_found');
  if (order.escrow_status === 'funded') return err(res, 409, 'Escrow already funded', 'already_funded');
  if (order.delivery_reservation_id && !(await deliverySlots.slotIsActive(order.delivery_reservation_id)))
    return err(res, 409, 'The delivery slot for this order was released. Place a new order to choose another window.', 'delivery_window_unavailable');

  const { rows: buyerRows } = await db.query(
    'SELECT stellar_public_key, stellar_secret_key FROM users WHERE id = $1',
    [req.user.id]
  );
  const buyer = buyerRows[0];

  const balance = await getBalance(buyer.stellar_public_key);
  const requiredBalance = Number(order.total_price) + 0.00001;
  if (balance < requiredBalance) {
    return res.status(402).json({
      success: false,
      message: 'Insufficient XLM balance',
      code: 'insufficient_balance',
      required: requiredBalance.toFixed(7),
      available: Number(balance).toFixed(7),
    });
  }

  try {
    const timeoutDays = parseInt(process.env.SOROBAN_ESCROW_TIMEOUT_DAYS || '14', 10);
    const timeoutUnix = Math.floor(Date.now() / 1000) + timeoutDays * 24 * 60 * 60;
    const result = await invokeEscrowContract({
      action: 'deposit',
      senderSecret: await decryptUserSecretKey(buyer.stellar_secret_key),
      orderId: Number(order.id),
      buyerPublicKey: buyer.stellar_public_key,
      farmerPublicKey: order.farmer_wallet,
      amount: order.total_price,
      timeoutUnix,
      userId: req.user.id,
    });
    await db.query(
      'UPDATE orders SET status = $1, stellar_tx_hash = $2, escrow_balance_id = $3, escrow_status = $4 WHERE id = $5',
      ['paid', result.txHash, `soroban:${order.id}`, 'funded', order.id]
    );
    await deliverySlots.settleSlotSafely(order.delivery_reservation_id);
    return res.json({ success: true, txHash: result.txHash });
  } catch (e) {
    return res.status(402).json({ success: false, message: 'Escrow funding failed: ' + e.message, code: 'escrow_failed' });
  }
});

// POST /api/orders/:id/dispute
router.post('/:id/dispute', auth, async (req, res) => {
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1', [req.params.id]);
  const order = rows[0];
  if (!order || (order.buyer_id !== req.user.id && req.user.role !== 'farmer'))
    return err(res, 403, 'Forbidden', 'forbidden');
  if (!String(order.escrow_balance_id || '').startsWith('soroban:'))
    return err(res, 400, 'Not a Soroban order', 'invalid_state');

  const { rows: uRows } = await db.query('SELECT stellar_secret_key FROM users WHERE id = $1', [req.user.id]);
  try {
    const result = await invokeEscrowContract({ action: 'dispute', senderSecret: await decryptUserSecretKey(uRows[0].stellar_secret_key), orderId: Number(order.id), userId: req.user.id });
    return res.json({ success: true, txHash: result.txHash });
  } catch (e) {
    return res.status(402).json({ success: false, message: e.message });
  }
});

// POST /api/orders/:id/refund
router.post('/:id/refund', auth, async (req, res) => {
  if (req.user.role !== 'buyer') return err(res, 403, 'Buyers only', 'forbidden');
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1 AND buyer_id = $2', [req.params.id, req.user.id]);
  const order = rows[0];
  if (!order || !String(order.escrow_balance_id || '').startsWith('soroban:'))
    return err(res, 400, 'Not a Soroban order', 'invalid_state');

  const { rows: uRows } = await db.query('SELECT stellar_secret_key FROM users WHERE id = $1', [req.user.id]);
  try {
    const result = await invokeEscrowContract({ action: 'refund', senderSecret: await decryptUserSecretKey(uRows[0].stellar_secret_key), orderId: Number(order.id), userId: req.user.id });
    await db.query('UPDATE orders SET escrow_status = $1, stellar_tx_hash = $2 WHERE id = $3', ['refunded', result.txHash, order.id]);
    await deliverySlots.settleSlotSafely(order.delivery_reservation_id);
    return res.json({ success: true, txHash: result.txHash });
  } catch (e) {
    const escrowErr = parseEscrowError(e);
    if (escrowErr) {
      return res.status(escrowErr.code === 'escrow_in_dispute' ? 409 : 402).json({ success: false, message: 'Refund failed: ' + escrowErr.message, code: escrowErr.code });
    }
    return res.status(402).json({ success: false, message: 'Refund failed: ' + e.message, code: 'refund_failed' });
  }
});

// Loads an order owned (through its product) by the calling farmer, or null.
async function getFarmerOrder(orderId, farmerId) {
  const { rows } = await db.query(
    `SELECT o.*, p.is_preorder, p.preorder_delivery_date
     FROM orders o JOIN products p ON o.product_id = p.id
     WHERE o.id = $1 AND p.farmer_id = $2`,
    [orderId, farmerId]
  );
  return rows[0] || null;
}

// Claims a classic Stellar claimable balance held for an order and marks it claimed.
async function claimOrderBalance(res, order, farmerId, message) {
  if (String(order.escrow_balance_id || '').startsWith('soroban:')) {
    return err(res, 400, 'Soroban escrow is released by the buyer, not claimed', 'invalid_state');
  }
  const { rows } = await db.query('SELECT stellar_secret_key FROM users WHERE id = $1', [farmerId]);
  try {
    const txHash = await claimBalance({
      claimantSecret: rows[0].stellar_secret_key,
      balanceId: order.escrow_balance_id,
    });
    await db.query('UPDATE orders SET escrow_status = $1, stellar_tx_hash = $2 WHERE id = $3', [
      'claimed',
      txHash,
      order.id,
    ]);
    return res.json({ success: true, txHash, ...(message && { message }) });
  } catch (e) {
    return res.status(402).json({ success: false, message: 'Claim failed: ' + e.message, code: 'claim_failed' });
  }
}

// POST /api/orders/:id/claim — farmer claims escrow after delivery
router.post('/:id/claim', auth, async (req, res) => {
  if (req.user.role !== 'farmer') return err(res, 403, 'Only farmers can claim escrow', 'forbidden');

  const order = await getFarmerOrder(req.params.id, req.user.id);
  if (!order) return err(res, 404, 'Order not found or not yours', 'not_found');
  if (order.escrow_status !== 'funded' || !order.escrow_balance_id) {
    return err(res, 400, 'No funded escrow on this order', 'invalid_state');
  }
  if (order.status !== 'delivered') {
    return err(res, 400, 'Order must be marked delivered before claiming', 'invalid_state');
  }

  return claimOrderBalance(res, order, req.user.id);
});

// POST /api/orders/:id/claim-preorder — farmer claims a pre-order hold on/after the delivery date
router.post('/:id/claim-preorder', auth, async (req, res) => {
  if (req.user.role !== 'farmer') {
    return err(res, 403, 'Only farmers can claim pre-order payments', 'forbidden');
  }

  const order = await getFarmerOrder(req.params.id, req.user.id);
  if (!order) return err(res, 404, 'Order not found or not yours', 'not_found');
  if (!order.is_preorder) return err(res, 400, 'Order is not a pre-order', 'invalid_state');
  if (!order.preorder_delivery_date) return err(res, 400, 'Pre-order delivery date is missing', 'invalid_state');
  if (order.escrow_status !== 'funded' || !order.escrow_balance_id) {
    return err(res, 400, 'No pre-order claimable balance available', 'invalid_state');
  }
  const unlockAtUnix = parsePreorderUnlockUnix(order.preorder_delivery_date);
  if (!unlockAtUnix || unlockAtUnix > Math.floor(Date.now() / 1000)) {
    return err(res, 400, 'Cannot claim before delivery date', 'preorder_not_deliverable');
  }

  return claimOrderBalance(res, order, req.user.id, 'Pre-order payment claimed');
});

// GET /api/orders/:id/payment-link — returns a SEP-0007 URI for the order
router.get('/:id/payment-link', auth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT o.*, p.name AS product_name, u.stellar_public_key AS farmer_public_key
     FROM orders o
     JOIN products p ON o.product_id = p.id
     JOIN users u ON p.farmer_id = u.id
     WHERE o.id = $1`,
    [req.params.id]
  );
  const order = rows[0];
  if (!order) return err(res, 404, 'Order not found', 'not_found');
  if (order.buyer_id !== req.user.id && req.user.role !== 'admin')
    return err(res, 403, 'Forbidden', 'forbidden');
  if (order.status !== 'pending') return err(res, 409, 'Order is no longer awaiting payment', 'invalid_order_state');
  if (Date.now() - new Date(order.created_at).getTime() >= 30 * 60 * 1000)
    return err(res, 410, 'Payment link has expired', 'payment_link_expired');

  const link = generatePaymentLink({
    destination: order.farmer_public_key,
    amount: String(order.total_price),
    assetCode: 'XLM',
    assetIssuer: '',
    memo: `order:${order.id}`,
  });
  res.json({
    success: true,
    paymentLink: link,
    orderId: order.id,
    expiresAt: new Date(new Date(order.created_at).getTime() + 30 * 60 * 1000).toISOString(),
  });
});

// SSE clients map: userId -> Set of response objects
const orderClients = new Map();

function broadcastOrderUpdate(userId, orderId, status) {
  const clients = orderClients.get(userId);
  if (!clients) return;
  const payload = `data: ${JSON.stringify({ id: orderId, status })}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { /* ignore */ }
  }
}

// GET /api/orders/stream — SSE for real-time order status (auth via ?token= query param)
router.get('/stream', async (req, res) => {
  const token = req.query.token;
  if (!token) return res.status(401).json({ error: 'No token' });
  let user;
  try {
    user = jwt.verify(token, process.env.JWT_SECRET);
    if (user.scope !== 'stream') return res.status(401).json({ error: 'Invalid token' });
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  if (!orderClients.has(user.id)) orderClients.set(user.id, new Set());
  orderClients.get(user.id).add(res);

  const heartbeat = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 30000);

  req.on('close', () => {
    clearInterval(heartbeat);
    const clients = orderClients.get(user.id);
    if (clients) {
      clients.delete(res);
      if (clients.size === 0) orderClients.delete(user.id);
    }
  });
});

// GET /api/orders/:id/carbon-estimate — the estimate frozen when the order was placed (#421)
router.get('/:id/carbon-estimate', auth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT o.id, o.buyer_id, o.carbon_estimate_kg, o.carbon_methodology_version,
            o.carbon_estimate_inputs, o.carbon_estimated_at, p.farmer_id
     FROM orders o JOIN products p ON o.product_id = p.id
     WHERE o.id = $1`,
    [req.params.id],
  );
  const order = rows[0];
  if (!order) return err(res, 404, 'Order not found', 'not_found');
  if (order.buyer_id !== req.user.id && order.farmer_id !== req.user.id && req.user.role !== 'admin') {
    return err(res, 403, 'Forbidden', 'forbidden');
  }
  if (order.carbon_estimate_kg == null || !order.carbon_methodology_version) {
    return err(res, 404, 'No carbon estimate was recorded for this order', 'estimate_not_recorded');
  }

  let recorded = {};
  try {
    recorded = order.carbon_estimate_inputs ? JSON.parse(order.carbon_estimate_inputs) : {};
  } catch (error) {
    logger.warn('[orders] Stored carbon estimate inputs are not valid JSON', { orderId: order.id, error: error.message });
  }

  return res.json({
    success: true,
    data: {
      orderId: order.id,
      carbonKg: Number(order.carbon_estimate_kg),
      supermarketCarbonKg: recorded.supermarketCarbonKg ?? null,
      savingsPercent: recorded.savingsPercent ?? null,
      isEstimate: true,
      methodology: { version: order.carbon_methodology_version, url: METHODOLOGY_URL },
      inputs: recorded.inputs ?? null,
      missingInputs: recorded.missingInputs ?? [],
      estimatedAt: order.carbon_estimated_at,
    },
  });
});

// GET /api/orders/:id/carbon — on-chain carbon offset record + shareable certificate URL
router.get('/:id/carbon', auth, async (req, res) => {
  const { rows } = await db.query(
    `SELECT o.id, o.buyer_id, p.farmer_id
     FROM orders o JOIN products p ON o.product_id = p.id
     WHERE o.id = $1`,
    [req.params.id]
  );
  const order = rows[0];
  if (!order) return err(res, 404, 'Order not found', 'not_found');
  if (order.buyer_id !== req.user.id && order.farmer_id !== req.user.id && req.user.role !== 'admin') {
    return err(res, 403, 'Forbidden', 'forbidden');
  }

  try {
    const offset = await getCarbonOffset(order.id);
    if (!offset) {
      return err(res, 404, 'No carbon offset record found for this order', 'not_found');
    }
    const base = process.env.FRONTEND_URL || process.env.FRONTEND_ORIGIN || '';
    let recordedEstimate = null;
    try {
      recordedEstimate = await findCarbonEstimate(db, order.id);
    } catch (e) {
      logger.warn('Carbon estimate lookup failed (non-fatal):', {
        error: e.message,
        orderId: order.id,
      });
    }
    res.json({
      success: true,
      data: {
        ...offset,
        methodologyVersion: recordedEstimate?.methodologyVersion ?? null,
        factorSource: recordedEstimate?.factorSource ?? null,
        inputs: recordedEstimate?.inputs ?? null,
        recordedEstimate,
        certificateUrl: `${base}/orders/${order.id}/carbon-certificate`,
      },
    });
  } catch (e) {
    err(res, 502, `Failed to fetch carbon offset record: ${e.message}`, 'rpc_error');
  }
});

module.exports = router;
module.exports.couponNowExpression = () => couponNowExpression(db);
module.exports.broadcastOrderUpdate = broadcastOrderUpdate;

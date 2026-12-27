const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const logger = require('../logger');
const dbModule = require('../db/schema');
const db = dbModule.db || dbModule;
const StellarSdk = require('@stellar/stellar-sdk');

// Create rate-limit stores only when the corresponding route is first used.
// express-rate-limit's stack validation cannot distinguish this intentional
// lazy initialization from creating a new limiter for every request.
function lazyRateLimit(options) {
  let middleware;
  return (req, res, next) => {
    if (!middleware) {
      middleware = rateLimit({
        ...options,
        validate: { ...options.validate, creationStack: false },
      });
    }
    return middleware(req, res, next);
  };
}

// ============================================================================
// Rate Limiters
// ============================================================================

const authLimiter = lazyRateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_AUTH_MAX || '10'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many attempts, try again later',
    code: 'rate_limited',
  },
});

const generalLimiter = lazyRateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_GENERAL_MAX || '100'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many requests, slow down',
    code: 'rate_limited',
  },
});

const orderLimiter = lazyRateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_ORDER_MAX || '10'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many orders, slow down',
    code: 'rate_limited',
  },
});

const fundLimiter = lazyRateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Funding limit reached, try again in an hour',
    code: 'rate_limited',
  },
});

const sendLimiter = lazyRateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.RATE_LIMIT_SEND_MAX || '5'),
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: 'Too many send requests, slow down',
    code: 'rate_limited',
  },
});

// ============================================================================
// Health Checks
// ============================================================================

async function checkDatabase() {
  const startTime = Date.now();
  try {
    await db.query('SELECT 1');
    const duration = Date.now() - startTime;
    return { status: 'ok', responseTime: `${duration}ms` };
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Database health check failed:', { error: error.message });
    return { status: 'down', responseTime: `${duration}ms`, error: error.message };
  }
}

async function checkStellarHorizon(requestId) {
  const startTime = Date.now();
  try {
    const horizonUrl = process.env.STELLAR_HORIZON_URL || 
      (process.env.STELLAR_NETWORK === 'mainnet' 
        ? 'https://horizon.stellar.org' 
        : 'https://horizon-testnet.stellar.org');
    const server = new StellarSdk.Horizon.Server(horizonUrl);
    await server.root();
    const duration = Date.now() - startTime;
    logger.info(JSON.stringify({ requestId: requestId || null, event: 'horizon_health_check', status: 'ok', responseTime: `${duration}ms` }));
    return { status: 'ok', responseTime: `${duration}ms` };
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Stellar Horizon health check failed:', { requestId: requestId || null, error: error.message });
    return { status: 'down', responseTime: `${duration}ms`, error: error.message };
  }
}

async function checkSorobanRPC(requestId) {
  const startTime = Date.now();
  try {
    const sorobanUrl = process.env.SOROBAN_RPC_URL;
    if (!sorobanUrl) {
      return { status: 'not_configured', responseTime: '0ms' };
    }
    
    const https = require('https');
    const url = new URL(sorobanUrl);
    
    const postData = JSON.stringify({ 
      jsonrpc: '2.0', 
      id: 1, 
      method: 'getHealth' 
    });
    
    return new Promise((resolve) => {
      const req = https.request({
        hostname: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: url.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData)
        }
      }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          const duration = Date.now() - startTime;
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              const result = JSON.parse(data);
              resolve({ status: 'ok', responseTime: `${duration}ms`, details: result });
            } catch (parseError) {
              resolve({ status: 'down', responseTime: `${duration}ms`, error: 'Invalid JSON response' });
            }
          } else {
            resolve({ status: 'down', responseTime: `${duration}ms`, error: `HTTP ${res.statusCode}` });
          }
        });
      });
      
      req.on('error', (error) => {
        const duration = Date.now() - startTime;
        logger.error('Soroban RPC health check failed:', { requestId: requestId || null, error: error.message });
        resolve({ status: 'down', responseTime: `${duration}ms`, error: error.message });
      });
      
      req.write(postData);
      req.end();
    });
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Soroban RPC health check failed:', { error: error.message });
    return { status: 'down', responseTime: `${duration}ms`, error: error.message };
  }
}

async function checkRedis() {
  const startTime = Date.now();
  try {
    if (!process.env.REDIS_URL) {
      return { status: 'not_configured', responseTime: '0ms' };
    }
    let Redis;
    try {
      Redis = require('ioredis');
    } catch {
      return { status: 'not_available', responseTime: '0ms', error: 'ioredis not installed' };
    }
    const testClient = new Redis(process.env.REDIS_URL, {
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 3000
    });
    await testClient.ping();
    testClient.disconnect();
    const duration = Date.now() - startTime;
    return { status: 'ok', responseTime: `${duration}ms` };
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Redis health check failed:', { error: error.message });
    return { status: 'down', responseTime: `${duration}ms`, error: error.message };
  }
}

// ============================================================================
// Health Endpoint Handler
// ============================================================================

async function getHealthCheckResponse(includeVersion = false, requestId) {
  const startTime = Date.now();
  try {
    const [dbCheck, horizonCheck, sorobanCheck, redisCheck] = await Promise.all([
      checkDatabase(),
      checkStellarHorizon(requestId),
      checkSorobanRPC(requestId),
      checkRedis()
    ]);

    const checks = {
      database: dbCheck,
      horizon: horizonCheck,
      soroban: sorobanCheck,
      redis: redisCheck
    };
    
    const criticalDown = [dbCheck.status, horizonCheck.status].some(status => status === 'down');
    const overallStatus = criticalDown ? 'down' : 'ok';
    
    const uptime = process.uptime();
    const responseTime = Date.now() - startTime;
    
    const healthData = {
      status: overallStatus,
      uptime: Math.floor(uptime),
      responseTime: `${responseTime}ms`,
      checks,
      timestamp: new Date().toISOString()
    };

    if (includeVersion) {
      healthData.version = 'v1';
    }

    return { healthData, statusCode: overallStatus === 'down' ? 503 : 200 };
  } catch (error) {
    logger.error('Health check error:', { error: error.message });
    return {
      healthData: {
        status: 'down',
        error: 'Health check failed',
        timestamp: new Date().toISOString(),
        ...(includeVersion && { version: 'v1' })
      },
      statusCode: 503
    };
  }
}

// ============================================================================
// Deprecation Middleware
// ============================================================================

/**
 * Fixed sunset date for the deprecated API v0 surface.
 *
 * Sourced from config (`API_V0_SUNSET`, default `2027-03-31`) so the value is
 * stable across requests and clients can plan a migration. Previously this was
 * computed as `now + 180 days` on every request, which meant the sunset date
 * never actually arrived.
 */
const API_V0_SUNSET = process.env.API_V0_SUNSET || '2027-03-31';

/**
 * Add deprecation headers to the legacy API surface.
 */
function addDeprecationHeaders(req, res, next) {
  res.setHeader('Deprecation', 'true');
  res.setHeader('Sunset', new Date(API_V0_SUNSET).toUTCString());
  res.setHeader('X-API-Warn', 'The /api endpoint prefix is deprecated. Please use /api/v1 instead.');
  next();
}

// ============================================================================
// SEO Endpoints (non-versioned)
// ============================================================================

router.use('/sitemap.xml', require('./sitemap'));
router.get('/robots.txt', (req, res) => {
  const host = process.env.BACKEND_URL || `${req.protocol}://${req.get('host')}`;
  res.type('text/plain').send(
    `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${host}/sitemap.xml`
  );
});

// ============================================================================
// Health Endpoints (both versions)
// ============================================================================

router.get('/api/health', async (req, res) => {
  res.setHeader('Deprecation', 'true');
  res.setHeader('X-API-Warn', 'Use /api/v1/health instead');
  const { healthData, statusCode } = await getHealthCheckResponse(false, req.requestId);
  res.status(statusCode).json(healthData);
});

router.get('/api/v1/health', async (req, res) => {
  const { healthData, statusCode } = await getHealthCheckResponse(true, req.requestId);
  res.status(statusCode).json(healthData);
});

// ============================================================================
// Rate Limiters Setup
// ============================================================================

router.use('/api', generalLimiter);
router.use('/api/auth/login', authLimiter);
router.use('/api/auth/register', authLimiter);
router.use('/api/auth/refresh', authLimiter);
router.use('/api/v1/auth/login', authLimiter);
router.use('/api/v1/auth/register', authLimiter);
router.use('/api/v1/auth/refresh', authLimiter);
router.use('/api/orders', orderLimiter);
router.use('/api/v1/orders', orderLimiter);
// ============================================================================
// Helper Function to Register Routes for Both Versions
// ============================================================================

/**
 * Register a route for both /api and /api/v1 versions
 * Automatically adds deprecation headers to /api routes
 */
function registerRoute(basePrefix, path, handler) {
  // Register /api version with deprecation headers
  router.use(`/api${path}`, addDeprecationHeaders, handler);
  
  // Register /api/v1 version
  router.use(`/api/v1${path}`, handler);
}

// ============================================================================
// Routes Registration
// ============================================================================

// Non-prefixed routes (CSV token, federation, etc.)
router.get('/.well-known/stellar.toml', (req, res) => {
  const backendUrl = process.env.BACKEND_URL || `http://localhost:${process.env.PORT || 4000}`;
  const passphrase =
    process.env.STELLAR_NETWORK === 'mainnet'
      ? 'Public Global Stellar Network ; September 2015'
      : 'Test SDF Network ; September 2015';
  res.setHeader('Content-Type', 'text/plain');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(`FEDERATION_SERVER="${backendUrl}/federation"\nNETWORK_PASSPHRASE="${passphrase}"\n`);
});

router.use('/federation', require('./federation'));

// API Routes - registered for both /api and /api/v1
registerRoute('/', '/auth', require('./auth'));
const exportRoutes = require('./export');
// Fixed /products paths must precede products.js, whose /:id handlers would swallow them (#1368)
registerRoute('/', '/products', require('./productExtras'));
registerRoute('/', '/products', require('./inventoryLedger'));
registerRoute('/', '/products', require('./productBulkEdit'));
registerRoute('/', '/products', exportRoutes.productsRouter);
registerRoute('/', '/products/bulk', require('./bulkUpload'));
registerRoute('/', '/products/import', require('./productImport'));
registerRoute('/', '/products', require('./productVideos'));
registerRoute('/', '/products', require('./flashSales'));
registerRoute('/', '/products/:id/calendar', require('./calendar'));
registerRoute('/', '/calendar', require('./calendar'));
registerRoute('/', '/harvest-plans', require('./harvestPlans'));
registerRoute('/', '/farm-team', require('./farmTeam'));
const listingReportRoutes = require('./listingReport');
registerRoute('/', '/listing-events', listingReportRoutes.eventsRouter);
registerRoute('/', '/listing-report', listingReportRoutes.reportRouter);
registerRoute('/', '/reconciliation', require('./reconciliation'));
registerRoute('/', '/products', require('./productShare'));
registerRoute('/', '/products/market', require('./market'));
registerRoute('/', '/carbon-projects', require('./carbonProjects'));
registerRoute('/', '/auth', require('./emailVerification'));
registerRoute('/', '/auth', require('./authPasswordReset'));
registerRoute('/', '/products', require('./products'));
registerRoute('/', '/products', require('./productVariants'));
registerRoute('/', '/products', require('./flashSales'));
registerRoute('/', '/products', require('./productShare'));
registerRoute('/', '/orders', require('./orderBudgetGuard'));
registerRoute('/', '/orders', exportRoutes.ordersRouter);
registerRoute('/', '/orders', require('./orders'));
registerRoute('/', '/certificates', require('./carbonCertificates'));
registerRoute('/', '/cart', require('./cart'));
registerRoute('/', '/orders/:orderId/return', require('./returns'));
registerRoute('/', '/disputes', require('./disputes'));
registerRoute('/', '/waitlist', require('./waitlist'));
registerRoute('/', '/wallet/alerts', require('./walletAlerts'));
registerRoute('/', '/wallet', require('./wallet'));
registerRoute('/', '/cooperatives', require('./cooperativeMembership'));
registerRoute('/', '/cooperatives', require('./cooperativeProposals'));
registerRoute('/', '/cooperatives', require('./cooperativeSettlements'));
registerRoute('/', '/cooperatives', require('./cooperatives'));
registerRoute('/', '/cooperatives', require('./cooperativeGovernance'));
registerRoute('/', '/cooperatives', require('./cooperativeWithdrawals'));
registerRoute('/', '/carbon', require('./carbon'));
registerRoute('/', '/analytics', require('./analytics'));
registerRoute('/', '/admin/contract-alerts', require('./adminContractAlerts'));
registerRoute('/', '/admin/carbon-projects', require('./adminCarbonProjects'));
registerRoute('/', '/admin', require('./admin'));
registerRoute('/', '/admin/webhook-deliveries', require('./adminWebhooks'));
registerRoute('/', '/admin', require('./adminBan'));
registerRoute('/', '/admin/audit-log', require('./adminAuditLog'));
registerRoute('/', '/admin/reconciliation', require('./adminReconciliation'));
registerRoute('/', '/admin/uploads', require('./adminOrphanedUploads'));
registerRoute('/', '/farmers', require('./farmers'));
registerRoute('/', '/rates', require('./rates'));
registerRoute('/', '/recommendations', require('./recommendations'));
registerRoute('/', '/favorites', require('./favorites'));
registerRoute('/', '/saved-searches', require('./savedSearches'));
registerRoute('/', '/addresses', require('./addresses'));
registerRoute('/', '/messages', require('./messages'));
registerRoute('/', '/notifications', require('./notifications'));
registerRoute('/', '/contracts', require('./contracts'));
registerRoute('/', '/contract-simulations', require('./contractSimulations'));
registerRoute('/', '/escrow', require('./escrow'));
registerRoute('/', '/creator-earnings', require('./creatorEarnings'));
registerRoute('/', '/paymentStreams', require('./paymentStreams'));
registerRoute('/', '/streams', require('./streams'));
registerRoute('/', '/products/bulk', require('./bulkUpload'));
registerRoute('/', '/coupons', require('./coupons'));
registerRoute('/', '/alerts', require('./alerts'));
registerRoute('/', '/delivery-windows', require('./deliveryWindows'));
registerRoute('/', '/product-price-alerts', require('./productPriceAlerts'));
registerRoute('/', '/bundles', require('./bundles'));
registerRoute('/', '/farmers', require('./bundleDiscounts'));
registerRoute('/', '/products/import', require('./productImport'));
const reviewRoutes = require('./reviews');
registerRoute('/', '/reviews', reviewRoutes);
registerRoute('/', '/admin/reviews', reviewRoutes.adminRouter);
registerRoute('/', '/products', reviewRoutes.productRouter);
registerRoute('/', '/network', require('./network'));
registerRoute('/', '/batches', require('./batches'));
registerRoute('/', '/product-drafts', require('./productDrafts'));
registerRoute('/', '/batch-allocations', require('./batchAllocations'));
registerRoute('/', '/products', require('./productVideos'));
registerRoute('/', '/wallet', require('./walletBudget'));
registerRoute('/', '/products/market', require('./market'));
registerRoute('/', '/wallet', require('./walletBudget'));
registerRoute('/', '/market', require('./market'));
registerRoute('/', '/subscriptions', require('./subscriptions').router);
registerRoute('/', '/announcements', require('./announcements'));
registerRoute('/', '/auctions', require('./auctions'));
registerRoute('/', '/disputes', require('./disputes'));

registerRoute('/', '/categories', require('./categories'));
registerRoute('/', '/category-aliases', require('./categoryAliases'));

// Readiness and detailed probes are available at the root and under both API versions.
const healthRoutes = require('./health');
router.use('/', healthRoutes);
const apiHealthRouter = require('express').Router();
apiHealthRouter.use(healthRoutes);
router.use('/api', apiHealthRouter);
const versionedHealthRouter = require('express').Router();
versionedHealthRouter.use(healthRoutes);
router.use('/api/v1', versionedHealthRouter);

/* … truncated 6657 chars — edit only what you need near the top … */

module.exports = router;
module.exports.limiters = {
  authLimiter,
  generalLimiter,
  orderLimiter,
  fundLimiter,
  sendLimiter,
};
module.exports.checkDatabase = checkDatabase;
module.exports.checkStellarHorizon = checkStellarHorizon;
module.exports.checkSorobanRPC = checkSorobanRPC;
module.exports.getHealthCheckResponse = getHealthCheckResponse;

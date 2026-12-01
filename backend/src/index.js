require('./config'); // validate env vars before anything else
const { validateStellarConfig } = require('./utils/stellar-config');
validateStellarConfig(); // fail fast on missing Stellar/Soroban config
const app = require('./app');
const db = require('./db/schema');
const logger = require('./logger');
const { startJobs } = require('./jobs');
const { startSubscriptionJob } = require('./jobs/processSubscriptions');
const { startFailedEmailCleanupJob } = require('./jobs/cleanupFailedEmails');
const { startProductViewsAggJob } = require('./jobs/aggregateProductViews');
const { startFreshnessJob } = require('./jobs/processFreshnessAlerts');
const { startContractMonitor } = require('./jobs/contractMonitor');
const { startRegistrySync } = require('./jobs/contractRegistrySync');
const { startCreatorEarningsMonitor } = require('./jobs/creatorEarningsMonitor');
const { startPushSubscriptionCleanup } = require('./jobs/cleanupPushSubscriptions');
const { startExpiryJob } = require('./jobs/deactivateExpiredProducts');
const { startAnonymizeJob } = require('./jobs/anonymizeDeactivatedUsers');
const { startAuctionJob } = require('./jobs/auctionCron');
const { start: startPaymentConfirmationJob } = require('./jobs/confirmPayments');
const { startDailyBackupCron } = require('./jobs/dailyBackupCron');

const PORT = process.env.PORT || 4000;
const HOST = process.env.HOST;
/** Bound for server.close(); must stay below PM2 kill_timeout (5000). */
const CLOSE_TIMEOUT_MS = 4000;

function installGracefulShutdown(server) {
  const shutdown = (signal) => {
    logger.info(`Received ${signal}, closing HTTP server`);
    const force = setTimeout(() => {
      logger.error('Forced exit after close timeout');
      process.exit(1);
    }, CLOSE_TIMEOUT_MS);
    force.unref?.();
    server.close(() => {
      clearTimeout(force);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

async function start() {
  await db.ready;
  const onListening = () => {
    logger.info(`Backend running on http://localhost:${PORT}`);
    if (typeof app.locals.startBackgroundJobs === 'function') {
      app.locals.startBackgroundJobs();
    } else {
      startJobs();
    }
    startSubscriptionJob();
    startFailedEmailCleanupJob();
    startProductViewsAggJob();
    startFreshnessJob();
    startContractMonitor();
    startRegistrySync();
    startCreatorEarningsMonitor();
    startPushSubscriptionCleanup();
    startAnonymizeJob();
    startExpiryJob();
    startAuctionJob();
    startPaymentConfirmationJob();
    startDailyBackupCron();
  };
  // Keep the default Node listen behavior unless a host is explicitly set.
  // CI sets HOST to match the frontend preview proxy's IPv4 loopback target.
  const server = HOST ? app.listen(PORT, HOST, onListening) : app.listen(PORT, onListening);

  installGracefulShutdown(server);
  return server;
}

if (require.main === module) {
  start().catch((error) => {
    logger.error('Backend startup failed:', { error: error.message });
    process.exitCode = 1;
  });
}

module.exports = { start, CLOSE_TIMEOUT_MS, installGracefulShutdown };

/**
 * Cooperative settlement allocation helpers (issue #419).
 *
 * Allocates a settled cooperative order payment to the supplying farm for each
 * order line using immutable line snapshots. All arithmetic runs in integer
 * cents so allocation totals reconcile exactly with the settled payment.
 */

function toCents(amount) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError('amount must be a non-negative number');
  }
  return Math.round(value * 100);
}

function fromCents(cents) {
  return Number((cents / 100).toFixed(2));
}

/**
 * @param {Object} params
 * @param {Array<{orderId:number, farmId:number, grossAmount:number}>} params.orderLines
 * @param {number} params.feeBps - cooperative fee rule snapshot (basis points)
 * @param {number} [params.settledPaymentAmount] - settled payment to reconcile against
 */
function allocateSettlement({ orderLines = [], feeBps = 0, settledPaymentAmount } = {}) {
  const bps = Number(feeBps);
  if (!Number.isInteger(bps) || bps < 0 || bps > 10000) {
    throw new TypeError('feeBps must be an integer between 0 and 10000');
  }
  if (!Array.isArray(orderLines) || orderLines.length === 0) {
    throw new TypeError('orderLines must be a non-empty array');
  }

  const allocations = orderLines.map((line) => {
    const orderId = Number(line.orderId);
    const farmId = Number(line.farmId);
    const grossCents = toCents(line.grossAmount);
    const feeCents = Math.floor((grossCents * bps) / 10000);
    const netCents = grossCents - feeCents;
    return {
      orderId,
      farmId,
      grossAmount: fromCents(grossCents),
      feeAmount: fromCents(feeCents),
      netAmount: fromCents(netCents),
      _grossCents: grossCents,
      _feeCents: feeCents,
      _netCents: netCents,
    };
  });

  const totalGrossCents = allocations.reduce((sum, a) => sum + a._grossCents, 0);
  const totalFeeCents = allocations.reduce((sum, a) => sum + a._feeCents, 0);
  const totalNetCents = allocations.reduce((sum, a) => sum + a._netCents, 0);
  const settledCents = settledPaymentAmount == null
    ? totalGrossCents
    : toCents(settledPaymentAmount);
  const reconciles = totalNetCents + totalFeeCents === settledCents;

  const byFarm = new Map();
  for (const allocation of allocations) {
    const entry = byFarm.get(allocation.farmId) || {
      farmId: allocation.farmId,
      grossCents: 0,
      feeCents: 0,
      netCents: 0,
      orderLines: 0,
    };
    entry.grossCents += allocation._grossCents;
    entry.feeCents += allocation._feeCents;
    entry.netCents += allocation._netCents;
    entry.orderLines += 1;
    byFarm.set(allocation.farmId, entry);
  }

  const farmSummary = Array.from(byFarm.values())
    .sort((a, b) => a.farmId - b.farmId)
    .map((entry) => ({
      farmId: entry.farmId,
      orderLines: entry.orderLines,
      grossAmount: fromCents(entry.grossCents),
      fees: fromCents(entry.feeCents),
      netAmount: fromCents(entry.netCents),
    }));

  return {
    feeBps: bps,
    allocations: allocations.map(({ _grossCents, _feeCents, _netCents, ...rest }) => rest),
    farmSummary,
    totals: {
      grossAmount: fromCents(totalGrossCents),
      fees: fromCents(totalFeeCents),
      netAmount: fromCents(totalNetCents),
      settledPaymentAmount: fromCents(settledCents),
    },
    reconciles,
  };
}

module.exports = {
  toCents,
  fromCents,
  allocateSettlement,
};

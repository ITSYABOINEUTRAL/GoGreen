/**
 * Tests for issue #419 — cooperative settlement allocation arithmetic.
 */

const { allocateSettlement } = require('../utils/cooperativeSettlement');

describe('cooperative settlement allocation', () => {
  it('allocates gross, fees, and net to each supplying farm', () => {
    const result = allocateSettlement({
      orderLines: [
        { orderId: 1, farmId: 10, grossAmount: 100 },
        { orderId: 2, farmId: 20, grossAmount: 50 },
      ],
      feeBps: 500,
      settledPaymentAmount: 150,
    });

    expect(result.allocations).toEqual([
      { orderId: 1, farmId: 10, grossAmount: 100, feeAmount: 5, netAmount: 95 },
      { orderId: 2, farmId: 20, grossAmount: 50, feeAmount: 2.5, netAmount: 47.5 },
    ]);
    expect(result.farmSummary).toEqual([
      { farmId: 10, orderLines: 1, grossAmount: 100, fees: 5, netAmount: 95 },
      { farmId: 20, orderLines: 1, grossAmount: 50, fees: 2.5, netAmount: 47.5 },
    ]);
    expect(result.totals).toEqual({
      grossAmount: 150,
      fees: 7.5,
      netAmount: 142.5,
      settledPaymentAmount: 150,
    });
    expect(result.reconciles).toBe(true);
  });

  it('groups multiple order lines from the same farm', () => {
    const result = allocateSettlement({
      orderLines: [
        { orderId: 1, farmId: 10, grossAmount: 10 },
        { orderId: 2, farmId: 10, grossAmount: 20 },
      ],
      feeBps: 250,
      settledPaymentAmount: 30,
    });
    expect(result.farmSummary).toHaveLength(1);
    expect(result.farmSummary[0]).toEqual({
      farmId: 10,
      orderLines: 2,
      grossAmount: 30,
      fees: 0.75,
      netAmount: 29.25,
    });
    expect(result.reconciles).toBe(true);
  });

  it('reports a mismatch when totals do not reconcile with the settled payment', () => {
    const result = allocateSettlement({
      orderLines: [{ orderId: 1, farmId: 10, grossAmount: 100 }],
      feeBps: 0,
      settledPaymentAmount: 99,
    });
    expect(result.reconciles).toBe(false);
  });

  it('uses integer-cent rounding so split fees reconcile exactly', () => {
    const result = allocateSettlement({
      orderLines: [
        { orderId: 1, farmId: 1, grossAmount: 0.1 },
        { orderId: 2, farmId: 2, grossAmount: 0.1 },
        { orderId: 3, farmId: 3, grossAmount: 0.1 },
      ],
      feeBps: 333,
    });
    expect(result.reconciles).toBe(true);
    expect(result.totals.netAmount + result.totals.fees).toBeCloseTo(0.3, 10);
  });

  it('rejects invalid fee rates and empty order lines', () => {
    expect(() => allocateSettlement({ orderLines: [], feeBps: 0 })).toThrow();
    expect(() => allocateSettlement({
      orderLines: [{ orderId: 1, farmId: 1, grossAmount: 1 }],
      feeBps: 10001,
    })).toThrow();
  });
});

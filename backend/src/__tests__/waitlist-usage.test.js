const { allocateWaitlistStock } = require('../examples/waitlist-usage');

describe('allocateWaitlistStock (FIFO restock allocation)', () => {
  const entries = [
    { id: 1, buyer_id: 101, quantity: 2 },
    { id: 2, buyer_id: 102, quantity: 3 },
    { id: 3, buyer_id: 103, quantity: 1 },
  ];

  test('allocates every entry when stock exactly covers all entries', () => {
    const { allocations, remainingStock } = allocateWaitlistStock(entries, 6);

    expect(allocations).toHaveLength(3);
    expect(allocations).toEqual([
      { buyer_id: 101, quantity: 2 },
      { buyer_id: 102, quantity: 3 },
      { buyer_id: 103, quantity: 1 },
    ]);
    expect(remainingStock).toBe(0);
  });

  test('allocates only the first N entries when stock is partial', () => {
    const { allocations, remainingStock } = allocateWaitlistStock(entries, 4);

    expect(allocations).toEqual([{ buyer_id: 101, quantity: 2 }]);
    expect(remainingStock).toBe(2);
  });

  test('skips entries that cannot be fully covered by remaining stock', () => {
    const { allocations, remainingStock } = allocateWaitlistStock(entries, 2);

    expect(allocations).toHaveLength(1);
    expect(allocations[0]).toEqual({ buyer_id: 101, quantity: 2 });
    expect(remainingStock).toBe(0);
  });

  test('returns no allocations and the full leftover when stock is zero', () => {
    const { allocations, remainingStock } = allocateWaitlistStock(entries, 0);

    expect(allocations).toEqual([]);
    expect(remainingStock).toBe(0);
  });

  test('handles an empty waitlist', () => {
    const { allocations, remainingStock } = allocateWaitlistStock([], 5);

    expect(allocations).toEqual([]);
    expect(remainingStock).toBe(5);
  });
});

'use strict';

jest.mock('../db/schema');

const WaitlistService = require('../services/WaitlistService');
const db = require('../db/schema');

const BUYER = { id: 123, role: 'buyer', is_active: true };
const PRODUCT = { id: 1, name: 'Apples', quantity: 0, is_active: true, max_quantity_per_order: null };

function enqueueBuyer() {
  db.query.mockResolvedValueOnce({ rows: [BUYER] });
}

function enqueueProduct(overrides = {}) {
  db.query.mockResolvedValueOnce({ rows: [{ ...PRODUCT, ...overrides }] });
}

function enqueueJoin({ product = PRODUCT, duplicate = [], position = 1 } = {}) {
  enqueueBuyer();
  enqueueProduct(product);
  db.query
    .mockResolvedValueOnce({ rows: duplicate })
    .mockResolvedValueOnce({ rows: [{ max_quantity_per_order: null }] })
    .mockResolvedValueOnce({ rows: [{ total_quantity: '0' }] })
    .mockResolvedValueOnce({ rows: [{ next_position: position }] })
    .mockResolvedValueOnce({
      rows: [{
        id: 1,
        buyer_id: BUYER.id,
        product_id: 1,
        quantity: 2,
        position,
        created_at: '2024-01-01T00:00:00.000Z',
      }],
    })
    .mockResolvedValueOnce({ rows: [{ total: String(position) }] });
}

describe('WaitlistService', () => {
  let service;

  beforeEach(() => {
    service = new WaitlistService();
    jest.clearAllMocks();
  });

  describe('joinWaitlist', () => {
    test('joins an active buyer to an out-of-stock product', async () => {
      enqueueJoin();

      const result = await service.joinWaitlist(BUYER.id, 1, 2);

      expect(result).toMatchObject({ success: true, position: 1, totalWaiting: 1 });
      expect(result.entry).toBeDefined();
    });

    test('rejects an in-stock product', async () => {
      enqueueBuyer();
      enqueueProduct({ quantity: 5 });

      const result = await service.joinWaitlist(BUYER.id, 1, 2);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/currently available for purchase/);
      expect(result.code).toBe('PRODUCT_IN_STOCK');
    });

    test('rejects a duplicate waitlist entry', async () => {
      enqueueBuyer();
      enqueueProduct();
      db.query.mockResolvedValueOnce({ rows: [{ id: 8, position: 2, created_at: '2024-01-01' }] });

      const result = await service.joinWaitlist(BUYER.id, 1, 2);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Already on waitlist/);
      expect(result.code).toBe('DUPLICATE_ENTRY');
    });

    test('rejects a missing product', async () => {
      enqueueBuyer();
      db.query.mockResolvedValueOnce({ rows: [] });

      const result = await service.joinWaitlist(BUYER.id, 999, 2);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Product not found');
      expect(result.code).toBe('PRODUCT_NOT_FOUND');
    });

    test('assigns the next FIFO position', async () => {
      enqueueJoin({ position: 3 });

      const result = await service.joinWaitlist(BUYER.id, 1, 2);

      expect(result.success).toBe(true);
      expect(result.position).toBe(3);
      expect(result.totalWaiting).toBe(3);
    });

    test('validates input before querying the database', async () => {
      const result = await service.joinWaitlist(-1, 1, 2);

      expect(result.success).toBe(false);
      expect(result.error).toContain('buyer_id must be a positive integer');
      expect(db.query).not.toHaveBeenCalled();
    });

    test('returns an internal error when position lookup fails', async () => {
      enqueueBuyer();
      enqueueProduct();
      db.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ max_quantity_per_order: null }] })
        .mockResolvedValueOnce({ rows: [{ total_quantity: '0' }] })
        .mockRejectedValueOnce(new Error('Database connection failed'));

      const result = await service.joinWaitlist(BUYER.id, 1, 2);

      expect(result).toMatchObject({ success: false, error: 'Failed to join waitlist', code: 'INTERNAL_ERROR' });
    });
  });

  describe('leaveWaitlist', () => {
    test('removes the entry and commits position updates', async () => {
      enqueueBuyer();
      db.query
        .mockResolvedValueOnce({ rows: [{ id: 1, position: 2 }] })
        .mockResolvedValueOnce({ rows: [] }) // BEGIN
        .mockResolvedValueOnce({ rows: [] }) // DELETE
        .mockResolvedValueOnce({ rows: [] }) // UPDATE positions
        .mockResolvedValueOnce({ rows: [] }); // COMMIT

      const result = await service.leaveWaitlist(BUYER.id, 1);

      expect(result.success).toBe(true);
      expect(result.message).toMatch(/Successfully left waitlist/);
      expect(db.query).toHaveBeenCalledWith(
        'UPDATE waitlist_entries SET position = position - 1 WHERE product_id = $1 AND position > $2 RETURNING id',
        [1, 2],
      );
      expect(db.query).toHaveBeenCalledWith('COMMIT');
    });

    test('rejects leaving when the buyer has no entry', async () => {
      enqueueBuyer();
      db.query.mockResolvedValueOnce({ rows: [] });

      const result = await service.leaveWaitlist(BUYER.id, 1);

      expect(result).toMatchObject({ success: false, error: 'Not on waitlist for this product', code: 'ENTRY_NOT_FOUND' });
    });
  });

  describe('getWaitlistStatus', () => {
    test('returns position and product count when the buyer is waiting', async () => {
      enqueueProduct();
      db.query
        .mockResolvedValueOnce({ rows: [{ position: 2 }] })
        .mockResolvedValueOnce({ rows: [{ total: '5' }] });

      const result = await service.getWaitlistStatus(BUYER.id, 1);

      expect(result).toMatchObject({ success: true, onWaitlist: true, position: 2, totalWaiting: 5 });
    });

    test('returns off-waitlist status when no entry exists', async () => {
      enqueueProduct();
      db.query
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{ total: '3' }] });

      const result = await service.getWaitlistStatus(BUYER.id, 1);

      expect(result).toMatchObject({ success: true, onWaitlist: false, totalWaiting: 3 });
      expect(result.position).toBeUndefined();
    });
  });

  describe('getBuyerWaitlistEntries', () => {
    test('returns active product entries for a valid buyer', async () => {
      enqueueBuyer();
      db.query.mockResolvedValueOnce({ rows: [{ id: 1, buyer_id: BUYER.id, product_id: 1, product_name: 'Apples' }] });

      const result = await service.getBuyerWaitlistEntries(BUYER.id);

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data[0].product_name).toBe('Apples');
    });
  });

  describe('getProductWaitlistEntries', () => {
    test('returns entries in FIFO order', async () => {
      enqueueProduct();
      db.query.mockResolvedValueOnce({ rows: [{ id: 1, position: 1 }, { id: 2, position: 2 }] });

      const result = await service.getProductWaitlistEntries(1);

      expect(result.success).toBe(true);
      expect(result.data.map(({ position }) => position)).toEqual([1, 2]);
    });

    test('passes the requested limit to the query', async () => {
      enqueueProduct();
      db.query.mockResolvedValueOnce({ rows: [] });

      await service.getProductWaitlistEntries(1, 5);

      expect(db.query).toHaveBeenCalledWith(expect.stringContaining('LIMIT $2'), [1, 5]);
    });
  });

  test('returns waitlist count as a number', async () => {
    enqueueProduct();
    db.query.mockResolvedValueOnce({ rows: [{ count: '7' }] });

    const result = await service.getWaitlistCount(1);

    expect(result).toMatchObject({ success: true, count: 7 });
  });

  test('recalculates positions in returned FIFO order', async () => {
    enqueueProduct();
    db.query
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 3 }, { id: 2 }] })
      .mockResolvedValue({ rows: [] });

    const result = await service.recalculatePositions(1);

    expect(result).toMatchObject({ success: true, updated: 3 });
    expect(db.query).toHaveBeenCalledWith('UPDATE waitlist_entries SET position = $1 WHERE id = $2', [1, 1]);
    expect(db.query).toHaveBeenCalledWith('UPDATE waitlist_entries SET position = $1 WHERE id = $2', [2, 3]);
    expect(db.query).toHaveBeenCalledWith('UPDATE waitlist_entries SET position = $1 WHERE id = $2', [3, 2]);
  });
});

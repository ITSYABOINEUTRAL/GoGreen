'use strict';

/**
 * Delivery windows (#336) against real databases: real migrations and routes, only
 * Stellar and mail stubbed. SQLite always runs. PostgreSQL runs when TEST_DATABASE_URL
 * or DATABASE_URL points at a server (the postgres CI job sets it), in a schema of its own.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { Pool } = require('pg');

const PG_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '';
const engines = PG_URL ? ['sqlite', 'postgres'] : ['sqlite'];
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(Date.now() + ms).toISOString();

const MIGRATIONS = path.join(__dirname, '../../migrations');

/**
 * The migrations before 055 do not build a new database: 046_order_line_fulfillment alters
 * a "returns" table that none of them creates, and many have only SQLite DDL. This writes
 * a copy that does build one, in the shape existing deployments have. Files with their own
 * variant for the engine, 055 included, are copied unchanged.
 */
function buildableMigrations(engine) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-windows-'));
  for (const file of fs.readdirSync(MIGRATIONS)) {
    let sql = fs.readFileSync(path.join(MIGRATIONS, file), 'utf8');
    if (file === '046_order_line_fulfillment.sql') {
      sql = `CREATE TABLE returns (id INTEGER PRIMARY KEY, order_id INTEGER);\n${sql}`;
    }
    if (engine === 'postgres' && file.endsWith('.sql')) {
      sql = sql
        .replace(/INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT/gi, 'SERIAL PRIMARY KEY')
        .replace(/\bDATETIME\b/gi, 'TIMESTAMPTZ');
      // bundles is created later, by 041.
      if (file.startsWith('021_add_bundle_id')) sql = sql.replace(/\s+REFERENCES bundles\s*\(id\) ON DELETE SET NULL/i, '');
    }
    fs.writeFileSync(path.join(dir, file), sql);
  }
  return dir;
}

describe.each(engines)('delivery windows on %s', (engine) => {
  const schema = `delivery_windows_${process.pid}`;
  let migrationsDir, realDb;
  let db, slots, stellar, app, admin, confirmPendingOrders;
  let farmer, otherFarmer, product, otherProduct, bundle;
  let buyers;

  const token = (user) => `Bearer ${jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET)}`;
  const as = (user, method, path, body) => {
    const req = request(app)[method](path).set('Authorization', token(user)).set('X-Idempotency-Key', crypto.randomUUID());
    return body ? req.send(body) : req;
  };
  const one = async (sql, params) => (await db.query(sql, params)).rows[0];
  const windowRow = (id) => one('SELECT * FROM delivery_windows WHERE id = $1', [id]);
  const taken = async (id) => (await windowRow(id)).reserved_count;
  const activeRows = async (id) => Number((await one(
    "SELECT COUNT(*) AS n FROM delivery_slot_reservations WHERE window_id = $1 AND status IN ('held','pending','confirmed')", [id])).n);
  const listed = async (user = farmer) => (await request(app).get(`/delivery-windows?farmer_id=${user.id}`)).body;

  async function addUser(name, role) {
    return one(
      `INSERT INTO users (name, email, password, role, stellar_public_key, stellar_secret_key)
       VALUES ($1, $2, 'x', $3, $4, 'S') RETURNING id, role, name`,
      [name, `${name}@test.dev`.toLowerCase(), role, `G${name}`]);
  }
  async function addProduct(owner, name) {
    return (await one(
      'INSERT INTO products (farmer_id, name, price, quantity) VALUES ($1, $2, 2, 100000) RETURNING id', [owner.id, name])).id;
  }
  /** Writes a window straight to the table, so tests can also create past or closed ones. */
  async function addWindow({ owner = farmer, start = 48 * HOUR, cutoff = 24 * HOUR, capacity = 1 } = {}) {
    return (await one(
      `INSERT INTO delivery_windows (farmer_id, starts_at, ends_at, cutoff_at, capacity, timezone)
       VALUES ($1, $2, $3, $4, $5, 'Africa/Lagos') RETURNING id`,
      [owner.id, iso(start), iso(start + 2 * HOUR), iso(cutoff), capacity])).id;
  }
  const order = (buyer, body) => as(buyer, 'post', '/orders', { product_id: product, quantity: 1, ...body });

  beforeAll(async () => {
    jest.resetModules();
    if (engine === 'postgres') {
      admin = new Pool({ connectionString: PG_URL, max: 1 });
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.query(`CREATE SCHEMA ${schema}`);
      const url = new URL(PG_URL);
      url.searchParams.set('options', `-c search_path=${schema}`);
      process.env.DATABASE_URL = url.toString();
    } else {
      process.env.DATABASE_URL = '';
      jest.doMock('better-sqlite3', () => {
        const Real = jest.requireActual('better-sqlite3');
        return jest.fn(() => new Real(':memory:'));
      });
    }
    migrationsDir = buildableMigrations(engine);
    jest.doMock('../db/migrationRunner', () => {
      const real = jest.requireActual('../db/migrationRunner');
      return { ...real, runMigrations: (database) => real.runMigrations(database, migrationsDir) };
    });
    jest.doMock('../db/schema', () => jest.requireActual('../db/schema'));
    jest.doMock('../utils/crypto', () => ({ decryptUserSecretKey: async () => 'S' }));
    db = require('../db/schema');
    await db.ready;
    realDb = { ...db };
    slots = require('../services/deliverySlots');
    stellar = require('../utils/stellar');
    stellar.findIncomingPaymentsByMemo = jest.fn();
    ({ confirmPendingOrders } = require('../jobs/confirmPayments'));
    app = express();
    app.use(express.json());
    app.use('/orders', require('../routes/orders'));
    app.use('/bundles', require('../routes/bundles'));
    app.use('/delivery-windows', require('../routes/deliveryWindows'));

    farmer = await addUser('Farmer', 'farmer');
    otherFarmer = await addUser('Other', 'farmer');
    buyers = [];
    for (let i = 0; i < 20; i++) buyers.push(await addUser(`Buyer${i}`, 'buyer'));
    product = await addProduct(farmer, 'Carrots');
    otherProduct = await addProduct(otherFarmer, 'Beans');
    bundle = (await one("INSERT INTO bundles (farmer_id, name, price) VALUES ($1, 'Box', 5) RETURNING id", [farmer.id])).id;
    for (const id of [product, await addProduct(farmer, 'Leeks')]) {
      await db.query('INSERT INTO bundle_items (bundle_id, product_id, quantity) VALUES ($1, $2, 1)', [bundle, id]);
    }
  }, 60000);

  beforeEach(async () => {
    Object.assign(db, realDb); // jest.setup.js swaps in mocks before every test
    stellar.sendPayment.mockReset().mockResolvedValue('TX');
    stellar.getBalance.mockReset().mockResolvedValue(1000);
    stellar.findIncomingPaymentsByMemo.mockReset().mockResolvedValue(new Map());
    // Windows from earlier tests would otherwise make a slot compulsory.
    await db.query('UPDATE delivery_windows SET active = $1', [db.isPostgres ? false : 0]);
  });

  afterAll(async () => {
    fs.rmSync(migrationsDir, { recursive: true, force: true });
    if (engine === 'postgres') {
      await require('../db/postgres').end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  }, 60000);

  describe('listing', () => {
    it('shows buyers only future windows, before the cutoff, with capacity left', async () => {
      const open = await addWindow({ capacity: 2 });
      const full = await addWindow({ capacity: 1 });
      await addWindow({ start: -HOUR, cutoff: -2 * HOUR }); // earlier today
      await addWindow({ start: HOUR, cutoff: -60 * 1000 }); // cutoff passed a minute ago
      const closed = await addWindow();
      await as(farmer, 'patch', `/delivery-windows/${closed}`, { active: false }).expect(200);
      await slots.holdSlot({ windowId: full, buyerId: buyers[0].id });
      await slots.holdSlot({ windowId: open, buyerId: buyers[0].id });

      const body = await listed();
      expect(body.data.map((w) => [w.id, w.remaining])).toEqual([[open, 1]]);
      expect(body.data[0].timezone).toBe('Africa/Lagos');
      expect(body.selection_required).toBe(true);
    });

    it('says a slot is still required when every window is full, and not when none is published', async () => {
      expect(await listed()).toMatchObject({ selection_required: false, data: [] });
      const id = await addWindow();
      await slots.holdSlot({ windowId: id, buyerId: buyers[0].id });
      expect(await listed()).toMatchObject({ selection_required: true, data: [] });
    });
  });

  describe('publishing', () => {
    const valid = () => ({ starts_at: iso(48 * HOUR), ends_at: iso(50 * HOUR), cutoff_at: iso(24 * HOUR), capacity: 3, timezone: 'Africa/Nairobi' });

    it('lets a farmer publish a window and buyers see it', async () => {
      const res = await as(farmer, 'post', '/delivery-windows', valid()).expect(201);
      expect((await listed()).data).toEqual([expect.objectContaining({ id: res.body.data.id, remaining: 3, timezone: 'Africa/Nairobi' })]);
    });

    it.each([
      ['a cutoff after the start', { cutoff_at: iso(49 * HOUR) }],
      ['a past cutoff', { cutoff_at: iso(-HOUR) }],
      ['an end before the start', { ends_at: iso(47 * HOUR) }],
      ['a time without an offset', { starts_at: '2099-01-01T10:00' }],
      ['an unknown time zone', { timezone: 'Mars/Olympus' }],
      ['a fractional capacity', { capacity: 1.5 }],
      ['zero capacity', { capacity: 0 }],
    ])('rejects %s', async (_name, change) => {
      const res = await as(farmer, 'post', '/delivery-windows', { ...valid(), ...change });
      expect([res.status, res.body.code]).toEqual([400, 'validation_error']);
    });

    it('keeps buyers from publishing and other farmers from editing', async () => {
      await as(buyers[0], 'post', '/delivery-windows', valid()).expect(403);
      const id = await addWindow();
      await as(otherFarmer, 'patch', `/delivery-windows/${id}`, { capacity: 5 }).expect(404);
    });

    it('protects booked slots when a window is edited', async () => {
      const id = await addWindow({ capacity: 3 });
      await order(buyers[0], { delivery_window_id: id }).expect(201);
      await order(buyers[1], { delivery_window_id: id }).expect(201);
      const edit = (body) => as(farmer, 'patch', `/delivery-windows/${id}`, body);
      expect((await edit({ capacity: 1 })).body.code).toBe('capacity_below_reserved');
      expect((await edit({ starts_at: iso(49 * HOUR) })).body.code).toBe('window_has_bookings');
      expect((await edit({ capacity: 2 })).body.data).toMatchObject({ capacity: 2, reserved_count: 2 });
    });
  });

  describe('holds', () => {
    it('gives a buyer one hold per window and frees it on release', async () => {
      const id = await addWindow({ capacity: 2 });
      const first = await as(buyers[0], 'post', `/delivery-windows/${id}/reservations`).expect(201);
      const again = await as(buyers[0], 'post', `/delivery-windows/${id}/reservations`).expect(201);
      expect(again.body.reservation_id).toBe(first.body.reservation_id);
      expect(await taken(id)).toBe(1);
      await as(buyers[1], 'delete', `/delivery-windows/reservations/${first.body.reservation_id}`).expect(404);
      await as(buyers[0], 'delete', `/delivery-windows/reservations/${first.body.reservation_id}`).expect(200);
      expect(await taken(id)).toBe(0);
    });

    it('never holds past the cutoff', async () => {
      const id = await addWindow({ cutoff: 60 * 1000 });
      const hold = await slots.holdSlot({ windowId: id, buyerId: buyers[0].id });
      expect(new Date(hold.expires_at).getTime()).toBe(new Date((await windowRow(id)).cutoff_at).getTime());
    });

    it('expires: the slot is free at once, the old hold is refused and the job returns it once', async () => {
      const id = await addWindow();
      const hold = await slots.holdSlot({ windowId: id, buyerId: buyers[0].id });
      await db.query('UPDATE delivery_slot_reservations SET expires_at = $1 WHERE id = $2', [iso(-1000), hold.id]);
      expect((await listed()).data).toEqual([expect.objectContaining({ id, remaining: 1 })]);
      const late = await order(buyers[0], { delivery_reservation_id: hold.id });
      expect([late.status, late.body.code]).toEqual([409, 'delivery_reservation_expired']);

      const second = await slots.holdSlot({ windowId: id, buyerId: buyers[1].id });
      expect(await taken(id)).toBe(1);
      await db.query('UPDATE delivery_slot_reservations SET expires_at = $1 WHERE id = $2', [iso(-1000), second.id]);
      expect(await slots.releaseExpiredHolds()).toBe(1);
      expect(await slots.releaseExpiredHolds()).toBe(0);
      expect(await taken(id)).toBe(0);
    });
  });

  describe('checkout', () => {
    it('refuses a delivery order without a slot on every checkout path', async () => {
      await addWindow();
      const attempts = [
        order(buyers[0], {}),
        order(buyers[0], { payment_method: 'sep7' }),
        as(buyers[0], 'post', '/orders', { bundle_id: bundle }),
        as(buyers[0], 'post', '/bundles/purchase', { bundle_id: bundle }),
      ];
      for (const attempt of attempts) {
        const res = await attempt;
        expect([res.status, res.body.code]).toEqual([409, 'delivery_window_required']);
      }
      expect(stellar.sendPayment).not.toHaveBeenCalled();
    });

    it('still takes unscheduled orders for farmers without windows, and refuses another farmer\'s window', async () => {
      const id = await addWindow();
      await order(buyers[0], { product_id: otherProduct }).expect(201);
      const res = await order(buyers[0], { product_id: otherProduct, delivery_window_id: id });
      expect([res.status, res.body.code]).toEqual([409, 'delivery_window_unavailable']);
    });

    it('confirms the slot when paid and shows it to the buyer and the farmer', async () => {
      const id = await addWindow();
      const placed = await order(buyers[2], { delivery_window_id: id }).expect(201);
      const start = new Date((await windowRow(id)).starts_at).getTime();
      const find = (res) => res.body.data.find((o) => o.id === placed.body.orderId);
      for (const row of [find(await as(buyers[2], 'get', '/orders')), find(await as(farmer, 'get', '/orders/sales?limit=100'))]) {
        expect(row).toMatchObject({ delivery_window_timezone: 'Africa/Lagos', delivery_slot_status: 'confirmed' });
        expect(new Date(row.delivery_window_starts_at).getTime()).toBe(start);
      }
      const mine = (await as(farmer, 'get', '/delivery-windows/mine')).body.data.find((w) => w.id === id);
      expect(mine).toMatchObject({ remaining: 0, bookings: [{ buyer_name: 'Buyer2', status: 'confirmed', orders: [{ id: placed.body.orderId, name: 'Carrots', kind: 'order' }] }] });
      await as(buyers[2], 'get', '/delivery-windows/mine').expect(403);
    });

    it('releases the slot when the payment fails', async () => {
      const id = await addWindow();
      stellar.sendPayment.mockRejectedValue(new Error('no'));
      await order(buyers[0], { delivery_window_id: id }).expect(402);
      expect(await taken(id)).toBe(0);
      await as(buyers[0], 'post', '/orders', { bundle_id: bundle, delivery_window_id: id }).expect(402);
      expect(await taken(id)).toBe(0);
      await as(buyers[0], 'post', '/bundles/purchase', { bundle_id: bundle, delivery_window_id: id }).expect(402);
      expect(await taken(id)).toBe(0);
    });

    it('releases the slot when the stock runs out', async () => {
      const id = await addWindow();
      const scarce = await addProduct(farmer, 'Rare');
      const hold = await slots.holdSlot({ windowId: id, buyerId: buyers[0].id });
      await order(buyers[0], { product_id: scarce, quantity: 1, reservation_id: crypto.randomUUID(), delivery_reservation_id: hold.id }).expect(409);
      expect(await taken(id)).toBe(1); // the buyer's own hold survives a failed line
      await slots.releaseHold(hold.id, buyers[0].id);
      await order(buyers[0], { product_id: scarce, quantity: 1, reservation_id: crypto.randomUUID(), delivery_window_id: id }).expect(409);
      expect(await taken(id)).toBe(0);
    });

    it('uses one slot for a cart: lines share the hold, and a failed line does not lose it', async () => {
      const id = await addWindow();
      const { body: hold } = await as(buyers[3], 'post', `/delivery-windows/${id}/reservations`).expect(201);
      const line = () => order(buyers[3], { delivery_reservation_id: hold.reservation_id });
      stellar.sendPayment.mockRejectedValueOnce(new Error('no'));
      await line().expect(402);
      await line().expect(201);
      await line().expect(201);
      expect(await taken(id)).toBe(1);
      await order(buyers[4], { delivery_reservation_id: hold.reservation_id }).expect(409); // not theirs
      await as(buyers[3], 'delete', `/delivery-windows/reservations/${hold.reservation_id}`).expect(200);
      expect(await taken(id)).toBe(1); // paid orders keep it
      // Once checkout time is over the paid slot cannot carry further orders.
      await db.query('UPDATE delivery_slot_reservations SET expires_at = $1 WHERE id = $2', [iso(-1000), hold.reservation_id]);
      await line().expect(409);
    });

    it('takes one slot for a bundle on both bundle routes', async () => {
      const id = await addWindow({ capacity: 2 });
      await as(buyers[5], 'post', '/orders', { bundle_id: bundle, delivery_window_id: id }).expect(200);
      expect(await taken(id)).toBe(1);
      await as(buyers[5], 'post', '/bundles/purchase', { bundle_id: bundle, delivery_window_id: id }).expect(200);
      expect(await taken(id)).toBe(2);
      const [bought] = (await as(buyers[5], 'get', '/bundles/orders')).body.data;
      expect(bought).toMatchObject({ delivery_window_timezone: 'Africa/Lagos', delivery_slot_status: 'confirmed' });
      const mine = (await as(farmer, 'get', '/delivery-windows/mine')).body.data.find((w) => w.id === id);
      expect(mine.bookings.map((b) => b.orders.map((o) => o.kind))).toEqual([['order', 'order'], ['bundle']]);
    });

    it('lets bundle buyers pick up instead only when the farmer offers it', async () => {
      await addWindow();
      const pickup = () => as(buyers[5], 'post', '/bundles/purchase', { bundle_id: bundle, fulfillment_method: 'pickup' });
      await pickup().expect(409);
      await as(farmer, 'put', '/delivery-windows/settings', { pickup_enabled: true, delivery_enabled: true }).expect(200);
      await pickup().expect(200);
      await as(buyers[5], 'post', '/orders', { bundle_id: bundle, fulfillment_method: 'pickup' }).expect(200);
    });
  });

  describe('payment links (SEP-0007)', () => {
    const placeLink = async (buyer, id) =>
      (await order(buyer, { delivery_window_id: id, payment_method: 'sep7' }).expect(200)).body.orderId;
    const status = async (orderId) => (await one(
      'SELECT r.status FROM delivery_slot_reservations r JOIN orders o ON o.delivery_reservation_id = r.id WHERE o.id = $1', [orderId])).status;

    it('keeps the slot while unpaid, then confirms it on payment', async () => {
      const id = await addWindow();
      const orderId = await placeLink(buyers[0], id);
      expect(await status(orderId)).toBe('pending');
      await order(buyers[1], { delivery_window_id: id }).expect(409);
      stellar.findIncomingPaymentsByMemo.mockResolvedValue(new Map([[`order:${orderId}`, 'TX9']]));
      await confirmPendingOrders();
      expect(await status(orderId)).toBe('confirmed');
      expect(await taken(id)).toBe(1);
    });

    it('releases the slot when the link expires unpaid', async () => {
      const id = await addWindow();
      const orderId = await placeLink(buyers[0], id);
      await db.query('UPDATE orders SET created_at = $1 WHERE id = $2', [iso(-31 * 60 * 1000), orderId]);
      await confirmPendingOrders();
      expect(await status(orderId)).toBe('released');
      expect(await taken(id)).toBe(0);
      // Funding escrow for it now would deliver into a slot it no longer has.
      const res = await as(buyers[0], 'post', `/orders/${orderId}/escrow`);
      expect([res.status, res.body.code]).toEqual([409, 'delivery_window_unavailable']);
    });

    it('releases the slot when the buyer cancels', async () => {
      const id = await addWindow();
      const orderId = await placeLink(buyers[0], id);
      await as(buyers[0], 'post', `/orders/${orderId}/cancel`).expect(200);
      expect(await taken(id)).toBe(0);
    });

    it('confirms on escrow funding and releases on refund', async () => {
      const id = await addWindow();
      const orderId = await placeLink(buyers[0], id);
      await as(buyers[0], 'post', `/orders/${orderId}/escrow`).expect(200);
      expect(await status(orderId)).toBe('confirmed');
      await as(buyers[0], 'post', `/orders/${orderId}/refund`).expect(200);
      expect(await status(orderId)).toBe('released');
      expect(await taken(id)).toBe(0);
    });
  });

  describe('concurrency', () => {
    it('never sells more slots than the capacity, whatever checkout path is used', async () => {
      const capacity = 3;
      const id = await addWindow({ capacity });
      // Payments that overlap: every request is in flight at the same time.
      stellar.sendPayment.mockImplementation(() => new Promise((resolve) => { setTimeout(() => resolve('TX'), 20); }));
      const results = await Promise.all(buyers.map(async (buyer, i) => {
        if (i % 4 === 0) return order(buyer, { delivery_window_id: id });
        if (i % 4 === 1) return as(buyer, 'post', '/orders', { bundle_id: bundle, delivery_window_id: id });
        if (i % 4 === 2) return as(buyer, 'post', '/bundles/purchase', { bundle_id: bundle, delivery_window_id: id });
        const hold = await as(buyer, 'post', `/delivery-windows/${id}/reservations`);
        return hold.status === 201 ? order(buyer, { delivery_reservation_id: hold.body.reservation_id }) : hold;
      }));
      const won = results.filter((r) => r.status < 300);
      const lost = results.filter((r) => r.status >= 300);
      expect(won).toHaveLength(capacity);
      expect(new Set(lost.map((r) => `${r.status} ${r.body.code}`))).toEqual(new Set(['409 delivery_window_unavailable']));
      expect(stellar.sendPayment).toHaveBeenCalledTimes(capacity);
      expect(await taken(id)).toBe(capacity);
      expect(await activeRows(id)).toBe(capacity);
    }, 30000);

    it('keeps the counter equal to the live reservations through holds, releases and expiry', async () => {
      const capacity = 4;
      const id = await addWindow({ capacity });
      let peak = 0;
      await Promise.all(buyers.map(async (buyer, i) => {
        for (let round = 0; round < 3; round++) {
          let hold;
          try { hold = await slots.holdSlot({ windowId: id, buyerId: buyer.id }); } catch (e) {
            if (e.code !== 'delivery_window_unavailable') throw e;
            continue;
          }
          peak = Math.max(peak, await taken(id));
          if (i % 2) await Promise.all([slots.releaseHold(hold.id, buyer.id), slots.releaseHold(hold.id, buyer.id)]);
          else await db.query('UPDATE delivery_slot_reservations SET expires_at = $1 WHERE id = $2', [iso(-1000), hold.id]);
        }
      }));
      expect(peak).toBeLessThanOrEqual(capacity);
      expect(await taken(id)).toBe(await activeRows(id));
      await Promise.all([slots.releaseExpiredHolds(), slots.releaseExpiredHolds()]);
      expect([await taken(id), await activeRows(id)]).toEqual([0, 0]);
    }, 30000);
  });

  it('migration 055 rolls back, and re-applying it rebuilds the slots of existing orders', async () => {
    const id = await addWindow({ capacity: 5 });
    const paid = (await order(buyers[0], { delivery_window_id: id }).expect(201)).body.orderId;
    const dead = (await order(buyers[1], { delivery_window_id: id }).expect(201)).body.orderId;
    await db.exec(fs.readFileSync(path.join(MIGRATIONS, '055_delivery_slot_reservations.undo.sql'), 'utf8'));
    await expect(db.query('SELECT delivery_reservation_id FROM orders')).rejects.toThrow();
    await db.query("UPDATE orders SET status = 'failed' WHERE id = $1", [dead]);
    // The old code never gave this slot back.
    expect(await taken(id)).toBe(2);
    await db.exec(fs.readFileSync(path.join(MIGRATIONS, `055_delivery_slot_reservations.${db.isPostgres ? 'postgres' : 'sql'}`), 'utf8'));
    expect(await taken(id)).toBe(1);
    expect(await one('SELECT delivery_reservation_id FROM orders WHERE id = $1', [paid])).toEqual({ delivery_reservation_id: `order-${paid}` });
  });
});

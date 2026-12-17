import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { buildTestApp, closeTestDb, connectTestDb, login, seedFixture, type Client, type Fixture } from './support/harness.js';
import { Inventory, Movement, Reservation } from '../src/modules/inventory/inventory.models.js';
import { reconcilePosition } from '../src/modules/inventory/inventory.module.js';
import { oid } from '../src/platform/pagination.js';

let app: Express;
let fx: Fixture;
let admin: Client;
let blr: Client;
let pnq: Client;

const balance = (w: string, m: string) => Inventory.findOne({ warehouseId: oid(w), materialId: oid(m), lotKey: 'UNTRACKED' }).lean();
const act = (c: Client, id: string, action: string, body: Record<string, unknown>, key?: string) =>
  c.post(`/api/v1/transfers/${id}/actions/${action}`, body, key ? { idempotencyKey: key } : undefined);

async function request(quantity: number, src = fx.warehouses.blr, dst = fx.warehouses.pnq) {
  const res = await admin.post('/api/v1/transfers', { sourceWarehouseId: src, destinationWarehouseId: dst, lines: [{ materialId: fx.materials.bearing, quantity }] });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; version: number; lines: { lineId: string }[] };
}

async function setStock(warehouseId: string, quantity: number) {
  const pos = await balance(warehouseId, fx.materials.bearing);
  const res = await admin.post('/api/v1/inventory/adjustments', {
    warehouseId,
    materialId: fx.materials.bearing,
    type: pos ? 'CYCLE_COUNT' : 'OPENING_BALANCE',
    quantity,
    reason: 'Reset for concurrency scenario',
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

beforeAll(async () => {
  await connectTestDb();
  fx = await seedFixture();
  app = buildTestApp();
  [admin, blr, pnq] = await Promise.all([login(app, fx.users.admin.email), login(app, fx.users.blrManager.email), login(app, fx.users.pnqManager.email)]);
});
afterAll(closeTestDb);

describe('concurrent inventory competition', () => {
  it('lets only one of two approvals reserve the same available stock', async () => {
    await setStock(fx.warehouses.blr, 100);
    const a = await request(80);
    const b = await request(80);
    const results = await Promise.all([act(blr, a.id, 'approve', { expectedVersion: a.version }), act(blr, b.id, 'approve', { expectedVersion: b.version })]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(loser.body.error.code).toBe('INSUFFICIENT_STOCK');
    const pos = await balance(fx.warehouses.blr, fx.materials.bearing);
    expect(pos).toMatchObject({ onHand: 100, reserved: 80 });
    expect(pos!.onHand - pos!.reserved).toBe(20);
  });

  it('never over-reserves under a burst of ten competing approvals', async () => {
    await admin.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_RECEIPT', quantity: 400, reason: 'Top-up' });
    const before = await balance(fx.warehouses.blr, fx.materials.bearing);
    const available = before!.onHand - before!.reserved; // 420
    const transfers = [];
    for (let i = 0; i < 10; i++) transfers.push(await request(100));
    const results = await Promise.all(transfers.map((t) => act(blr, t.id, 'approve', { expectedVersion: t.version })));
    const ok = results.filter((r) => r.status === 200).length;
    expect(ok).toBe(Math.floor(available / 100));
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    const after = await balance(fx.warehouses.blr, fx.materials.bearing);
    expect(after!.reserved).toBe(before!.reserved + ok * 100);
    expect(after!.reserved).toBeLessThanOrEqual(after!.onHand);
    expect((await reconcilePosition(after!)).consistent).toBe(true);
  });
});

describe('duplicate commands', () => {
  it('approves exactly once when the same transfer is approved concurrently with different keys', async () => {
    await setStock(fx.warehouses.blr, 2000);
    const t = await request(50);
    const before = await balance(fx.warehouses.blr, fx.materials.bearing);
    const results = await Promise.all(Array.from({ length: 5 }, () => act(blr, t.id, 'approve', { expectedVersion: t.version })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect((await balance(fx.warehouses.blr, fx.materials.bearing))!.reserved).toBe(before!.reserved + 50);
    expect(await Reservation.countDocuments({ transferId: oid(t.id) })).toBe(1);
  });

  it('returns one committed result to concurrent retries sharing an idempotency key', async () => {
    const t = await request(30);
    const key = randomUUID();
    const results = await Promise.all(Array.from({ length: 4 }, () => act(blr, t.id, 'approve', { expectedVersion: t.version }, key)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(new Set(results.map((r) => r.body.version)).size).toBe(1);
    expect(await Reservation.countDocuments({ transferId: oid(t.id) })).toBe(1);
  });

  it('completes exactly once under concurrent completion requests', async () => {
    const t = await request(40);
    const a = await act(blr, t.id, 'approve', { expectedVersion: t.version });
    const d = await act(blr, t.id, 'dispatch', { expectedVersion: a.body.version });
    const r = await act(pnq, t.id, 'receive', { expectedVersion: d.body.version, lines: [{ lineId: t.lines[0]!.lineId, receivedQuantity: 40 }] });
    const src = await balance(fx.warehouses.blr, fx.materials.bearing);
    const results = await Promise.all(Array.from({ length: 6 }, () => act(pnq, t.id, 'complete', { expectedVersion: r.body.version })));
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
    const after = await balance(fx.warehouses.blr, fx.materials.bearing);
    expect(src!.onHand - after!.onHand).toBe(40);
    expect(await Movement.countDocuments({ transferId: oid(t.id), type: 'TRANSFER_OUT' })).toBe(1);
    expect(await Movement.countDocuments({ transferId: oid(t.id), type: 'TRANSFER_IN' })).toBe(1);
  });
});

describe('conflicting commands', () => {
  it('resolves a cancel/dispatch race to exactly one outcome with consistent stock', async () => {
    const t = await request(25);
    const a = await act(blr, t.id, 'approve', { expectedVersion: t.version });
    const before = await balance(fx.warehouses.blr, fx.materials.bearing);
    const [cancel, dispatch] = await Promise.all([
      act(blr, t.id, 'cancel', { expectedVersion: a.body.version, reason: 'Race test' }),
      act(blr, t.id, 'dispatch', { expectedVersion: a.body.version }),
    ]);
    expect([cancel.status, dispatch.status].sort()).toEqual([200, 409]);
    const after = await balance(fx.warehouses.blr, fx.materials.bearing);
    if (cancel.status === 200) {
      expect(after!.reserved).toBe(before!.reserved - 25);
    } else {
      expect(after!.reserved).toBe(before!.reserved);
    }
    expect((await reconcilePosition(after!)).consistent).toBe(true);
  });

  it('creates exactly one destination position when two transfers complete into a new site concurrently', async () => {
    const legs = [await request(10, fx.warehouses.blr, fx.warehouses.del), await request(15, fx.warehouses.blr, fx.warehouses.del)];
    const ready: { id: string; version: number }[] = [];
    for (const t of legs) {
      const a = await act(blr, t.id, 'approve', { expectedVersion: t.version });
      expect(a.status).toBe(200);
      const d = await act(blr, t.id, 'dispatch', { expectedVersion: a.body.version });
      const r = await act(admin, t.id, 'receive', { expectedVersion: d.body.version, lines: [{ lineId: t.lines[0]!.lineId, receivedQuantity: t.id === legs[0]!.id ? 10 : 15 }] });
      ready.push({ id: t.id, version: r.body.version });
    }
    // Approval pre-creates the destination position; delete it to force a creation race at completion.
    await Inventory.deleteMany({ warehouseId: oid(fx.warehouses.del) });
    const results = await Promise.all(ready.map((t) => act(admin, t.id, 'complete', { expectedVersion: t.version })));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const rows = await Inventory.find({ warehouseId: oid(fx.warehouses.del), materialId: oid(fx.materials.bearing) }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.onHand).toBe(25);
  });

  it('keeps every position invariant after all races', async () => {
    for (const p of await Inventory.find({ warehouseId: { $ne: oid(fx.warehouses.del) } }).lean()) {
      expect(p.reserved).toBeGreaterThanOrEqual(0);
      expect(p.reserved).toBeLessThanOrEqual(p.onHand);
      const active = await Reservation.aggregate<{ q: number }>([{ $match: { inventoryId: p._id, status: 'ACTIVE' } }, { $group: { _id: null, q: { $sum: '$quantity' } } }]);
      expect(active[0]?.q ?? 0).toBe(p.reserved);
      expect((await reconcilePosition(p)).consistent).toBe(true);
    }
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { buildTestApp, closeTestDb, connectTestDb, login, seedFixture, type Client, type Fixture } from './support/harness.js';
import { Inventory, Movement, Reservation } from '../src/modules/inventory/inventory.models.js';
import { OutboxEvent } from '../src/platform/outbox.js';
import { AuditEvent } from '../src/platform/audit.js';
import { faultInjection } from '../src/modules/transfer/transfer.commands.js';
import { reconcilePosition } from '../src/modules/inventory/inventory.module.js';
import { oid } from '../src/platform/pagination.js';

let app: Express;
let fx: Fixture;
let admin: Client;
let blr: Client;
let pnq: Client;
let pnqOp: Client;
let maa: Client;
let auditor: Client;

const balance = async (warehouseId: string, materialId: string, lotKey = 'UNTRACKED') =>
  Inventory.findOne({ warehouseId: oid(warehouseId), materialId: oid(materialId), lotKey }).lean();

async function openingBalance(client: Client, warehouseId: string, materialId: string, quantity: number, lotNumber?: string) {
  const res = await client.post('/api/v1/inventory/adjustments', { warehouseId, materialId, type: 'OPENING_BALANCE', quantity, reason: 'Initial stock count', ...(lotNumber ? { lotNumber } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function act(client: Client, id: string, action: string, body: Record<string, unknown>, key?: string) {
  return client.post(`/api/v1/transfers/${id}/actions/${action}`, body, key ? { idempotencyKey: key } : undefined);
}

beforeAll(async () => {
  await connectTestDb();
  fx = await seedFixture();
  app = buildTestApp();
  [admin, blr, pnq, pnqOp, maa, auditor] = await Promise.all([
    login(app, fx.users.admin.email),
    login(app, fx.users.blrManager.email),
    login(app, fx.users.pnqManager.email),
    login(app, fx.users.pnqOperator.email),
    login(app, fx.users.maaManager.email),
    login(app, fx.users.auditor.email),
  ]);
  await openingBalance(blr, fx.warehouses.blr, fx.materials.bearing, 1000);
  await openingBalance(pnq, fx.warehouses.pnq, fx.materials.bearing, 200);
});

afterAll(closeTestDb);

describe('authentication and request security', () => {
  it('rejects unauthenticated requests', async () => {
    const res = await (await import('supertest')).default(app).get('/api/v1/transfers');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    expect(res.body.error.requestId).toBeTruthy();
  });
  it('rejects wrong passwords with a generic message', async () => {
    const res = await (await import('supertest')).default(app).post('/api/v1/auth/login').send({ email: fx.users.admin.email, password: 'nope-nope-nope' });
    expect(res.status).toBe(401);
    expect(res.body.error.message).toBe('Email or password is incorrect');
  });
  it('requires a CSRF token on mutations', async () => {
    const res = await blr.agent.post('/api/v1/warehouses').send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_FAILED');
  });
  it('rejects Mongo operator injection in bodies', async () => {
    const res = await (await import('supertest')).default(app).post('/api/v1/auth/login').send({ email: { $gt: '' }, password: { $gt: '' } });
    expect(res.status).toBe(400);
  });
  it('requires idempotency keys for stock-affecting commands', async () => {
    const res = await blr.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_RECEIPT', quantity: 1, reason: 'x x x' }, { idempotencyKey: null });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

describe('stock adjustments', () => {
  it('records opening balances with a ledger entry and audit', async () => {
    const pos = await balance(fx.warehouses.blr, fx.materials.bearing);
    expect(pos).toMatchObject({ onHand: 1000, reserved: 0 });
    expect(await Movement.countDocuments({ inventoryId: pos!._id })).toBe(1);
    expect(await AuditEvent.countDocuments({ entityId: pos!._id, action: 'inventory.opening_balance' })).toBe(1);
  });
  it('forbids operators and out-of-scope managers', async () => {
    const op = await pnqOp.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.pnq, materialId: fx.materials.bearing, type: 'GOODS_RECEIPT', quantity: 5, reason: 'Receipt' });
    expect(op.status).toBe(403);
    const other = await pnq.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_RECEIPT', quantity: 5, reason: 'Receipt' });
    expect(other.status).toBe(403);
    expect((await balance(fx.warehouses.blr, fx.materials.bearing))!.onHand).toBe(1000);
  });
  it('rejects a second opening balance and negative stock', async () => {
    const again = await blr.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'OPENING_BALANCE', quantity: 5, reason: 'Again' });
    expect(again.status).toBe(409);
    const issue = await blr.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_ISSUE', quantity: 5000, reason: 'Too much' });
    expect(issue.status).toBe(409);
    expect(issue.body.error.code).toBe('INSUFFICIENT_STOCK');
  });
  it('requires lot numbers for lot-tracked materials and stores decimal units exactly', async () => {
    const noLot = await admin.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.steel, type: 'OPENING_BALANCE', quantity: 12_500, reason: 'Coil' });
    expect(noLot.status).toBe(400);
    await openingBalance(admin, fx.warehouses.blr, fx.materials.steel, 12_500, 'HT-2291');
    expect((await balance(fx.warehouses.blr, fx.materials.steel, 'HT-2291'))!.onHand).toBe(12_500);
  });
  it('replays an adjustment retried with the same idempotency key', async () => {
    const key = randomUUID();
    const body = { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_RECEIPT', quantity: 10, reason: 'Supplier GRN 1' };
    const first = await blr.post('/api/v1/inventory/adjustments', body, { idempotencyKey: key });
    const second = await blr.post('/api/v1/inventory/adjustments', body, { idempotencyKey: key });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.movement.id).toBe(first.body.movement.id);
    const reused = await blr.post('/api/v1/inventory/adjustments', { ...body, quantity: 11 }, { idempotencyKey: key });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    // Bring Bengaluru back to exactly 1000 for the worked example.
    const back = await blr.post('/api/v1/inventory/adjustments', { ...body, type: 'GOODS_ISSUE', reason: 'Issue to line' });
    expect(back.status).toBe(201);
    expect((await balance(fx.warehouses.blr, fx.materials.bearing))!.onHand).toBe(1000);
  });
});

describe('golden path: request → approve → dispatch → receive → complete', () => {
  let id: string;
  let version: number;

  it('creates a multi-step request without touching stock', async () => {
    const res = await pnq.post('/api/v1/transfers', {
      sourceWarehouseId: fx.warehouses.blr,
      destinationWarehouseId: fx.warehouses.pnq,
      priority: 'HIGH',
      reason: 'Line 3 replenishment',
      lines: [{ materialId: fx.materials.bearing, quantity: 300 }],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.status).toBe('REQUESTED');
    expect(res.body.number).toMatch(/^TR-\d{4}-\d{6}$/);
    id = res.body.id;
    version = res.body.version;
    // Requester at the destination cannot approve their own inbound transfer.
    expect(res.body.allowedActions.map((a: { action: string }) => a.action)).toEqual(['cancel']);
    expect(await balance(fx.warehouses.blr, fx.materials.bearing)).toMatchObject({ onHand: 1000, reserved: 0 });
  });

  it('lets only the source manager approve; approval reserves stock', async () => {
    expect((await act(pnq, id, 'approve', { expectedVersion: version })).status).toBe(403);
    expect((await act(auditor, id, 'approve', { expectedVersion: version })).status).toBe(403);
    expect((await act(maa, id, 'approve', { expectedVersion: version })).status).toBe(404);
    const res = await act(blr, id, 'approve', { expectedVersion: version, comment: 'OK' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('APPROVED');
    version = res.body.version;
    expect(await balance(fx.warehouses.blr, fx.materials.bearing)).toMatchObject({ onHand: 1000, reserved: 300 });
    expect(await Reservation.countDocuments({ transferId: oid(id), status: 'ACTIVE' })).toBe(1);
  });

  it('rejects stale versions and out-of-order commands', async () => {
    const stale = await act(blr, id, 'dispatch', { expectedVersion: version - 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const early = await act(pnq, id, 'complete', { expectedVersion: version });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('dispatch and receipt leave book stock unchanged', async () => {
    const d = await act(blr, id, 'dispatch', { expectedVersion: version, carrier: 'VRL Logistics', trackingReference: 'LR-88213' });
    expect(d.status).toBe(200);
    version = d.body.version;
    const inv = await blr.get(`/api/v1/inventory?warehouseId=${fx.warehouses.blr}&materialId=${fx.materials.bearing}`);
    expect(inv.body.items[0]).toMatchObject({ onHand: 1000, reserved: 300, available: 700, outgoingInTransit: 300, physicalEstimate: 700 });
    const lineId = d.body.lines[0].lineId;
    const r = await act(pnqOp, id, 'receive', { expectedVersion: version, lines: [{ lineId, receivedQuantity: 300 }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status).toBe('RECEIVED');
    version = r.body.version;
    const dest = await pnq.get(`/api/v1/inventory?warehouseId=${fx.warehouses.pnq}&materialId=${fx.materials.bearing}`);
    expect(dest.body.items[0]).toMatchObject({ onHand: 200, incoming: 300, pendingReceipt: 300, physicalEstimate: 500 });
  });

  it('completion moves book stock atomically with balanced ledger entries', async () => {
    const key = randomUUID();
    expect((await act(pnqOp, id, 'complete', { expectedVersion: version })).status).toBe(403);
    const res = await act(pnq, id, 'complete', { expectedVersion: version }, key);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('COMPLETED');
    const src = await balance(fx.warehouses.blr, fx.materials.bearing);
    const dst = await balance(fx.warehouses.pnq, fx.materials.bearing);
    expect(src).toMatchObject({ onHand: 700, reserved: 0 });
    expect(dst).toMatchObject({ onHand: 500, reserved: 0 });
    expect(src!.onHand + dst!.onHand).toBe(1200);
    const out = await Movement.findOne({ movementKey: `OUT:${id}:L1` }).lean();
    const inn = await Movement.findOne({ movementKey: `IN:${id}:L1` }).lean();
    expect(out!.delta + inn!.delta).toBe(0);
    expect((await reconcilePosition(src!)).consistent).toBe(true);
    expect((await reconcilePosition(dst!)).consistent).toBe(true);
    expect(await Reservation.countDocuments({ transferId: oid(id), status: 'CONSUMED' })).toBe(1);
    const events = await OutboxEvent.find({ aggregateId: id }).sort({ occurredAt: 1 }).lean();
    expect(events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['TransferRequested', 'TransferApproved', 'StockReserved', 'TransferDispatched', 'TransferReceived', 'TransferCompleted']),
    );

    // Replays: same key returns the stored result; a new key cannot complete twice.
    const replay = await act(pnq, id, 'complete', { expectedVersion: version }, key);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    const again = await act(pnq, id, 'complete', { expectedVersion: version });
    expect(again.status).toBe(409);
    expect((await balance(fx.warehouses.blr, fx.materials.bearing))!.onHand).toBe(700);
    expect(await Movement.countDocuments({ transferId: oid(id), type: 'TRANSFER_OUT' })).toBe(1);
  });

  it('exposes timeline, movements, audit and history views', async () => {
    const tl = await pnq.get(`/api/v1/transfers/${id}/timeline`);
    expect(tl.status).toBe(200);
    expect(tl.body.entries.filter((e: { kind: string }) => e.kind === 'STATUS').map((e: { toStatus: string }) => e.toStatus)).toEqual([
      'REQUESTED',
      'APPROVED',
      'DISPATCHED',
      'RECEIVED',
      'COMPLETED',
    ]);
    const mv = await pnq.get(`/api/v1/transfers/${id}/movements`);
    expect(mv.body.items.map((m: { type: string }) => m.type)).toEqual(['RESERVATION', 'TRANSFER_OUT', 'TRANSFER_IN']);
    const audit = await auditor.get(`/api/v1/transfers/${id}/audit`);
    expect(audit.body.items.length).toBe(5);
    const hidden = await maa.get(`/api/v1/transfers/${id}`);
    expect(hidden.status).toBe(404);
    const list = await auditor.get('/api/v1/transfers?status=COMPLETED');
    expect(list.body.items.some((t: { id: string }) => t.id === id)).toBe(true);
    const scoped = await maa.get('/api/v1/transfers');
    expect(scoped.body.items.some((t: { id: string }) => t.id === id)).toBe(false);
    const csv = await admin.get('/api/v1/transfers/export.csv?status=COMPLETED');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('BRG-6205');
  });
});

describe('failure paths', () => {
  async function newTransfer(client: Client, lines: { materialId: string; quantity: number; lotNumber?: string }[], src = fx.warehouses.blr, dst = fx.warehouses.pnq) {
    const res = await client.post('/api/v1/transfers', { sourceWarehouseId: src, destinationWarehouseId: dst, lines });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string; version: number; lines: { lineId: string }[] };
  }
  async function toDispatched(qty: number) {
    const t = await newTransfer(pnq, [{ materialId: fx.materials.bearing, quantity: qty }]);
    const a = await act(blr, t.id, 'approve', { expectedVersion: t.version });
    const d = await act(blr, t.id, 'dispatch', { expectedVersion: a.body.version });
    return d.body as { id: string; version: number; lines: { lineId: string }[] };
  }

  it('rejects requests exceeding availability and hazmat to unrated sites', async () => {
    const res = await pnq.post('/api/v1/transfers', { sourceWarehouseId: fx.warehouses.blr, destinationWarehouseId: fx.warehouses.pnq, lines: [{ materialId: fx.materials.bearing, quantity: 999_999 }] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    await openingBalance(admin, fx.warehouses.blr, fx.materials.solvent, 50_000);
    const hz = await admin.post('/api/v1/transfers', { sourceWarehouseId: fx.warehouses.blr, destinationWarehouseId: fx.warehouses.pnq, lines: [{ materialId: fx.materials.solvent, quantity: 1000 }] });
    expect(hz.status).toBe(409);
    expect(hz.body.error.message).toMatch(/HAZMAT/);
  });

  it('rolls back every reservation when one line of a multi-line approval is short', async () => {
    const t = await newTransfer(admin, [
      { materialId: fx.materials.bearing, quantity: 100 },
      { materialId: fx.materials.steel, quantity: 2_000, lotNumber: 'HT-2291' },
    ]);
    // Consume most of the steel so line 2 becomes unavailable.
    await admin.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.steel, lotNumber: 'HT-2291', type: 'GOODS_ISSUE', quantity: 11_000, reason: 'Issued to press shop' });
    const before = await balance(fx.warehouses.blr, fx.materials.bearing);
    const res = await act(blr, t.id, 'approve', { expectedVersion: t.version });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(res.body.error.details.shortages).toHaveLength(1);
    expect((await balance(fx.warehouses.blr, fx.materials.bearing))!.reserved).toBe(before!.reserved);
    expect(await Reservation.countDocuments({ transferId: oid(t.id) })).toBe(0);
  });

  it('cancelling an approved transfer releases its reservation exactly once', async () => {
    const t = await newTransfer(pnq, [{ materialId: fx.materials.bearing, quantity: 50 }]);
    const a = await act(blr, t.id, 'approve', { expectedVersion: t.version });
    expect((await balance(fx.warehouses.blr, fx.materials.bearing))!.reserved).toBe(50);
    expect((await act(pnq, t.id, 'cancel', { expectedVersion: a.body.version, reason: 'Plan changed' })).status).toBe(403);
    const key = randomUUID();
    const c = await act(blr, t.id, 'cancel', { expectedVersion: a.body.version, reason: 'Plan changed' }, key);
    expect(c.status).toBe(200);
    expect(c.body.status).toBe('CANCELLED');
    const retry = await act(blr, t.id, 'cancel', { expectedVersion: a.body.version, reason: 'Plan changed' }, key);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    expect((await balance(fx.warehouses.blr, fx.materials.bearing))!.reserved).toBe(0);
    expect(await Movement.countDocuments({ transferId: oid(t.id), type: 'RESERVATION_RELEASE' })).toBe(1);
  });

  it('cannot cancel after dispatch', async () => {
    const t = await toDispatched(10);
    const res = await act(blr, t.id, 'cancel', { expectedVersion: t.version, reason: 'Too late' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_TRANSITION');
    // Finish it so stock is consistent for later tests.
    const r = await act(pnq, t.id, 'receive', { expectedVersion: t.version, lines: [{ lineId: t.lines[0]!.lineId, receivedQuantity: 10 }] });
    await act(pnq, t.id, 'complete', { expectedVersion: r.body.version });
  });

  it('holds short or damaged receipts in DISCREPANCY until resolved', async () => {
    const t = await toDispatched(100);
    const lineId = t.lines[0]!.lineId;
    const r = await act(pnq, t.id, 'receive', { expectedVersion: t.version, lines: [{ lineId, receivedQuantity: 96, damagedQuantity: 2 }] });
    expect(r.body.status).toBe('DISCREPANCY');
    expect(r.body.discrepancy.lines[0]).toMatchObject({ expected: 100, received: 96, damaged: 2, kind: 'SHORT_AND_DAMAGED' });
    expect((await act(pnq, t.id, 'complete', { expectedVersion: r.body.version })).status).toBe(409);
    const recount = await act(pnq, t.id, 'resolve', { expectedVersion: r.body.version, resolution: 'RECOUNT', reason: 'Recounted', lines: [{ lineId, receivedQuantity: 97 }] });
    expect(recount.status).toBe(409);
    const notAdmin = await act(pnq, t.id, 'resolve', { expectedVersion: r.body.version, resolution: 'ACCEPT_VARIANCE', reason: 'Lost in transit' });
    expect(notAdmin.status).toBe(403);
    const srcBefore = (await balance(fx.warehouses.blr, fx.materials.bearing))!;
    const dstBefore = (await balance(fx.warehouses.pnq, fx.materials.bearing))!;
    const accepted = await act(admin, t.id, 'resolve', { expectedVersion: r.body.version, resolution: 'ACCEPT_VARIANCE', reason: 'Carrier claim CL-221 filed' });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(accepted.body.lines[0]).toMatchObject({ acceptedQuantity: 94, varianceQuantity: 6 });
    const done = await act(pnq, t.id, 'complete', { expectedVersion: accepted.body.version });
    expect(done.status).toBe(200);
    const srcAfter = (await balance(fx.warehouses.blr, fx.materials.bearing))!;
    const dstAfter = (await balance(fx.warehouses.pnq, fx.materials.bearing))!;
    expect(srcBefore.onHand - srcAfter.onHand).toBe(100);
    expect(dstAfter.onHand - dstBefore.onHand).toBe(94);
    expect(srcAfter.reserved).toBe(srcBefore.reserved - 100);
    expect((await reconcilePosition(srcAfter)).consistent).toBe(true);
  });

  it('rolls back the whole completion when a failure occurs after the source debit', async () => {
    const t = await toDispatched(20);
    const r = await act(pnq, t.id, 'receive', { expectedVersion: t.version, lines: [{ lineId: t.lines[0]!.lineId, receivedQuantity: 20 }] });
    const srcBefore = (await balance(fx.warehouses.blr, fx.materials.bearing))!;
    const dstBefore = (await balance(fx.warehouses.pnq, fx.materials.bearing))!;
    faultInjection.afterSourceDebit = () => {
      throw new Error('Simulated crash after debit');
    };
    try {
      const res = await act(pnq, t.id, 'complete', { expectedVersion: r.body.version });
      expect(res.status).toBe(500);
    } finally {
      faultInjection.afterSourceDebit = undefined;
    }
    expect(await balance(fx.warehouses.blr, fx.materials.bearing)).toMatchObject({ onHand: srcBefore.onHand, reserved: srcBefore.reserved, version: srcBefore.version });
    expect(await balance(fx.warehouses.pnq, fx.materials.bearing)).toMatchObject({ onHand: dstBefore.onHand });
    expect(await Movement.countDocuments({ transferId: oid(t.id), type: { $in: ['TRANSFER_OUT', 'TRANSFER_IN'] } })).toBe(0);
    const detail = await pnq.get(`/api/v1/transfers/${t.id}`);
    expect(detail.body.status).toBe('RECEIVED');
    expect(await OutboxEvent.countDocuments({ aggregateId: t.id, type: 'TransferCompleted' })).toBe(0);
    // The same command succeeds once the fault is gone.
    const ok = await act(pnq, t.id, 'complete', { expectedVersion: r.body.version });
    expect(ok.status).toBe(200);
  });

  it('keeps every ledger replay consistent with book balances', async () => {
    const positions = await Inventory.find({}).lean();
    for (const p of positions) {
      const r = await reconcilePosition(p);
      expect(r.consistent, `${p.warehouseId}:${p.materialId}:${p.lotKey}`).toBe(true);
      expect(p.reserved).toBeLessThanOrEqual(p.onHand);
      expect(p.onHand).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('warehouse lifecycle', () => {
  it('validates codes and prevents archiving warehouses holding stock', async () => {
    const bad = await admin.post('/api/v1/warehouses', { code: 'bad code', name: 'Bad', type: 'REGIONAL', address: { city: 'Pune', state: 'MH' } });
    expect(bad.status).toBe(400);
    const created = await admin.post('/api/v1/warehouses', { code: 'HYD-01', name: 'Hyderabad Store', type: 'REGIONAL', address: { city: 'Hyderabad', state: 'TS' } });
    expect(created.status).toBe(201);
    const dup = await admin.post('/api/v1/warehouses', { code: 'HYD-01', name: 'Dup', type: 'REGIONAL', address: { city: 'Hyderabad', state: 'TS' } });
    expect(dup.status).toBe(409);
    expect((await blr.post('/api/v1/warehouses', { code: 'HYD-02', name: 'Nope', type: 'REGIONAL', address: { city: 'Hyderabad', state: 'TS' } })).status).toBe(403);
    const blocked = await admin.post(`/api/v1/warehouses/${fx.warehouses.blr}/archive`, { expectedVersion: 0, reason: 'Closing' });
    expect(blocked.status).toBe(409);
    const ok = await admin.post(`/api/v1/warehouses/${created.body.id}/archive`, { expectedVersion: created.body.version, reason: 'Not needed' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('ARCHIVED');
  });
});

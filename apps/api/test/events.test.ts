import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import { buildTestRuntime, closeTestDb, connectTestDb, login, seedFixture, type Client, type Fixture } from './support/harness.js';
import { OutboxEvent, ProcessedEvent } from '../src/platform/outbox.js';
import { MovementDaily } from '../src/modules/events/consumers.js';
import { MAX_ATTEMPTS } from '../src/modules/events/outbox-service.js';

const TOKEN = 'dev-internal-token-change-me-please';
let app: Express;
let internal: Express;
let fx: Fixture;
let admin: Client;

const auth = { Authorization: `Bearer ${TOKEN}` };

beforeAll(async () => {
  await connectTestDb();
  fx = await seedFixture();
  const rt = await buildTestRuntime();
  app = rt.publicApp;
  internal = rt.internalApp;
  admin = await login(app, fx.users.admin.email);
  await admin.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'OPENING_BALANCE', quantity: 100, reason: 'Seed' });
  await admin.post('/api/v1/transfers', { sourceWarehouseId: fx.warehouses.blr, destinationWarehouseId: fx.warehouses.pnq, lines: [{ materialId: fx.materials.bearing, quantity: 10 }] });
});
afterAll(closeTestDb);

describe('internal service API', () => {
  it('rejects missing or wrong service credentials', async () => {
    expect((await request(internal).post('/internal/v1/outbox/claim').send({ workerId: 'w1' })).status).toBe(401);
    expect((await request(internal).post('/internal/v1/outbox/claim').set('Authorization', 'Bearer nope').send({ workerId: 'w1' })).status).toBe(401);
  });
  it('is not reachable through the public application', async () => {
    expect((await request(app).post('/internal/v1/outbox/claim').set(auth).send({ workerId: 'w1' })).status).toBe(404);
  });
});

describe('outbox delivery', () => {
  it('leases each event to exactly one worker', async () => {
    const [a, b] = await Promise.all([
      request(internal).post('/internal/v1/outbox/claim').set(auth).send({ workerId: 'worker-a', limit: 50 }),
      request(internal).post('/internal/v1/outbox/claim').set(auth).send({ workerId: 'worker-b', limit: 50 }),
    ]);
    const ids = [...a.body.events, ...b.body.events].map((e: { eventId: string }) => e.eventId);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(ids.length);
    // Process and acknowledge everything claimed.
    for (const [res, worker] of [
      [a, 'worker-a'],
      [b, 'worker-b'],
    ] as const) {
      for (const e of res.body.events as { eventId: string }[]) {
        const p = await request(internal).post(`/internal/v1/events/${e.eventId}/process`).set(auth);
        expect(p.status).toBe(200);
        expect((await request(internal).post(`/internal/v1/outbox/${e.eventId}/complete`).set(auth).send({ workerId: worker, status: 'PROCESSED' })).body.ok).toBe(true);
      }
    }
    expect(await OutboxEvent.countDocuments({ status: 'PENDING' })).toBe(0);
  });

  it('applies each consumer once even when a message is delivered twice', async () => {
    const event = await OutboxEvent.findOne({ type: 'TransferRequested' }).lean();
    const daily = await MovementDaily.findOne({}).lean();
    expect(daily!.transfersCreated).toBe(1);
    const again = await request(internal).post(`/internal/v1/events/${event!.eventId}/process`).set(auth);
    expect(again.body.consumers.find((c: { name: string }) => c.name === 'analytics-projection').outcome).toBe('duplicate');
    expect((await MovementDaily.findOne({}).lean())!.transfersCreated).toBe(1);
    expect(await ProcessedEvent.countDocuments({ eventId: event!.eventId, consumer: 'analytics-projection' })).toBe(1);
  });

  it('retries with backoff and dead-letters after bounded attempts, then replays on request', async () => {
    await admin.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_RECEIPT', quantity: 5, reason: 'Receipt' });
    const target = await OutboxEvent.findOne({ status: 'PENDING', type: 'InventoryAdjusted' }).lean();
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await OutboxEvent.updateOne({ eventId: target!.eventId }, { $set: { nextAttemptAt: new Date(0) } });
      const claim = await request(internal).post('/internal/v1/outbox/claim').set(auth).send({ workerId: 'w-fail', limit: 10 });
      expect(claim.body.events.map((e: { eventId: string }) => e.eventId)).toContain(target!.eventId);
      for (const e of claim.body.events as { eventId: string }[]) {
        const r = await request(internal).post(`/internal/v1/outbox/${e.eventId}/fail`).set(auth).send({ workerId: 'w-fail', error: 'Simulated consumer failure' });
        if (e.eventId === target!.eventId) expect(r.body.outcome).toBe(i === MAX_ATTEMPTS - 1 ? 'DEAD' : 'RETRY');
      }
    }
    const dead = await OutboxEvent.findOne({ eventId: target!.eventId }).lean();
    expect(dead!.status).toBe('DEAD');
    expect(dead!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    const stats = await admin.get('/api/v1/system/events');
    expect(stats.body.counts.DEAD).toBeGreaterThanOrEqual(1);
    const replay = await admin.post('/api/v1/system/events/replay', { eventIds: [target!.eventId] }, { idempotencyKey: null });
    expect(replay.body.replayed).toBe(1);
    expect((await OutboxEvent.findOne({ eventId: target!.eventId }).lean())!.status).toBe('PENDING');
  });

  it('runs scheduled radar scans and maintenance through the internal API', async () => {
    const scan = await request(internal).post('/internal/v1/scans/radar').set(auth);
    expect(scan.status).toBe(200);
    expect(scan.body.results).toHaveLength(1);
    const m = await request(internal).post('/internal/v1/maintenance').set(auth);
    expect(m.body).toHaveProperty('expiredProposals');
    expect(m.body).toHaveProperty('abandonedAgentRuns');
  });
});

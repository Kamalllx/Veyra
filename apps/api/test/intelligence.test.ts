import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { buildTestRuntime, closeTestDb, connectTestDb, login, seedFixture, type Client, type Fixture } from './support/harness.js';
import { seedPuneShortage } from './support/scenario.js';
import { Inventory } from '../src/modules/inventory/inventory.models.js';
import { Proposal } from '../src/modules/intelligence/intelligence.models.js';
import { Transfer } from '../src/modules/transfer/transfer.models.js';
import { oid } from '../src/platform/pagination.js';

let app: Express;
let fx: Fixture;
let admin: Client;
let blr: Client;
let pnq: Client;
let auditor: Client;

const bal = (w: string) => Inventory.findOne({ warehouseId: oid(w), materialId: oid(fx.materials.bearing) }).lean();

beforeAll(async () => {
  await connectTestDb();
  fx = await seedFixture();
  app = (await buildTestRuntime()).publicApp;
  [admin, blr, pnq, auditor] = await Promise.all([
    login(app, fx.users.admin.email),
    login(app, fx.users.blrManager.email),
    login(app, fx.users.pnqManager.email),
    login(app, fx.users.auditor.email),
  ]);
  await seedPuneShortage(admin, fx);
});
afterAll(closeTestDb);

describe('shortage radar', () => {
  it('detects the Pune shortage and a rebalance opportunity, without duplicates on rescans', async () => {
    const first = await admin.post('/api/v1/intelligence/scan', {}, { idempotencyKey: null });
    expect(first.status).toBe(200);
    expect(first.body.opened).toBeGreaterThanOrEqual(2);
    const alerts = await pnq.get(`/api/v1/alerts?warehouseId=${fx.warehouses.pnq}`);
    const types = alerts.body.items.map((a: { type: string }) => a.type);
    expect(types).toContain('BELOW_SAFETY_STOCK');
    expect(types).toContain('REBALANCE_OPPORTUNITY');
    const shortage = alerts.body.items.find((a: { type: string }) => a.type === 'BELOW_SAFETY_STOCK');
    expect(shortage.evidence).toMatchObject({ available: 80, safetyStock: 150 });
    const second = await admin.post('/api/v1/intelligence/scan', {}, { idempotencyKey: null });
    expect(second.body.opened).toBe(0);
    expect(second.body.updated).toBe(first.body.opened);
    const excess = await admin.get(`/api/v1/alerts?type=EXCESS_STOCK`);
    expect(excess.body.items).toEqual([]);
  });

  it('lets managers acknowledge alerts at their sites only', async () => {
    const alerts = await pnq.get(`/api/v1/alerts?warehouseId=${fx.warehouses.pnq}&type=BELOW_SAFETY_STOCK`);
    const id = alerts.body.items[0].id;
    expect((await blr.post(`/api/v1/alerts/${id}/acknowledge`, {}, { idempotencyKey: null })).status).toBe(403);
    const ack = await pnq.post(`/api/v1/alerts/${id}/acknowledge`, {}, { idempotencyKey: null });
    expect(ack.status).toBe(200);
    expect(ack.body.state).toBe('ACKNOWLEDGED');
  });
});

describe('rebalancing, comparison and simulation', () => {
  it('reproduces the seeded recommendation: 220 from Bengaluru at ₹1,760', async () => {
    const res = await pnq.post('/api/v1/intelligence/rebalance', { materialId: fx.materials.bearing, destinationWarehouseId: fx.warehouses.pnq }, { idempotencyKey: null });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.legs).toHaveLength(1);
    expect(res.body.legs[0]).toMatchObject({ quantity: 220, costPaise: 176_000, leadTimeHours: 48, sourceAvailableBefore: 650, sourceAvailableAfter: 430, destinationProjectedAfter: 300 });
    expect(res.body.legs[0].source.code).toBe('BLR-01');
    expect(res.body.totals).toMatchObject({ requested: 220, allocated: 220, unmet: 0 });
    const chennai = res.body.candidates.find((c: { warehouse: { code: string } }) => c.warehouse.code === 'MAA-01');
    expect(chennai).toMatchObject({ eligible: true, surplus: 100, allocated: 0 });
    expect(res.body.optimality).toBe('OPTIMAL_FOR_COST_MODEL');
    expect(res.body.assumptions.join(' ')).toMatch(/not carrier quotations/);
  });

  it('plans network-wide with min-cost flow', async () => {
    const res = await admin.post('/api/v1/intelligence/rebalance', { materialId: fx.materials.bearing }, { idempotencyKey: null });
    expect(res.body.algorithm).toBe('MIN_COST_FLOW');
    expect(res.body.totals.allocated).toBe(220);
  });

  it('compares cost, speed and balanced options', async () => {
    const res = await pnq.post('/api/v1/intelligence/compare', { materialId: fx.materials.bearing, destinationWarehouseId: fx.warehouses.pnq, quantity: 300 }, { idempotencyKey: null });
    expect(res.status).toBe(200);
    expect(res.body.options.map((o: { objective: string }) => o.objective)).toEqual(['COST', 'SPEED', 'BALANCED']);
    const cost = res.body.options[0];
    expect(cost.totals).toMatchObject({ allocated: 300, unmet: 0, costPaise: 240_000 });
  });

  it('simulates without mutating inventory and flags source shortages', async () => {
    const before = await bal(fx.warehouses.blr);
    const res = await pnq.post(
      '/api/v1/intelligence/simulate',
      { materialId: fx.materials.bearing, moves: [{ sourceWarehouseId: fx.warehouses.blr, destinationWarehouseId: fx.warehouses.pnq, quantity: 400 }] },
      { idempotencyKey: null },
    );
    expect(res.status).toBe(200);
    expect(res.body.violations.map((v: { code: string }) => v.code)).toContain('SOURCE_BELOW_SAFETY');
    expect(res.body.networkOnHandAfter).toBe(res.body.networkOnHandBefore);
    expect(await bal(fx.warehouses.blr)).toMatchObject({ onHand: before!.onHand, reserved: before!.reserved, version: before!.version });
    const strict = await pnq.post('/api/v1/intelligence/simulate', { materialId: fx.materials.bearing, safetyStockMultiplierBp: 15_000 }, { idempotencyKey: null });
    expect(strict.body.shortagesAfter).toBeGreaterThan(strict.body.shortagesBefore - 1);
  });

  it('serves a network graph with recommended paths', async () => {
    const res = await pnq.get(`/api/v1/intelligence/network?materialId=${fx.materials.bearing}`);
    expect(res.status).toBe(200);
    expect(res.body.edges.some((e: { kind: string; quantity?: number }) => e.kind === 'RECOMMENDED' && e.quantity === 220)).toBe(true);
    const pune = res.body.nodes.find((n: { code: string }) => n.code === 'PNQ-01');
    expect(pune.stock.health).toBe('LOW');
  });
});

describe('proposals: human-in-the-loop', () => {
  async function freshProposal(client: Client) {
    const plan = await client.post('/api/v1/intelligence/rebalance', { materialId: fx.materials.bearing, destinationWarehouseId: fx.warehouses.pnq, quantity: 50 }, { idempotencyKey: null });
    const p = await client.post('/api/v1/proposals', { planId: plan.body.id, legIndexes: [0] }, { idempotencyKey: null });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    return p.body as { id: string; planHash: string; state: string };
  }

  it('confirmation creates a REQUESTED transfer without reserving stock; approval stays with the source manager', async () => {
    const before = await bal(fx.warehouses.blr);
    const proposal = await freshProposal(pnq);
    expect(proposal.state).toBe('PROPOSED');
    expect((await auditor.post('/api/v1/proposals', { planId: (await Proposal.findById(proposal.id).lean())!.planId.toString(), legIndexes: [0] }, { idempotencyKey: null })).status).toBe(403);
    const key = randomUUID();
    const res = await pnq.post(`/api/v1/proposals/${proposal.id}/confirm`, { planHash: proposal.planHash }, { idempotencyKey: key });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.state).toBe('CONFIRMED');
    expect(res.body.transferNumbers).toHaveLength(1);
    const replay = await pnq.post(`/api/v1/proposals/${proposal.id}/confirm`, { planHash: proposal.planHash }, { idempotencyKey: key });
    expect(replay.headers['idempotent-replayed']).toBe('true');
    const t = await Transfer.findById(res.body.transferIds[0]).lean();
    expect(t).toMatchObject({ status: 'REQUESTED', priority: 'HIGH' });
    expect(t!.proposalId!.toString()).toBe(proposal.id);
    expect(await bal(fx.warehouses.blr)).toMatchObject({ reserved: before!.reserved });
    const detail = await blr.get(`/api/v1/transfers/${t!._id.toString()}`);
    expect(detail.body.allowedActions.map((a: { action: string }) => a.action)).toContain('approve');
    const approve = await blr.post(`/api/v1/transfers/${t!._id.toString()}/actions/approve`, { expectedVersion: detail.body.version });
    expect(approve.status).toBe(200);
    expect((await bal(fx.warehouses.blr))!.reserved).toBe(before!.reserved + 50);
  });

  it('rejects tampered hashes and lets only one concurrent confirmation win', async () => {
    const proposal = await freshProposal(pnq);
    const bad = await pnq.post(`/api/v1/proposals/${proposal.id}/confirm`, { planHash: 'f'.repeat(64) });
    expect(bad.status).toBe(409);
    const results = await Promise.all(Array.from({ length: 4 }, () => pnq.post(`/api/v1/proposals/${proposal.id}/confirm`, { planHash: proposal.planHash })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await Transfer.countDocuments({ proposalId: oid(proposal.id) })).toBe(1);
  });

  it('marks proposals stale when source stock changed since the plan', async () => {
    const proposal = await freshProposal(pnq);
    // Bengaluru issues stock to production; available drops below floor + proposed quantity.
    const b = await bal(fx.warehouses.blr);
    const issue = b!.onHand - b!.reserved - 360;
    await blr.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_ISSUE', quantity: issue, reason: 'Issued to production line' });
    const res = await pnq.post(`/api/v1/proposals/${proposal.id}/confirm`, { planHash: proposal.planHash });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PROPOSAL_STALE');
    expect((await Proposal.findById(proposal.id).lean())!.state).toBe('STALE');
    expect(await Transfer.countDocuments({ proposalId: oid(proposal.id) })).toBe(0);
  });

  it('refuses expired proposals', async () => {
    await blr.post('/api/v1/inventory/adjustments', { warehouseId: fx.warehouses.blr, materialId: fx.materials.bearing, type: 'GOODS_RECEIPT', quantity: 500, reason: 'Supplier receipt' });
    const proposal = await freshProposal(pnq);
    await Proposal.updateOne({ _id: oid(proposal.id) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await pnq.post(`/api/v1/proposals/${proposal.id}/confirm`, { planHash: proposal.planHash });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PROPOSAL_EXPIRED');
    expect((await pnq.get(`/api/v1/proposals/${proposal.id}`)).body.state).toBe('EXPIRED');
  });

  it('only lets people whose warehouses are involved confirm', async () => {
    const maa = await login(app, fx.users.maaManager.email);
    const proposal = await freshProposal(pnq);
    const res = await maa.post(`/api/v1/proposals/${proposal.id}/confirm`, { planHash: proposal.planHash });
    expect(res.status).toBe(403);
  });
});

describe('analytics and traceability', () => {
  it('returns control tower KPIs and a material journey', async () => {
    const dash = await admin.get('/api/v1/dashboard?days=30');
    expect(dash.status).toBe(200);
    expect(dash.body.kpis.activeWarehouses).toBe(4);
    expect(dash.body.kpis.atRiskPositions).toBeGreaterThanOrEqual(1);
    const trace = await pnq.get(`/api/v1/traceability?materialId=${fx.materials.bearing}`);
    expect(trace.status).toBe(200);
    expect(trace.body.balances.length).toBeGreaterThanOrEqual(3);
    expect(trace.body.movements.every((m: { warehouse: { code: string } }) => m.warehouse.code === 'PNQ-01')).toBe(true);
    const analytics = await admin.get('/api/v1/analytics?days=7');
    expect(analytics.body.trend).toHaveLength(7);
    expect(analytics.body.recommendations.confirmed).toBeGreaterThanOrEqual(2);
  });
});

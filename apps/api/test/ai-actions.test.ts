/**
 * Copilot actions with human approval, query transparency and traceability. A scripted model plays
 * the agent; drafting, routing, approval, execution, permissions and ledger effects are all real.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { reply, type ConverseRequest, type ConverseResponse, type ModelProvider } from '@veyra/ai-orchestration';
import { buildTestRuntime, closeTestDb, connectTestDb, login, seedFixture, type Client, type Fixture } from './support/harness.js';
import { seedPuneShortage } from './support/scenario.js';
import { Inventory, Movement } from '../src/modules/inventory/inventory.models.js';
import { Transfer } from '../src/modules/transfer/transfer.models.js';
import { ActionDraft } from '../src/modules/ai/ai.actions.js';
import { AuditEvent } from '../src/platform/audit.js';
import { oid } from '../src/platform/pagination.js';

type Script = (req: ConverseRequest, call: number) => ConverseResponse | Promise<ConverseResponse>;
type Call = { name: string; input: unknown } | ((req: ConverseRequest) => { name: string; input: unknown });

class SwitchableProvider implements ModelProvider {
  readonly name = 'scripted' as const;
  readonly modelId = 'scripted-eval-model';
  script: Script = () => reply.text('');
  private call = 0;
  set(script: Script) {
    this.script = script;
    this.call = 0;
  }
  async converse(req: ConverseRequest) {
    return this.script(req, this.call++);
  }
}

const provider = new SwitchableProvider();
let app: Express;
let fx: Fixture;
let admin: Client;
let pnqMgr: Client;
let pnqOp: Client;
let blrMgr: Client;
let maaMgr: Client;
let auditor: Client;

const toolCalls = (req: ConverseRequest) => req.messages.flatMap((m) => m.content).filter((b) => b.type === 'toolUse').length;

/** Plays: route → each call in order → present_findings citing E1. */
function agent(intent: string, calls: Call[], headline = 'Draft prepared for approval') {
  provider.set((req) => {
    if (req.node === 'supervisor') return reply.tool('route_request', { intent, reason: 'test' });
    const n = toolCalls(req);
    const next = calls[n];
    if (next && !(req.toolChoice?.kind === 'tool')) {
      const c = typeof next === 'function' ? next(req) : next;
      return reply.tool(c.name, c.input);
    }
    return reply.tool('present_findings', { headline, summary: 'Awaiting approval [E1].', findings: [{ text: 'See the drafted action', evidenceIds: ['E1'] }] });
  });
}

async function run(client: Client, prompt: string) {
  const res = await client.post('/api/v1/ai/runs', { prompt, context: {} }, { idempotencyKey: null });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return res.body;
}

const onHand = async (w: string) => (await Inventory.findOne({ warehouseId: oid(w), materialId: oid(fx.materials.bearing) }).lean())!;

beforeAll(async () => {
  await connectTestDb();
  fx = await seedFixture();
  app = (await buildTestRuntime({ provider, inlineAi: true })).publicApp;
  [admin, pnqMgr, pnqOp, blrMgr, maaMgr, auditor] = await Promise.all([
    login(app, fx.users.admin.email),
    login(app, fx.users.pnqManager.email),
    login(app, fx.users.pnqOperator.email),
    login(app, fx.users.blrManager.email),
    login(app, fx.users.maaManager.email),
    login(app, fx.users.auditor.email),
  ]);
  await seedPuneShortage(admin, fx);
});

afterAll(async () => {
  await closeTestDb();
});

describe('copilot action drafts', () => {
  let damageDraftId = '';

  it('operator damage report is drafted, routed to the Pune manager, and changes nothing until approved', async () => {
    agent('TASK_EXECUTION', [
      { name: 'draft_stock_adjustment', input: { warehouseId: fx.warehouses.pnq, materialId: fx.materials.bearing, type: 'DAMAGE_WRITE_OFF', quantity: 5, reason: 'Water damage found in rack B4' } },
    ]);
    const before = await onHand(fx.warehouses.pnq);
    const r = await run(pnqOp, 'Report 5 damaged bearings at Pune, water damage in rack B4');
    expect(r.status).toBe('SUCCEEDED');
    expect(r.intent).toBe('TASK_EXECUTION');
    expect(r.actionIds).toHaveLength(1);
    expect(r.answer.recommendedActions.some((a: { kind: string }) => a.kind === 'REVIEW_ACTION')).toBe(true);
    damageDraftId = r.actionIds[0];

    const tool = r.steps.find((s: { name: string }) => s.name === 'draft_stock_adjustment');
    expect(tool.input).toMatchObject({ type: 'DAMAGE_WRITE_OFF', quantity: 5 });
    expect(tool.dataAccess.some((d: { collection: string; write: boolean }) => d.collection === 'ai_action_drafts' && d.write)).toBe(true);
    expect(tool.dataAccess.some((d: { collection: string }) => d.collection === 'inventory')).toBe(true);

    const mine = await pnqOp.get(`/api/v1/ai/actions/${damageDraftId}`);
    expect(mine.body).toMatchObject({ kind: 'STOCK_ADJUSTMENT', state: 'PENDING', approval: { mode: 'ESCALATED', canApprove: false, canReject: true } });
    expect(mine.body.approval.approvers.map((a: { id: string }) => a.id).sort()).toEqual([fx.users.admin.id, fx.users.pnqManager.id].sort());
    expect(mine.body.impacts[0]).toMatchObject({ measure: 'On hand', before: '80 PCS', after: '75 PCS' });
    expect((await onHand(fx.warehouses.pnq)).onHand).toBe(before.onHand);

    const opApprove = await pnqOp.post(`/api/v1/ai/actions/${damageDraftId}/approve`, {}, { idempotencyKey: null });
    expect(opApprove.status).toBe(403);
    expect((await maaMgr.get(`/api/v1/ai/actions/${damageDraftId}`)).status).toBe(404);
  });

  it('the Pune manager sees it in their inbox and approving posts the write-off as the manager', async () => {
    const inbox = await pnqMgr.get('/api/v1/ai/actions?box=inbox');
    expect(inbox.body.items.map((i: { id: string }) => i.id)).toContain(damageDraftId);
    const ok = await pnqMgr.post(`/api/v1/ai/actions/${damageDraftId}/approve`, { note: 'Checked rack B4' }, { idempotencyKey: null });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ state: 'EXECUTED', decidedBy: { id: fx.users.pnqManager.id } });
    expect((await onHand(fx.warehouses.pnq)).onHand).toBe(75);
    const mv = await Movement.findOne({ warehouseId: oid(fx.warehouses.pnq), adjustmentType: 'DAMAGE_WRITE_OFF' }).lean();
    expect(mv).toMatchObject({ delta: -5, actorId: fx.users.pnqManager.id });
    expect(mv!.reference).toMatch(/^COPILOT-/);
    expect(await AuditEvent.countDocuments({ action: 'ai.action.approved', entityId: oid(damageDraftId) })).toBe(1);
    expect(await AuditEvent.countDocuments({ action: 'ai.action.drafted', entityId: oid(damageDraftId), actorChannel: 'AGENT' })).toBe(1);

    expect((await pnqMgr.get('/api/v1/ai/actions?box=inbox')).body.items.map((i: { id: string }) => i.id)).not.toContain(damageDraftId);
    expect((await pnqMgr.get('/api/v1/ai/actions?box=inbox&state=DECIDED')).body.items.map((i: { id: string }) => i.id)).toContain(damageDraftId);

    const again = await pnqMgr.post(`/api/v1/ai/actions/${damageDraftId}/approve`, {}, { idempotencyKey: null });
    expect(again.status).toBe(409);
    expect((await onHand(fx.warehouses.pnq)).onHand).toBe(75);
  });

  it('a large write-off is routed to an operations admin even when the manager asks', async () => {
    agent('TASK_EXECUTION', [{ name: 'draft_stock_adjustment', input: { warehouseId: fx.warehouses.pnq, materialId: fx.materials.bearing, type: 'DAMAGE_WRITE_OFF', quantity: 40, reason: 'Pallet crushed by forklift' } }]);
    const r = await run(pnqMgr, 'Write off 40 bearings at Pune, pallet crushed');
    const d = (await pnqMgr.get(`/api/v1/ai/actions/${r.actionIds[0]}`)).body;
    expect(d.approval).toMatchObject({ mode: 'ESCALATED', canApprove: false });
    expect(d.approval.approvers.map((a: { id: string }) => a.id)).toEqual([fx.users.admin.id]);
    expect(d.approval.rule).toMatch(/Operations admin/);
    const ok = await admin.post(`/api/v1/ai/actions/${d.id}/approve`, {}, { idempotencyKey: null });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await onHand(fx.warehouses.pnq)).onHand).toBe(35);
  });

  it('cannot draft a removal larger than unreserved stock', async () => {
    agent('TASK_EXECUTION', [{ name: 'draft_stock_adjustment', input: { warehouseId: fx.warehouses.pnq, materialId: fx.materials.bearing, type: 'DAMAGE_WRITE_OFF', quantity: 500, reason: 'Too much' } }]);
    const r = await run(pnqMgr, 'Write off 500 bearings at Pune');
    expect(r.actionIds).toHaveLength(0);
    const step = r.steps.find((s: { name: string }) => s.name === 'draft_stock_adjustment');
    expect(step).toMatchObject({ status: 'ERROR', errorCode: 'INSUFFICIENT_STOCK' });
  });

  let transferId = '';

  it('a transfer request the user may raise is self-approved and creates a REQUESTED transfer', async () => {
    agent('TASK_EXECUTION', [
      { name: 'draft_transfer_request', input: { sourceWarehouseId: fx.warehouses.blr, destinationWarehouseId: fx.warehouses.pnq, lines: [{ materialId: fx.materials.bearing, quantity: 100 }], priority: 'HIGH', reason: 'Replace written-off stock' } },
    ]);
    const r = await run(pnqMgr, 'Raise a transfer request for 100 bearings from Bengaluru to Pune');
    const d = (await pnqMgr.get(`/api/v1/ai/actions/${r.actionIds[0]}`)).body;
    expect(d).toMatchObject({ kind: 'CREATE_TRANSFER', approval: { mode: 'SELF', canApprove: true } });
    expect(d.impacts.find((i: { warehouse: string }) => i.warehouse === 'BLR-01')).toMatchObject({ before: '650 PCS', after: '550 PCS' });
    expect(await Transfer.countDocuments({ reason: 'Replace written-off stock' })).toBe(0);
    const ok = await pnqMgr.post(`/api/v1/ai/actions/${d.id}/approve`, {}, { idempotencyKey: null });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const t = await Transfer.findOne({ reason: 'Replace written-off stock' }).lean();
    expect(t).toMatchObject({ status: 'REQUESTED', requestedBy: { id: fx.users.pnqManager.id } });
    expect(ok.body.result.transferNumber).toBe(t!.number);
    transferId = t!._id.toString();
    expect((await onHand(fx.warehouses.blr)).reserved).toBe(0);
  });

  it('approving that transfer is routed to the source (BLR) manager by the workflow', async () => {
    agent('TASK_EXECUTION', [{ name: 'draft_transfer_action', input: { transferId, action: 'approve' } }]);
    const r = await run(pnqMgr, 'Approve the transfer I just raised');
    const d = (await pnqMgr.get(`/api/v1/ai/actions/${r.actionIds[0]}`)).body;
    expect(d.approval).toMatchObject({ mode: 'ESCALATED', canApprove: false });
    expect(d.approval.approvers.map((a: { id: string }) => a.id).sort()).toEqual([fx.users.admin.id, fx.users.blrManager.id].sort());
    const ok = await blrMgr.post(`/api/v1/ai/actions/${d.id}/approve`, {}, { idempotencyKey: null });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await Transfer.findById(transferId).lean())!.status).toBe('APPROVED');
    expect((await onHand(fx.warehouses.blr)).reserved).toBe(100);
  });

  it('a draft made stale by a later change fails safely with a version conflict', async () => {
    agent('TASK_EXECUTION', [{ name: 'draft_transfer_action', input: { transferId, action: 'dispatch', carrier: 'VRL Logistics', trackingReference: 'LR-1' } }]);
    const r = await run(blrMgr, 'Dispatch it with VRL, LR-1');
    const stale = r.actionIds[0];
    expect((await blrMgr.get(`/api/v1/ai/actions/${stale}`)).body.approval.mode).toBe('SELF');
    // A second, fresher draft is approved first, so the first one is now stale.
    agent('TASK_EXECUTION', [{ name: 'draft_transfer_action', input: { transferId, action: 'dispatch', carrier: 'VRL Logistics', trackingReference: 'LR-2' } }]);
    const fresh = (await run(blrMgr, 'Dispatch it with VRL, LR-2')).actionIds[0];
    expect((await blrMgr.post(`/api/v1/ai/actions/${fresh}/approve`, {}, { idempotencyKey: null })).status).toBe(200);
    const res = await blrMgr.post(`/api/v1/ai/actions/${stale}/approve`, {}, { idempotencyKey: null });
    expect(res.status).toBe(409);
    expect((await ActionDraft.findById(stale).lean())!.state).toBe('FAILED');
    expect((await Transfer.findById(transferId).lean())!.dispatch!.trackingReference).toBe('LR-2');
  });

  it('receipt with damaged units reported through the copilot puts the transfer on discrepancy hold', async () => {
    agent('TASK_EXECUTION', [{ name: 'draft_transfer_action', input: { transferId, action: 'receive', receipt: [{ sku: 'BRG-6205', received: 100, damaged: 6, note: 'Crushed cartons' }] } }]);
    const r = await run(pnqMgr, 'We received the bearings but 6 are damaged');
    const d = (await pnqMgr.get(`/api/v1/ai/actions/${r.actionIds[0]}`)).body;
    expect(d.warnings.join(' ')).toMatch(/DISCREPANCY/);
    expect(d.approval.mode).toBe('SELF');
    const ok = await pnqMgr.post(`/api/v1/ai/actions/${d.id}/approve`, {}, { idempotencyKey: null });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const t = await Transfer.findById(transferId).lean();
    expect(t!.status).toBe('DISCREPANCY');
    expect(t!.lines[0]).toMatchObject({ receivedQuantity: 100, damagedQuantity: 6 });
  });

  it('requesters can withdraw; withdrawn and expired drafts cannot be approved', async () => {
    agent('TASK_EXECUTION', [{ name: 'draft_stock_adjustment', input: { warehouseId: fx.warehouses.pnq, materialId: fx.materials.bearing, type: 'DAMAGE_WRITE_OFF', quantity: 1, reason: 'One dented unit' } }]);
    const a = (await run(pnqOp, 'Report 1 damaged bearing at Pune')).actionIds[0];
    const w = await pnqOp.post(`/api/v1/ai/actions/${a}/reject`, { reason: 'Found it was fine' }, { idempotencyKey: null });
    expect(w.body.state).toBe('REJECTED');
    expect((await pnqMgr.post(`/api/v1/ai/actions/${a}/approve`, {}, { idempotencyKey: null })).status).toBe(409);

    agent('TASK_EXECUTION', [{ name: 'draft_stock_adjustment', input: { warehouseId: fx.warehouses.pnq, materialId: fx.materials.bearing, type: 'DAMAGE_WRITE_OFF', quantity: 1, reason: 'One dented unit' } }]);
    const b = (await run(pnqOp, 'Report 1 damaged bearing at Pune')).actionIds[0];
    await ActionDraft.updateOne({ _id: oid(b) }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await pnqMgr.get(`/api/v1/ai/actions/${b}`)).body.state).toBe('EXPIRED');
    const exp = await pnqMgr.post(`/api/v1/ai/actions/${b}/approve`, {}, { idempotencyKey: null });
    expect(exp.status).toBe(409);
    expect(exp.body.error.message).toMatch(/expired/);
    expect((await onHand(fx.warehouses.pnq)).onHand).toBe(35);
  });

  it('a headline claiming a drafted action already happened is corrected by the validator', async () => {
    agent(
      'TASK_EXECUTION',
      [{ name: 'draft_stock_adjustment', input: { warehouseId: fx.warehouses.pnq, materialId: fx.materials.bearing, type: 'DAMAGE_WRITE_OFF', quantity: 2, reason: 'Two units rusted' } }],
      'Write-off of 2 bearings at Pune approved',
    );
    const r = await run(pnqOp, 'Report 2 rusted bearings at Pune');
    expect(r.answer.headline).toMatch(/^Awaiting approval/);
    expect(r.answer.headline).not.toMatch(/\bapproved\b/);
    expect(r.groundingIssues.join(' ')).toMatch(/implied the action was already carried out/);
    expect((await ActionDraft.findById(r.actionIds[0]).lean())!.state).toBe('PENDING');
  });

  it('auditors cannot start runs, so they cannot draft actions', async () => {
    const res = await auditor.post('/api/v1/ai/runs', { prompt: 'Write off 10 bearings at Pune', context: {} }, { idempotencyKey: null });
    expect(res.status).toBe(403);
  });
});

describe('query transparency and traceability', () => {
  it('query_records compiles a scoped query, returns it with the rows, and records the driver-level operations', async () => {
    agent('TRACEABILITY', [{ name: 'query_records', input: { entity: 'movements', filters: { skus: ['BRG-6205'] }, groupBy: 'warehouse', metric: 'quantity' } }]);
    const r = await run(pnqMgr, 'Net bearing movement per warehouse');
    const step = r.steps.find((s: { name: string }) => s.name === 'query_records');
    expect(step.status).toBe('OK');
    expect(step.input).toMatchObject({ entity: 'movements', groupBy: 'warehouse' });
    const agg = step.dataAccess.find((d: { collection: string; operation: string }) => d.collection === 'movements' && d.operation === 'aggregate');
    expect(agg.query).toContain('warehouseId: {$in: [ObjectId("' + fx.warehouses.pnq + '")]}');
    const ev = r.evidence.find((e: { kind: string }) => e.kind === 'QUERY');
    expect(ev.data.compiled.scopeApplied).toBe('Restricted to your warehouses');
    expect(ev.data.rows.map((x: { group: string }) => x.group)).toEqual(['PNQ-01']);
    expect(ev.data.rows[0]).toMatchObject({ display: '35 PCS' });
  });

  it('rejects unknown filter values instead of guessing, and hides the audit log from operators', async () => {
    agent('INVENTORY_INSIGHT', [{ name: 'query_records', input: { entity: 'transfers', filters: { statuses: ['LOST'] } } }]);
    const bad = await run(admin, 'Show lost transfers');
    expect(bad.steps.find((s: { name: string }) => s.name === 'query_records')).toMatchObject({ status: 'ERROR', errorCode: 'VALIDATION_FAILED' });

    agent('TRACEABILITY', [{ name: 'query_records', input: { entity: 'audit', filters: {} } }]);
    const op = await run(pnqOp, 'Show the audit log');
    expect(op.steps.find((s: { name: string }) => s.name === 'query_records')).toMatchObject({ status: 'ERROR', errorCode: 'FORBIDDEN' });
  });

  it('trace_material returns the chain of custody including copilot-approved write-offs and the transfer', async () => {
    agent('TRACEABILITY', [{ name: 'trace_material', input: { materialId: fx.materials.bearing } }]);
    const r = await run(admin, 'Trace bearing BRG-6205');
    const ev = r.evidence.find((e: { kind: string }) => e.kind === 'MOVEMENTS');
    const types = ev.data.movements.map((m: { type: string }) => m.type);
    expect(types).toContain('DAMAGE_WRITE_OFF');
    expect(types).toContain('RESERVATION');
    expect(ev.data.movements.find((m: { type: string }) => m.type === 'DAMAGE_WRITE_OFF')).toMatchObject({ warehouse: 'PNQ-01', actor: 'Admin' });
    expect(ev.data.custody.some((c: { event: string; from: string; to: string }) => c.event === 'DISPATCH' && c.from === 'BLR-01' && c.to === 'PNQ-01')).toBe(true);
    expect(ev.data.discrepancies).toHaveLength(1);
    expect(r.groundingIssues).toEqual([]);
  });
});

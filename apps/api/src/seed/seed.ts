import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import { DEFAULT_POLICY, DEFAULT_SCALE, type TransferAction, type TransferDto } from '@veyra/contracts';
import type { Actor } from '@veyra/domain';
import type { RequestContext } from '../platform/request-context.js';
import { OutboxEvent } from '../platform/outbox.js';
import { AuditEvent } from '../platform/audit.js';
import { Org, User } from '../modules/identity/identity.models.js';
import { hashPassword } from '../modules/identity/identity.module.js';
import { createWarehouse, upsertRoute } from '../modules/warehouse/warehouse.module.js';
import { createMaterial } from '../modules/catalog/catalog.module.js';
import { adjustStock, updateStockPolicy } from '../modules/inventory/inventory.module.js';
import { Inventory, Movement, Reservation } from '../modules/inventory/inventory.models.js';
import { createTransfer, executeTransferAction } from '../modules/transfer/transfer.commands.js';
import { Transfer } from '../modules/transfer/transfer.models.js';
import { RouteLane } from '../modules/warehouse/warehouse.models.js';
import { PolicyModel, invalidatePolicyCache } from '../modules/policy/policy.module.js';
import { runRadarScan } from '../modules/intelligence/radar.js';
import { Alert, Plan, Proposal } from '../modules/intelligence/intelligence.models.js';
import { createRebalancePlan } from '../modules/intelligence/planning.js';
import { confirmProposal, createProposal, expireProposals, rejectProposal } from '../modules/intelligence/proposals.js';
import { processEvent, rebuildMovementProjection } from '../modules/events/consumers.js';
import { CARRIERS, DISTANCE_KM, LANE_OVERRIDES, MATERIALS, ORG, USERS, WAREHOUSES } from './data.js';

const H = 3_600_000;
const D = 24 * H;

/** Deterministic PRNG (mulberry32) so every seed produces the same dataset. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => Math.floor(next() * (max - min + 1)) + min,
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]!,
    chance: (p: number) => next() < p,
  };
}

export interface SeedOptions {
  password: string;
  historyTransfers: number;
  log?: (msg: string) => void;
}

export interface SeedSummary {
  orgId: string;
  warehouses: number;
  materials: number;
  positions: number;
  transfers: number;
  movements: number;
  alerts: number;
  users: string[];
}

interface Ctx {
  users: Map<string, { actor: Actor }>;
  warehouseIds: Map<string, string>;
  materialIds: Map<string, { id: string; scale: number; uom: string; handling: string[]; lots?: string[] }>;
}

export async function seedDemo(opts: SeedOptions): Promise<SeedSummary> {
  const log = opts.log ?? (() => undefined);
  const rnd = prng(2026);
  const now = Date.now();

  const existing = await Org.findOne({ slug: ORG.slug }).lean();
  if (existing) throw new Error(`Demo organisation already exists (${existing._id.toString()}). Re-run with --reset to recreate it.`);

  // ------------------------------------------------------------- org, users, policy
  const org = await Org.create(ORG);
  const orgId = org._id.toString();
  await PolicyModel.create({ orgId: org._id, version: 1, policy: DEFAULT_POLICY, updatedAt: new Date(now - 90 * D), changeNote: 'Initial policy' });
  invalidatePolicyCache();
  const passwordHash = await hashPassword(opts.password);
  const userDocs = new Map<string, { _id: Types.ObjectId; name: string; role: Actor['role'] }>();
  for (const u of USERS) {
    const doc = await User.create({ orgId: org._id, email: u.email, name: u.name, role: u.role, warehouseIds: [], passwordHash, active: true, version: 0 });
    userDocs.set(u.email, { _id: doc._id, name: u.name, role: u.role });
  }
  const ctxs: Ctx = { users: new Map(), warehouseIds: new Map(), materialIds: new Map() };
  const actorFor = (email: string): Actor => {
    const u = userDocs.get(email)!;
    const def = USERS.find((x) => x.email === email)!;
    return {
      userId: u._id.toString(),
      orgId,
      role: u.role,
      name: u.name,
      warehouseIds: def.warehouses.map((c) => ctxs.warehouseIds.get(c)!).filter(Boolean),
      channel: 'USER',
    };
  };
  const ctxOf = (email: string): RequestContext => {
    const requestId = `seed-${randomUUID().slice(0, 8)}`;
    return { actor: actorFor(email), requestId, correlationId: requestId, idempotencyKey: randomUUID() };
  };
  const ADMIN = 'admin@veyra.demo';

  // ------------------------------------------------------------- warehouses and routes
  for (const w of WAREHOUSES) {
    const dto = await createWarehouse(ctxOf(ADMIN), w);
    ctxs.warehouseIds.set(w.code, dto.id);
  }
  for (const u of USERS) {
    const ids = u.warehouses.map((c) => new Types.ObjectId(ctxs.warehouseIds.get(c)!));
    await User.updateOne({ email: u.email }, { $set: { warehouseIds: ids } });
  }
  log(`Created ${WAREHOUSES.length} warehouses and ${USERS.length} users`);

  const caps = new Map(WAREHOUSES.map((w) => [w.code, w.capabilities]));
  let routes = 0;
  for (const [pair, km] of Object.entries(DISTANCE_KM)) {
    const [a, b] = pair.split('|') as [string, string];
    if ((a === 'AMD-01' && b === 'CCU-01') || (a === 'MAA-01' && b === 'CCU-01')) continue; // lanes deliberately not served
    for (const [src, dst] of [
      [a, b],
      [b, a],
    ] as const) {
      const override = LANE_OVERRIDES[`${src}>${dst}`];
      const costPerUnitPaise = override?.costPerUnitPaise ?? Math.round((300 + km * 0.9) / 50) * 50;
      const leadTimeHours = override?.leadTimeHours ?? Math.max(24, Math.ceil(km / 450) * 24);
      const laneCaps = (caps.get(src) ?? []).filter((c) => (caps.get(dst) ?? []).includes(c));
      await upsertRoute(ctxOf(ADMIN), {
        sourceWarehouseId: ctxs.warehouseIds.get(src)!,
        destinationWarehouseId: ctxs.warehouseIds.get(dst)!,
        costPerUnitPaise,
        leadTimeHours,
        capabilities: laneCaps,
        active: true,
      });
      routes += 1;
    }
  }
  log(`Configured ${routes} route assumptions`);

  // ------------------------------------------------------------- materials and opening balances
  for (const mat of MATERIALS) {
    const scale = DEFAULT_SCALE[mat.uom];
    const unit = 10 ** scale;
    const dto = await createMaterial(ctxOf(ADMIN), {
      sku: mat.sku,
      name: mat.name,
      category: mat.category,
      description: mat.description,
      uom: mat.uom,
      trackingMode: mat.trackingMode ?? 'NONE',
      specifications: mat.specifications ?? [],
      handlingRequirements: mat.handlingRequirements ?? [],
      defaultSafetyStock: mat.safety * unit,
      defaultTargetStock: mat.target * unit,
      freightFactorBp: mat.freightFactorBp ?? 10_000,
    });
    ctxs.materialIds.set(mat.sku, { id: dto.id, scale, uom: mat.uom, handling: mat.handlingRequirements ?? [], lots: mat.lots });
    if (mat.sku === 'BRG-6205') continue;
    for (const code of mat.stockedAt) {
      const whCaps = caps.get(code) ?? [];
      if ((mat.handlingRequirements ?? []).some((r) => !whCaps.includes(r))) continue;
      // Skew distribution: most sites healthy, some lean, a few with excess.
      const roll = rnd.next();
      const factor = roll < 0.11 ? 0.15 + rnd.next() * 0.27 : roll > 0.9 ? 2.0 + rnd.next() * 0.8 : 1.15 + rnd.next() * 0.6;
      const total = Math.max(1, Math.round(mat.target * factor)) * unit;
      const lots = mat.lots ?? [undefined];
      let remaining = total;
      for (const [i, lot] of lots.entries()) {
        const q = i === lots.length - 1 ? remaining : Math.round(total * (0.4 + rnd.next() * 0.2));
        remaining -= q;
        if (q <= 0) continue;
        await adjustStock(ctxOf(ADMIN), {
          warehouseId: ctxs.warehouseIds.get(code)!,
          materialId: dto.id,
          ...(lot ? { lotNumber: lot } : {}),
          type: 'OPENING_BALANCE',
          quantity: q,
          reason: 'Opening balance from legacy system migration',
          reference: `MIG-${code}-${mat.sku}`.slice(0, 80),
        });
      }
    }
  }
  log(`Created ${MATERIALS.length} materials with opening balances`);

  // ------------------------------------------------------------- golden demo scenario (spec §9.4)
  const brg = ctxs.materialIds.get('BRG-6205')!;
  for (const [code, qty, safety, target] of [
    ['PNQ-01', 80, 150, 300],
    ['BLR-01', 650, 350, 500],
    ['MAA-01', 400, 300, 350],
  ] as const) {
    const res = await adjustStock(ctxOf(ADMIN), { warehouseId: ctxs.warehouseIds.get(code)!, materialId: brg.id, type: 'OPENING_BALANCE', quantity: qty, reason: 'Opening balance from legacy system migration' });
    await updateStockPolicy(ctxOf(ADMIN), res.result.inventory.id, { safetyStock: safety, targetStock: target, expectedVersion: res.result.inventory.version });
  }

  // Everything so far happened "at migration time".
  await shiftAll(orgId, now - 75 * D);

  // ------------------------------------------------------------- transfer history
  const managersOf = (code: string) => USERS.filter((u) => u.role === 'WAREHOUSE_MANAGER' && u.warehouses.includes(code)).map((u) => u.email);
  const sourceActor = (code: string) => managersOf(code)[0] ?? ADMIN;
  const destActor = (code: string) => managersOf(code)[0] ?? ADMIN;
  const requester = (dst: string) => (dst === 'PNQ-01' && rnd.chance(0.4) ? 'pune.operator@veyra.demo' : destActor(dst));
  const candidateMaterials = MATERIALS.filter((m) => m.sku !== 'BRG-6205');

  async function act(email: string, id: string, action: TransferAction, body: Record<string, unknown>): Promise<TransferDto> {
    const { result } = await executeTransferAction(ctxOf(email), id, action, body as never);
    return result;
  }

  async function pickLine(): Promise<{ src: string; dst: string; sku: string; materialId: string; lot?: string; quantity: number } | null> {
    for (let attempt = 0; attempt < 30; attempt++) {
      const mat = rnd.pick(candidateMaterials);
      const info = ctxs.materialIds.get(mat.sku)!;
      const sources = mat.stockedAt.filter((c) => (mat.handlingRequirements ?? []).every((r) => (caps.get(c) ?? []).includes(r)));
      if (sources.length === 0) continue;
      const src = rnd.pick(sources);
      // Realistic lanes: move stock between sites that both plan this material.
      const dsts = mat.stockedAt.filter((c) => c !== src && (mat.handlingRequirements ?? []).every((r) => (caps.get(c) ?? []).includes(r)));
      if (dsts.length === 0) continue;
      const dst = rnd.pick(dsts);
      const positions = await Inventory.find({ orgId: new Types.ObjectId(orgId), warehouseId: new Types.ObjectId(ctxs.warehouseIds.get(src)!), materialId: new Types.ObjectId(info.id) }).lean();
      const pos = positions.sort((a, b) => b.onHand - b.reserved - (a.onHand - a.reserved))[0];
      if (!pos) continue;
      const available = pos.onHand - pos.reserved;
      const unit = 10 ** info.scale;
      const qty = Math.round(mat.target * (0.05 + rnd.next() * 0.12)) * unit;
      if (qty <= 0 || qty > available * 0.5) continue;
      return { src, dst, sku: mat.sku, materialId: info.id, lot: pos.lotKey === 'UNTRACKED' ? undefined : pos.lotKey, quantity: qty };
    }
    return null;
  }

  type Plan = 'COMPLETE' | 'COMPLETE_DISCREPANCY' | 'REJECT' | 'CANCEL_REQUESTED' | 'CANCEL_APPROVED';
  let historical = 0;
  for (let i = 0; i < opts.historyTransfers; i++) {
    const line = await pickLine();
    if (!line) continue;
    const roll = rnd.next();
    const plan: Plan = roll < 0.07 ? 'REJECT' : roll < 0.1 ? 'CANCEL_REQUESTED' : roll < 0.13 ? 'CANCEL_APPROVED' : roll < 0.22 ? 'COMPLETE_DISCREPANCY' : 'COMPLETE';
    const requestedBy = requester(line.dst);
    const created = await createTransfer(ctxOf(requestedBy), {
      sourceWarehouseId: ctxs.warehouseIds.get(line.src)!,
      destinationWarehouseId: ctxs.warehouseIds.get(line.dst)!,
      priority: rnd.pick(['NORMAL', 'NORMAL', 'NORMAL', 'HIGH', 'LOW', 'CRITICAL'] as const),
      reason: rnd.pick(['Line-side replenishment', 'Project allocation', 'Safety stock top-up', 'Customer order build', 'Maintenance shutdown kit']),
      lines: [{ materialId: line.materialId, quantity: line.quantity, ...(line.lot ? { lotNumber: line.lot } : {}) }],
    });
    let t = created.result;
    const t0 = now - rnd.int(3, 60) * D - rnd.int(0, 20) * H;
    const times: Partial<Record<string, number>> = { create: t0 };
    let cursor = t0;
    const step = (minH: number, maxH: number) => (cursor += rnd.int(minH, maxH) * H);
    if (plan === 'REJECT') {
      t = await act(sourceActor(line.src), t.id, 'reject', { expectedVersion: t.version, reason: rnd.pick(['Stock committed to a customer order', 'Destination should source locally', 'Quality hold on source batch']) });
      times.reject = step(2, 20);
    } else if (plan === 'CANCEL_REQUESTED') {
      t = await act(requestedBy, t.id, 'cancel', { expectedVersion: t.version, reason: 'Requirement withdrawn by planning' });
      times.cancel = step(1, 12);
    } else {
      t = await act(sourceActor(line.src), t.id, 'approve', { expectedVersion: t.version });
      times.approve = step(1, 10);
      if (plan === 'CANCEL_APPROVED') {
        t = await act(sourceActor(line.src), t.id, 'cancel', { expectedVersion: t.version, reason: 'Vehicle unavailable; re-planned on another lane' });
        times.cancel = step(2, 24);
      } else {
        t = await act(sourceActor(line.src), t.id, 'dispatch', { expectedVersion: t.version, carrier: rnd.pick(CARRIERS), trackingReference: `LR-${rnd.int(100000, 999999)}` });
        times.dispatch = step(3, 18);
        const lead = (await routeLead(orgId, ctxs.warehouseIds.get(line.src)!, ctxs.warehouseIds.get(line.dst)!)) ?? 48;
        const lineId = t.lines[0]!.lineId;
        if (plan === 'COMPLETE_DISCREPANCY') {
          const short = Math.max(1, Math.round(line.quantity * (0.02 + rnd.next() * 0.06)));
          const damaged = rnd.chance(0.5) ? Math.max(1, Math.round(short / 2)) : 0;
          t = await act(destActor(line.dst), t.id, 'receive', { expectedVersion: t.version, lines: [{ lineId, receivedQuantity: line.quantity - short, damagedQuantity: damaged, note: 'Count at dock differs from LR' }] });
          times.receive = step(lead, lead + 12);
          if (rnd.chance(0.5)) {
            t = await act(destActor(line.dst), t.id, 'resolve', { expectedVersion: t.version, resolution: 'RECOUNT', reason: 'Second count found cartons in staging lane', lines: [{ lineId, receivedQuantity: line.quantity, damagedQuantity: 0 }] });
          } else {
            t = await act(ADMIN, t.id, 'resolve', { expectedVersion: t.version, resolution: 'ACCEPT_VARIANCE', reason: `Carrier claim CLM-${rnd.int(1000, 9999)} raised` });
          }
          times.resolve = step(4, 30);
        } else {
          t = await act(destActor(line.dst), t.id, 'receive', { expectedVersion: t.version, lines: [{ lineId, receivedQuantity: line.quantity }] });
          times.receive = step(lead - 6, lead + 10);
        }
        t = await act(destActor(line.dst), t.id, 'complete', { expectedVersion: t.version });
        times.complete = step(1, 6);
      }
    }
    // Long lanes can push a short-age timeline past "now": shift it so it ends at least an hour ago.
    const overshoot = cursor - (now - H);
    if (overshoot > 0) for (const k of Object.keys(times)) times[k] = times[k]! - overshoot;
    await backdateTransfer(t.id, times);
    historical += 1;
  }
  log(`Created ${historical} historical transfers`);

  // ------------------------------------------------------------- current in-flight work
  const live: { state: 'REQUESTED' | 'APPROVED' | 'DISPATCHED' | 'RECEIVED' | 'DISCREPANCY'; ageH: number; neededInH?: number; priority?: 'HIGH' | 'CRITICAL' | 'NORMAL'; stale?: boolean }[] = [
    { state: 'REQUESTED', ageH: 7, priority: 'HIGH' },
    { state: 'REQUESTED', ageH: 2 },
    { state: 'REQUESTED', ageH: 30, neededInH: -10, priority: 'CRITICAL' },
    { state: 'REQUESTED', ageH: 1 },
    { state: 'APPROVED', ageH: 10 },
    { state: 'APPROVED', ageH: 5, neededInH: 48 },
    { state: 'APPROVED', ageH: 3 },
    { state: 'DISPATCHED', ageH: 120, stale: true },
    { state: 'DISPATCHED', ageH: 20 },
    { state: 'DISPATCHED', ageH: 8, neededInH: 40 },
    { state: 'RECEIVED', ageH: 60 },
    { state: 'RECEIVED', ageH: 40 },
    { state: 'DISCREPANCY', ageH: 80, stale: true },
    { state: 'DISCREPANCY', ageH: 50 },
  ];
  for (const spec of live) {
    const line = await pickLine();
    if (!line) continue;
    const created = await createTransfer(ctxOf(requester(line.dst)), {
      sourceWarehouseId: ctxs.warehouseIds.get(line.src)!,
      destinationWarehouseId: ctxs.warehouseIds.get(line.dst)!,
      priority: spec.priority ?? 'NORMAL',
      reason: 'Planned replenishment',
      ...(spec.neededInH !== undefined ? { neededBy: new Date(now + spec.neededInH * H).toISOString() } : {}),
      lines: [{ materialId: line.materialId, quantity: line.quantity, ...(line.lot ? { lotNumber: line.lot } : {}) }],
    });
    let t = created.result;
    const t0 = now - spec.ageH * H;
    const times: Partial<Record<string, number>> = { create: t0 };
    const span = spec.ageH * H;
    if (spec.state !== 'REQUESTED') {
      t = await act(sourceActor(line.src), t.id, 'approve', { expectedVersion: t.version });
      times.approve = t0 + span * 0.15;
    }
    if (['DISPATCHED', 'RECEIVED', 'DISCREPANCY'].includes(spec.state)) {
      t = await act(sourceActor(line.src), t.id, 'dispatch', { expectedVersion: t.version, carrier: rnd.pick(CARRIERS), trackingReference: `LR-${rnd.int(100000, 999999)}` });
      times.dispatch = t0 + span * (spec.stale && spec.state === 'DISPATCHED' ? 0.1 : 0.3);
    }
    if (spec.state === 'RECEIVED') {
      t = await act(destActor(line.dst), t.id, 'receive', { expectedVersion: t.version, lines: [{ lineId: t.lines[0]!.lineId, receivedQuantity: line.quantity }] });
      times.receive = t0 + span * 0.85;
    }
    if (spec.state === 'DISCREPANCY') {
      t = await act(destActor(line.dst), t.id, 'receive', {
        expectedVersion: t.version,
        lines: [{ lineId: t.lines[0]!.lineId, receivedQuantity: Math.max(0, line.quantity - Math.max(1, Math.round(line.quantity * 0.06))), damagedQuantity: Math.max(1, Math.round(line.quantity * 0.02)), note: 'Two cartons crushed; seal intact' }],
      });
      times.receive = t0 + span * (spec.stale ? 0.4 : 0.7);
    }
    await backdateTransfer(t.id, times);
  }
  log(`Created ${live.length} in-flight transfers`);

  // ------------------------------------------------------------- recommendation history
  await runRadarScan(orgId, 'seed');
  const opportunities = await Alert.find({ orgId: org._id, active: true, type: 'REBALANCE_OPPORTUNITY' }).lean();
  const usable = opportunities.filter((a) => a.materialId?.toString() !== brg.id).slice(0, 3);
  for (const [i, a] of usable.entries()) {
    const destCode = WAREHOUSES.find((w) => ctxs.warehouseIds.get(w.code) === a.warehouseId!.toString())!.code;
    const email = destActor(destCode);
    const plan = await createRebalancePlan(ctxOf(email), { materialId: a.materialId!.toString(), destinationWarehouseId: a.warehouseId!.toString(), objective: 'COST', excludeWarehouseIds: [] });
    if (plan.legs.length === 0) continue;
    const proposal = await createProposal(ctxOf(email), { planId: plan.id, legIndexes: [0] });
    if (i === 0) {
      const { result } = await confirmProposal(ctxOf(email), proposal.id, proposal.planHash);
      const t = (await Transfer.findById(result.transferIds[0]).lean())!;
      const src = WAREHOUSES.find((w) => ctxs.warehouseIds.get(w.code) === t.sourceWarehouseId.toString())!.code;
      let dto = await act(sourceActor(src), t._id.toString(), 'approve', { expectedVersion: t.version });
      dto = await act(sourceActor(src), dto.id, 'dispatch', { expectedVersion: dto.version, carrier: rnd.pick(CARRIERS) });
      dto = await act(email, dto.id, 'receive', { expectedVersion: dto.version, lines: dto.lines.map((l) => ({ lineId: l.lineId, receivedQuantity: l.quantity })) });
      dto = await act(email, dto.id, 'complete', { expectedVersion: dto.version });
      await backdateTransfer(dto.id, { create: now - 4 * D, approve: now - 4 * D + 3 * H, dispatch: now - 3 * D - 12 * H, receive: now - 2 * D, complete: now - 2 * D + 2 * H });
      await Proposal.updateOne({ _id: new Types.ObjectId(proposal.id) }, { $set: { createdAt: new Date(now - 4 * D - H), decidedAt: new Date(now - 4 * D) } });
    } else if (i === 1) {
      await rejectProposal(ctxOf(email), proposal.id, 'Prefer to wait for the inbound supplier delivery');
      await Proposal.updateOne({ _id: new Types.ObjectId(proposal.id) }, { $set: { createdAt: new Date(now - 3 * D), decidedAt: new Date(now - 3 * D + H) } });
    } else {
      await Proposal.updateOne({ _id: new Types.ObjectId(proposal.id) }, { $set: { createdAt: new Date(now - 2 * D), expiresAt: new Date(now - 2 * D + 30 * 60_000) } });
      await expireProposals(orgId);
    }
  }
  await Plan.deleteMany({ orgId: org._id });

  // ------------------------------------------------------------- derived state
  await runRadarScan(orgId, 'seed');
  const pending = await OutboxEvent.find({ orgId: org._id, status: 'PENDING' }).sort({ occurredAt: 1 }).select({ eventId: 1 }).lean();
  for (const e of pending) {
    await processEvent(e.eventId);
    await OutboxEvent.updateOne({ eventId: e.eventId }, { $set: { status: 'PROCESSED', processedAt: new Date() } });
  }
  // A running worker may have applied some events before they were backdated; rebuild the
  // projection deterministically from the (now backdated) event log.
  const rebuilt = await rebuildMovementProjection(orgId);
  log(`Processed ${pending.length} pending outbox events; rebuilt analytics projection from ${rebuilt.events} events over ${rebuilt.days} days`);

  return {
    orgId,
    warehouses: WAREHOUSES.length,
    materials: MATERIALS.length,
    positions: await Inventory.countDocuments({ orgId: org._id }),
    transfers: await Transfer.countDocuments({ orgId: org._id }),
    movements: await Movement.countDocuments({ orgId: org._id }),
    alerts: await Alert.countDocuments({ orgId: org._id, active: true }),
    users: USERS.map((u) => `${u.email} (${u.role}${u.warehouses.length ? `: ${u.warehouses.join(', ')}` : ''})`),
  };
}

async function routeLead(orgId: string, src: string, dst: string): Promise<number | null> {
  const r = await RouteLane.findOne({ orgId: new Types.ObjectId(orgId), sourceWarehouseId: new Types.ObjectId(src), destinationWarehouseId: new Types.ObjectId(dst) }).lean();
  return r?.leadTimeHours ?? null;
}

/** Moves every timestamp created so far for this org to `at` (initial migration time). */
async function shiftAll(orgId: string, at: number): Promise<void> {
  const o = new Types.ObjectId(orgId);
  const d = new Date(at);
  await Movement.updateMany({ orgId: o }, { $set: { createdAt: d } });
  await AuditEvent.updateMany({ orgId: o }, { $set: { at: d } });
  await OutboxEvent.updateMany({ orgId: o }, { $set: { occurredAt: d, nextAttemptAt: d } });
  await Inventory.collection.updateMany({ orgId: o }, { $set: { createdAt: d, updatedAt: d } });
}

const EVENT_TO_ACTION: Record<string, string> = {
  TransferRequested: 'create',
  TransferApproved: 'approve',
  StockReserved: 'approve',
  TransferRejected: 'reject',
  TransferCancelled: 'cancel',
  ReservationReleased: 'cancel',
  TransferDispatched: 'dispatch',
  TransferReceived: 'receive',
  DiscrepancyDetected: 'receive',
  DiscrepancyResolved: 'resolve',
  TransferCompleted: 'complete',
};

/** Rewrites a seeded transfer's timeline (history, milestones, ledger, audit, outbox) to the given times. */
async function backdateTransfer(id: string, times: Partial<Record<string, number>>): Promise<void> {
  const _id = new Types.ObjectId(id);
  const t = await Transfer.findById(_id).lean();
  if (!t) return;
  const at = (action: string) => new Date(times[action] ?? times.create!);
  const history = t.history.map((h) => ({ ...h, at: at(h.action) }));
  const milestones: Record<string, Date> = {};
  for (const h of history) {
    const status = h.toStatus;
    if (!milestones[status] || h.action === 'resolve') milestones[status] = h.at;
  }
  if (t.discrepancy) milestones.DISCREPANCY = at('receive');
  const last = history[history.length - 1]!.at;
  await Transfer.collection.updateOne(
    { _id },
    {
      $set: {
        history,
        milestones,
        createdAt: at('create'),
        updatedAt: last,
        ...(t.dispatch ? { 'dispatch.at': at('dispatch') } : {}),
        ...(t.discrepancy ? { 'discrepancy.openedAt': at('receive'), ...(t.discrepancy.resolvedAt ? { 'discrepancy.resolvedAt': at('resolve') } : {}) } : {}),
      },
    },
  );
  const movements = await Movement.find({ transferId: _id }).lean();
  for (const m of movements) {
    const action = m.type === 'RESERVATION' ? 'approve' : m.type === 'RESERVATION_RELEASE' ? 'cancel' : 'complete';
    await Movement.updateOne({ _id: m._id }, { $set: { createdAt: at(action) } });
  }
  const audits = await AuditEvent.find({ entityId: _id }).lean();
  for (const a of audits) {
    const action = a.action.replace('transfer.', '');
    await AuditEvent.updateOne({ _id: a._id }, { $set: { at: at(action) } });
  }
  const events = await OutboxEvent.find({ aggregateId: id }).lean();
  for (const e of events) {
    const action = EVENT_TO_ACTION[e.type] ?? 'create';
    await OutboxEvent.updateOne({ _id: e._id }, { $set: { occurredAt: at(action) } });
  }
  await Reservation.collection.updateMany({ transferId: _id }, { $set: { createdAt: at('approve') } });
}

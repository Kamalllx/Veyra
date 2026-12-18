import { z } from 'zod';
import {
  ACTIVE_TRANSFER_STATUSES,
  analyticsQuerySchema,
  objectIdSchema,
  type AnalyticsDto,
  type DashboardDto,
} from '@veyra/contracts';
import { canReadWarehouse, warehouseScope } from '@veyra/domain';
import type { Types } from 'mongoose';
import { type ApiRouter } from '../../platform/http/router.js';
import { forbidden, notFound } from '../../platform/errors.js';
import { cursorFrom, decodeCursor, keysetFilter, oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { Warehouse } from '../warehouse/warehouse.models.js';
import { Inventory, Movement, Reservation, type InventoryDoc, type MovementDoc } from '../inventory/inventory.models.js';
import { Transfer, type TransferDoc } from '../transfer/transfer.models.js';
import { Lot, Material, type MaterialDoc } from '../catalog/material.models.js';
import { Alert, Proposal } from '../intelligence/intelligence.models.js';
import { AgentRun } from '../ai/ai.models.js';
import { MovementDaily, ProjectionState } from '../events/consumers.js';
import { getPolicy } from '../policy/policy.module.js';
import { toInventoryRows, toMovementDtos } from '../inventory/inventory.module.js';
import { toTransferSummaries } from '../transfer/transfer.queries.js';
import { loadWarehouses, warehouseRef } from '../shared/refs.js';

const H = 3_600_000;

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]! * 10) / 10;
}

function transferScope(ctx: RequestContext): Record<string, unknown> {
  const scope = warehouseScope(ctx.actor);
  if (!scope) return {};
  const ids = scope.map(oid);
  return { $or: [{ sourceWarehouseId: { $in: ids } }, { destinationWarehouseId: { $in: ids } }] };
}

export async function dashboard(ctx: RequestContext, days: number): Promise<DashboardDto> {
  const orgId = oid(ctx.actor.orgId);
  const { policy } = await getPolicy(ctx.actor.orgId);
  const scope = transferScope(ctx);
  const since = new Date(Date.now() - days * 24 * H);
  const approvalFilter: Record<string, unknown> =
    ctx.actor.role === 'ADMIN' || ctx.actor.role === 'AUDITOR'
      ? { orgId, status: 'REQUESTED' }
      : { orgId, status: 'REQUESTED', sourceWarehouseId: { $in: ctx.actor.warehouseIds.map(oid) } };
  const [activeWarehouses, positions, materialsTracked, pendingApprovals, activeTransfers, inTransit, overdue, discrepancies, alerts, pendingProposals, terminal] =
    await Promise.all([
      Warehouse.countDocuments({ orgId, status: 'ACTIVE' }),
      Inventory.find({ orgId }).select({ onHand: 1, reserved: 1, safetyStock: 1, targetStock: 1 }).lean<InventoryDoc[]>(),
      Inventory.distinct('materialId', { orgId, onHand: { $gt: 0 } }),
      Transfer.countDocuments(approvalFilter),
      Transfer.countDocuments({ orgId, status: { $in: ACTIVE_TRANSFER_STATUSES }, ...scope }),
      Transfer.countDocuments({ orgId, status: 'DISPATCHED', ...scope }),
      Transfer.countDocuments({ orgId, status: { $in: ACTIVE_TRANSFER_STATUSES }, neededBy: { $lt: new Date(Date.now() - policy.overdueGraceHours * H) }, ...scope }),
      Transfer.countDocuments({ orgId, status: 'DISCREPANCY', ...scope }),
      Alert.aggregate<{ _id: string; n: number }>([{ $match: { orgId, active: true } }, { $group: { _id: '$severity', n: { $sum: 1 } } }]),
      Proposal.countDocuments({ orgId, state: 'PROPOSED', expiresAt: { $gt: new Date() } }),
      Transfer.find({ orgId, status: { $in: ['COMPLETED', 'REJECTED', 'CANCELLED'] }, updatedAt: { $gte: since }, ...scope })
        .select({ status: 1, milestones: 1, discrepancy: 1 })
        .lean<TransferDoc[]>(),
    ]);
  const atRisk = positions.filter((p) => p.safetyStock > 0 && p.onHand - p.reserved < p.safetyStock).length;
  const excess = positions.filter((p) => p.targetStock > 0 && (p.onHand - p.reserved) * 10_000 > p.targetStock * policy.excessMultiplierBp).length;
  const alertCounts = Object.fromEntries(alerts.map((a) => [a._id, a.n]));
  const completedDocs = terminal.filter((t) => t.status === 'COMPLETED' && t.milestones?.COMPLETED && new Date(t.milestones.COMPLETED) >= since);
  const rejected = terminal.filter((t) => t.status === 'REJECTED').length;
  const cancelled = terminal.filter((t) => t.status === 'CANCELLED').length;
  const leadTimes = completedDocs
    .filter((t) => t.milestones.APPROVED)
    .map((t) => (new Date(t.milestones.COMPLETED!).getTime() - new Date(t.milestones.APPROVED!).getTime()) / H);
  const decided = completedDocs.length + rejected + cancelled;
  return {
    generatedAt: new Date().toISOString(),
    kpis: {
      activeWarehouses,
      materialsTracked: materialsTracked.length,
      stockPositions: positions.length,
      atRiskPositions: atRisk,
      excessPositions: excess,
      pendingApprovals,
      activeTransfers,
      inTransit,
      overdueTransfers: overdue,
      openDiscrepancies: discrepancies,
      openAlerts: Object.values(alertCounts).reduce((s, n) => s + n, 0),
      criticalAlerts: alertCounts.CRITICAL ?? 0,
      pendingProposals,
    },
    window: {
      days,
      completed: completedDocs.length,
      rejected,
      cancelled,
      completionRate: decided ? Math.round((completedDocs.length / decided) * 1000) / 10 : null,
      medianLeadTimeHours: percentile(leadTimes, 50),
      p90LeadTimeHours: percentile(leadTimes, 90),
      discrepancyRate: completedDocs.length ? Math.round((completedDocs.filter((t) => t.discrepancy).length / completedDocs.length) * 1000) / 10 : null,
    },
  };
}

async function analytics(ctx: RequestContext, days: number): Promise<AnalyticsDto> {
  const orgId = oid(ctx.actor.orgId);
  const since = new Date(Date.now() - days * 24 * H);
  const sinceDay = since.toISOString().slice(0, 10);
  const scope = transferScope(ctx);
  const [daily, projection, statusAgg, windowTransfers, proposals, runs] = await Promise.all([
    MovementDaily.find({ orgId, day: { $gte: sinceDay } }).sort({ day: 1 }).lean(),
    ProjectionState.findOne({ orgId, name: 'movement-daily' }).lean(),
    Transfer.aggregate<{ _id: string; n: number }>([{ $match: { orgId, ...scope } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Transfer.find({ orgId, createdAt: { $gte: since }, ...scope })
      .select({ status: 1, milestones: 1, sourceWarehouseId: 1, destinationWarehouseId: 1, sourceCode: 1, destinationCode: 1, discrepancy: 1 })
      .lean<TransferDoc[]>(),
    Proposal.find({ orgId, createdAt: { $gte: since } }).select({ state: 1, outcome: 1 }).lean(),
    AgentRun.find({ orgId, createdAt: { $gte: since } }).select({ status: 1, usage: 1, durationMs: 1 }).lean(),
  ]);
  // Fill every day so the chart never implies missing days are zero-activity without saying so.
  const byDay = new Map(daily.map((d) => [d.day, d]));
  const trend = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.now() - i * 24 * H).toISOString().slice(0, 10);
    const d = byDay.get(day);
    trend.push({ day, transfersCreated: d?.transfersCreated ?? 0, transfersCompleted: d?.transfersCompleted ?? 0, adjustments: d?.adjustments ?? 0, linesMoved: d?.linesMoved ?? 0 });
  }
  const lanes = new Map<string, { source: string; destination: string; transfers: number; leads: number[] }>();
  const activity = new Map<string, { outbound: number; inbound: number; discrepancies: number }>();
  const bump = (id: string, f: 'outbound' | 'inbound' | 'discrepancies') => {
    const a = activity.get(id) ?? { outbound: 0, inbound: 0, discrepancies: 0 };
    a[f] += 1;
    activity.set(id, a);
  };
  for (const t of windowTransfers) {
    bump(t.sourceWarehouseId.toString(), 'outbound');
    bump(t.destinationWarehouseId.toString(), 'inbound');
    if (t.discrepancy) bump(t.destinationWarehouseId.toString(), 'discrepancies');
    if (t.status !== 'COMPLETED') continue;
    const key = `${t.sourceCode}>${t.destinationCode}`;
    const lane = lanes.get(key) ?? { source: t.sourceCode, destination: t.destinationCode, transfers: 0, leads: [] };
    lane.transfers += 1;
    if (t.milestones.APPROVED && t.milestones.COMPLETED) lane.leads.push((new Date(t.milestones.COMPLETED).getTime() - new Date(t.milestones.APPROVED).getTime()) / H);
    lanes.set(key, lane);
  }
  const ws = await loadWarehouses(ctx.actor.orgId, activity.keys());
  const count = (s: string) => proposals.filter((p) => p.state === s).length;
  const decided = count('CONFIRMED') + count('REJECTED');
  return {
    generatedAt: new Date().toISOString(),
    days,
    trend,
    projection: {
      lastEventAt: projection?.lastEventAt?.toISOString() ?? null,
      lastProcessedAt: projection?.lastProcessedAt?.toISOString() ?? null,
      source: 'Event-driven read model (analytics_movement_daily), updated asynchronously by the worker from outbox events',
    },
    statusBreakdown: statusAgg.map((s) => ({ status: s._id, count: s.n })).sort((a, b) => b.count - a.count),
    laneVolumes: [...lanes.values()]
      .map((l) => ({ source: l.source, destination: l.destination, transfers: l.transfers, medianLeadTimeHours: percentile(l.leads, 50) }))
      .sort((a, b) => b.transfers - a.transfers)
      .slice(0, 12),
    warehouseActivity: [...activity.entries()]
      .map(([id, a]) => ({ warehouse: warehouseRef(ws.get(id), id), ...a }))
      .sort((a, b) => b.outbound + b.inbound - (a.outbound + a.inbound)),
    recommendations: {
      created: proposals.length,
      confirmed: count('CONFIRMED'),
      rejected: count('REJECTED'),
      expired: count('EXPIRED'),
      stale: count('STALE'),
      resultingTransfersCompleted: proposals.reduce((s, p) => s + ((p.outcome as { transfersCompleted?: number } | undefined)?.transfersCompleted ?? 0), 0),
      acceptanceRate: decided ? Math.round((count('CONFIRMED') / decided) * 1000) / 10 : null,
    },
    ai: {
      runs: runs.length,
      succeeded: runs.filter((r) => r.status === 'SUCCEEDED').length,
      failed: runs.filter((r) => r.status === 'FAILED' || r.status === 'TIMED_OUT').length,
      tokens: runs.reduce((s, r) => s + (r.usage?.inputTokens ?? 0) + (r.usage?.outputTokens ?? 0), 0),
      medianDurationMs: percentile(runs.filter((r) => r.durationMs).map((r) => r.durationMs!), 50),
    },
  };
}

const traceQuery = z.object({
  materialId: objectIdSchema,
  lotKey: z.string().trim().max(40).optional(),
  warehouseId: objectIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  cursor: z.string().max(200).optional(),
});

export async function traceability(ctx: RequestContext, q: z.infer<typeof traceQuery>) {
  const material = await Material.findOne({ _id: oid(q.materialId), orgId: oid(ctx.actor.orgId) }).lean<MaterialDoc>();
  if (!material) throw notFound('Material');
  if (q.warehouseId && !canReadWarehouse(ctx.actor, q.warehouseId)) throw forbidden('You cannot view this warehouse ledger');
  const scope = warehouseScope(ctx.actor);
  const movementFilter: Record<string, unknown> = { orgId: material.orgId, materialId: material._id };
  if (q.lotKey) movementFilter.lotKey = q.lotKey;
  if (q.warehouseId) movementFilter.warehouseId = oid(q.warehouseId);
  else if (scope) movementFilter.warehouseId = { $in: scope.map(oid) };
  const keyset = keysetFilter('createdAt', 'desc', decodeCursor(q.cursor), 'date');
  const balanceFilter: Record<string, unknown> = { orgId: material.orgId, materialId: material._id };
  if (q.lotKey) balanceFilter.lotKey = q.lotKey;
  const transferFilter: Record<string, unknown> = { orgId: material.orgId, materialIds: material._id, ...transferScope(ctx) };
  const [movements, balances, lots, transfers, firstMovement, reservations] = await Promise.all([
    Movement.find(Object.keys(keyset).length ? { $and: [movementFilter, keyset] } : movementFilter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(q.limit + 1)
      .lean<MovementDoc[]>(),
    Inventory.find(balanceFilter).lean<InventoryDoc[]>(),
    Lot.find({ orgId: material.orgId, materialId: material._id }).sort({ createdAt: 1 }).lean(),
    Transfer.find(transferFilter).sort({ createdAt: -1 }).limit(200).lean<TransferDoc[]>(),
    Movement.findOne({ ...movementFilter, type: 'ADJUSTMENT' }).sort({ createdAt: 1 }).lean<MovementDoc>(),
    Reservation.find({ orgId: material.orgId, materialId: material._id, ...(scope ? { warehouseId: { $in: scope.map(oid) } } : {}) })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean(),
  ]);
  const hasMore = movements.length > q.limit;
  const page = movements.slice(0, q.limit);
  const relevantTransfers = q.lotKey ? transfers.filter((t) => t.lines.some((l) => l.lotKey === q.lotKey)) : transfers;
  const ws = await loadWarehouses(ctx.actor.orgId, [...relevantTransfers.flatMap((t) => [t.sourceWarehouseId, t.destinationWarehouseId]), ...lots.map((l) => l.firstSeenWarehouseId)]);
  const physical = relevantTransfers.flatMap((t) =>
    t.history
      .filter((h) => h.action === 'dispatch' || h.action === 'receive' || h.action === 'resolve')
      .map((h) => ({
        id: `${t._id.toString()}:${h.action}:${new Date(h.at).getTime()}`,
        at: new Date(h.at).toISOString(),
        kind: h.action === 'dispatch' ? 'DISPATCH' : h.action === 'receive' ? (h.toStatus === 'DISCREPANCY' ? 'DISCREPANCY' : 'RECEIPT') : 'DISCREPANCY_RESOLVED',
        transferId: t._id.toString(),
        transferNumber: t.number,
        from: warehouseRef(ws.get(t.sourceWarehouseId.toString()), t.sourceWarehouseId.toString()),
        to: warehouseRef(ws.get(t.destinationWarehouseId.toString()), t.destinationWarehouseId.toString()),
        quantity: t.lines.filter((l) => l.materialId.equals(material._id) && (!q.lotKey || l.lotKey === q.lotKey)).reduce((s, l) => s + (l.dispatchedQuantity ?? l.quantity), 0),
        actor: { id: h.actorId, name: h.actorName },
        note: h.comment,
      })),
  );
  return {
    material: { id: material._id.toString(), sku: material.sku, name: material.name, uom: material.uom, scale: material.scale, category: material.category, trackingMode: material.trackingMode },
    lots: lots.map((l) => ({ lotNumber: l.lotNumber, firstSeenWarehouse: warehouseRef(ws.get(l.firstSeenWarehouseId.toString()), l.firstSeenWarehouseId.toString()), createdAt: l.createdAt.toISOString() })),
    origin: firstMovement ? (await toMovementDtos(ctx.actor.orgId, [firstMovement]))[0] : null,
    balances: await toInventoryRows(ctx.actor.orgId, balances),
    movements: await toMovementDtos(ctx.actor.orgId, page),
    nextCursor: hasMore ? cursorFrom(page[page.length - 1]! as unknown as Record<string, unknown> & { _id: Types.ObjectId }, 'createdAt') : null,
    physicalEvents: physical.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200),
    reservations: reservations.map((r) => ({
      id: r._id.toString(),
      transferId: r.transferId.toString(),
      transferNumber: relevantTransfers.find((t) => t._id.equals(r.transferId))?.number,
      warehouseId: r.warehouseId.toString(),
      lotKey: r.lotKey,
      quantity: r.quantity,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      closedAt: r.closedAt?.toISOString(),
    })),
    exceptions: relevantTransfers
      .filter((t) => t.discrepancy)
      .map((t) => ({
        transferId: t._id.toString(),
        transferNumber: t.number,
        status: t.status,
        openedAt: new Date(t.discrepancy!.openedAt).toISOString(),
        resolvedAt: t.discrepancy!.resolvedAt ? new Date(t.discrepancy!.resolvedAt).toISOString() : null,
        resolution: t.discrepancy!.resolution ?? null,
        lines: t.discrepancy!.lines,
      })),
  };
}

export function analyticsRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/dashboard',
    summary: 'Operations control tower KPIs',
    tags: ['Analytics'],
    query: analyticsQuerySchema,
    handler: async ({ ctx, query }) => dashboard(ctx, query.days),
  });
  api.route({
    method: 'get',
    path: '/analytics',
    summary: 'Operational reports: movement trends, lanes, warehouse activity, recommendation and AI performance',
    tags: ['Analytics'],
    query: analyticsQuerySchema,
    handler: async ({ ctx, query }) => analytics(ctx, query.days),
  });
  api.route({
    method: 'get',
    path: '/discrepancies',
    summary: 'Receipt discrepancy inbox (open and recently resolved)',
    tags: ['Transfers'],
    query: z.object({ state: z.enum(['OPEN', 'RESOLVED', 'ALL']).default('OPEN') }),
    handler: async ({ ctx, query }) => {
      const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId), discrepancy: { $exists: true }, ...transferScope(ctx) };
      if (query.state === 'OPEN') filter.status = 'DISCREPANCY';
      if (query.state === 'RESOLVED') filter['discrepancy.resolvedAt'] = { $exists: true };
      const docs = await Transfer.find(filter).sort({ 'discrepancy.openedAt': -1 }).limit(200).lean<TransferDoc[]>();
      const summaries = await toTransferSummaries(ctx, docs);
      return {
        items: docs.map((t, i) => ({
          transfer: summaries[i]!,
          discrepancy: {
            openedAt: new Date(t.discrepancy!.openedAt).toISOString(),
            openedBy: t.discrepancy!.openedBy,
            ageHours: Math.floor((Date.now() - new Date(t.discrepancy!.openedAt).getTime()) / H),
            lines: t.discrepancy!.lines,
            resolvedAt: t.discrepancy!.resolvedAt ? new Date(t.discrepancy!.resolvedAt).toISOString() : undefined,
            resolution: t.discrepancy!.resolution,
            resolutionReason: t.discrepancy!.resolutionReason,
          },
        })),
      };
    },
  });
  api.route({
    method: 'get',
    path: '/traceability',
    summary: 'Material journey: origin, lots, balances, ledger, physical events, reservations and quality exceptions',
    tags: ['Traceability'],
    query: traceQuery,
    handler: async ({ ctx, query }) => traceability(ctx, query),
  });
}

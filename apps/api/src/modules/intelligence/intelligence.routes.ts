import { z } from 'zod';
import {
  ALERT_SEVERITIES,
  alertListQuerySchema,
  confirmProposalInputSchema,
  createProposalInputSchema,
  objectIdSchema,
  positiveQuantitySchema,
  proposalListQuerySchema,
  rebalanceRequestSchema,
  rejectProposalInputSchema,
  simulationRequestSchema,
  type NetworkGraphDto,
} from '@veyra/contracts';
import { classifyHealth, permissions } from '@veyra/domain';
import { planNetwork } from '@veyra/optimization';
import { type ApiRouter, idParams, markReplay } from '../../platform/http/router.js';
import { forbidden, notFound } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { oid } from '../../platform/pagination.js';
import { Transfer, type TransferDoc } from '../transfer/transfer.models.js';
import { RouteLane, Warehouse, type RouteDoc, type WarehouseDoc } from '../warehouse/warehouse.models.js';
import { Alert, type AlertDoc } from './intelligence.models.js';
import { SEVERITY_ORDER, runRadarScan, toAlertDtos } from './radar.js';
import { buildMaterialSnapshot, comparePlans, createRebalancePlan, getPlan, planToDto, runSimulation } from './planning.js';
import { confirmProposal, createProposal, getProposal, listProposals, rejectProposal } from './proposals.js';

const compareSchema = z.object({
  materialId: objectIdSchema,
  destinationWarehouseId: objectIdSchema,
  quantity: positiveQuantitySchema.optional(),
  deadlineHours: z.number().int().min(1).max(1440).optional(),
});

export function intelligenceRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/alerts',
    summary: 'Shortage radar and exception alerts',
    tags: ['Intelligence'],
    query: alertListQuerySchema,
    handler: async ({ ctx, query }) => {
      const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
      if (query.state === 'ACTIVE') filter.active = true;
      else filter.state = query.state;
      if (query.severity) filter.severity = query.severity;
      if (query.type) filter.type = query.type;
      if (query.warehouseId) filter.warehouseId = oid(query.warehouseId);
      if (query.materialId) filter.materialId = oid(query.materialId);
      const rows = await Alert.find(filter).sort({ lastDetectedAt: -1 }).limit(500).lean<AlertDoc[]>();
      rows.sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity] || b.lastDetectedAt.getTime() - a.lastDetectedAt.getTime());
      const items = await toAlertDtos(ctx.actor.orgId, rows.slice(0, query.limit));
      const counts = Object.fromEntries(ALERT_SEVERITIES.map((s) => [s, rows.filter((r) => r.severity === s).length]));
      return { items, counts, total: rows.length };
    },
  });
  api.route({
    method: 'post',
    path: '/alerts/:id/acknowledge',
    summary: 'Acknowledge an alert (it stays active until the condition clears)',
    tags: ['Intelligence'],
    params: idParams,
    handler: async ({ ctx, params }) => {
      const a = await Alert.findOne({ _id: oid(params.id), orgId: oid(ctx.actor.orgId), active: true }).lean<AlertDoc>();
      if (!a) throw notFound('Active alert');
      if (!permissions.acknowledgeAlert(ctx.actor, a.warehouseId?.toString())) throw forbidden();
      await Alert.updateOne({ _id: a._id }, { $set: { state: 'ACKNOWLEDGED', acknowledgedAt: new Date(), acknowledgedBy: { id: ctx.actor.userId, name: ctx.actor.name } } });
      await recordAudit(ctx, null, [{ entityType: 'Alert', entityId: a._id, entityLabel: a.title, action: 'alert.acknowledge', fromState: a.state, toState: 'ACKNOWLEDGED', warehouseIds: a.warehouseId ? [a.warehouseId.toString()] : [] }]);
      return (await toAlertDtos(ctx.actor.orgId, [{ ...a, state: 'ACKNOWLEDGED', acknowledgedAt: new Date() }]))[0];
    },
  });
  api.route({
    method: 'post',
    path: '/intelligence/scan',
    summary: 'Run the shortage radar now (normally run by the worker on events and on a schedule)',
    tags: ['Intelligence'],
    handler: async ({ ctx }) => {
      if (ctx.actor.role === 'AUDITOR' || ctx.actor.role === 'OPERATOR') throw forbidden();
      return runRadarScan(ctx.actor.orgId, ctx.requestId);
    },
  });
  api.route({
    method: 'post',
    path: '/intelligence/rebalance',
    summary: 'Compute a feasible rebalancing plan (single destination greedy, or network min-cost flow)',
    tags: ['Intelligence'],
    body: rebalanceRequestSchema,
    handler: async ({ ctx, body }) => createRebalancePlan(ctx, body),
  });
  api.route({
    method: 'post',
    path: '/intelligence/compare',
    summary: 'Compare cheapest, fastest and balanced replenishment options',
    tags: ['Intelligence'],
    body: compareSchema,
    handler: async ({ ctx, body }) => comparePlans(ctx, body),
  });
  api.route({
    method: 'post',
    path: '/intelligence/simulate',
    summary: 'Read-only what-if simulation of moves, delays and policy changes',
    tags: ['Intelligence'],
    body: simulationRequestSchema,
    handler: async ({ ctx, body }) => runSimulation(ctx, body),
  });
  api.route({
    method: 'get',
    path: '/intelligence/plans/:id',
    summary: 'A previously computed plan',
    tags: ['Intelligence'],
    params: idParams,
    handler: async ({ ctx, params }) => planToDto(await getPlan(ctx, params.id)),
  });
  api.route({
    method: 'get',
    path: '/intelligence/network',
    summary: 'Warehouse network graph with stock health, in-transit flows and recommended paths',
    tags: ['Intelligence'],
    query: z.object({ materialId: objectIdSchema.optional() }),
    handler: async ({ ctx, query }): Promise<NetworkGraphDto> => {
      const orgId = oid(ctx.actor.orgId);
      const [warehouses, routes, inTransit, alerts] = await Promise.all([
        Warehouse.find({ orgId }).lean<WarehouseDoc[]>(),
        RouteLane.find({ orgId, active: true }).lean<RouteDoc[]>(),
        Transfer.find({ orgId, status: { $in: ['DISPATCHED', 'APPROVED'] }, ...(query.materialId ? { materialIds: oid(query.materialId) } : {}) })
          .select({ sourceWarehouseId: 1, destinationWarehouseId: 1, lines: 1, number: 1, status: 1 })
          .lean<TransferDoc[]>(),
        Alert.aggregate<{ _id: unknown; n: number }>([{ $match: { orgId, active: true, warehouseId: { $exists: true } } }, { $group: { _id: '$warehouseId', n: { $sum: 1 } } }]),
      ]);
      const alertCount = new Map(alerts.map((a) => [String(a._id), a.n]));
      const snap = query.materialId ? await buildMaterialSnapshot(ctx.actor.orgId, query.materialId) : null;
      const nodes: NetworkGraphDto['nodes'] = warehouses.map((w) => {
        const n = snap?.nodes.find((x) => x.ref.id === w._id.toString());
        const available = n ? n.onHand - n.reserved : 0;
        return {
          id: w._id.toString(),
          code: w.code,
          name: w.name,
          city: w.address.city,
          type: w.type,
          geo: w.geo?.lat !== undefined ? { lat: w.geo.lat, lng: w.geo.lng } : undefined,
          status: w.status,
          stock:
            n && (n.onHand > 0 || n.reserved > 0 || n.safetyStock > 0 || n.targetStock > 0 || n.inbound.length > 0)
            ? { onHand: n.onHand, available, safetyStock: n.safetyStock, targetStock: n.targetStock, health: classifyHealth(available, n, snap!.policy.excessMultiplierBp) }
            : undefined,
          openAlerts: alertCount.get(w._id.toString()) ?? 0,
        };
      });
      const edges: NetworkGraphDto['edges'] = routes.map((r) => ({
        id: `route:${r._id.toString()}`,
        source: r.sourceWarehouseId.toString(),
        target: r.destinationWarehouseId.toString(),
        kind: 'ROUTE',
        costPerUnitPaise: r.costPerUnitPaise,
        leadTimeHours: r.leadTimeHours,
      }));
      const flows = new Map<string, { q: number; ids: string[] }>();
      for (const t of inTransit) {
        const key = `${t.sourceWarehouseId.toString()}>${t.destinationWarehouseId.toString()}`;
        const f = flows.get(key) ?? { q: 0, ids: [] };
        f.q += t.lines.filter((l) => !query.materialId || l.materialId.toString() === query.materialId).reduce((s, l) => s + l.quantity, 0);
        f.ids.push(t._id.toString());
        flows.set(key, f);
      }
      for (const [key, f] of flows) {
        const [source, target] = key.split('>') as [string, string];
        edges.push({ id: `flow:${key}`, source, target, kind: 'IN_TRANSIT', quantity: query.materialId ? f.q : undefined, label: `${f.ids.length} transfer${f.ids.length === 1 ? '' : 's'}`, transferIds: f.ids });
      }
      if (snap) {
        const plan = planNetwork(snap.nodes, snap.lanes, snap.spec, snap.planning, { objective: 'COST' });
        for (const l of plan.legs) {
          edges.push({ id: `rec:${l.sourceId}>${l.destinationId}`, source: l.sourceId, target: l.destinationId, kind: 'RECOMMENDED', quantity: l.quantity, leadTimeHours: l.leadTimeHours, label: 'Recommended' });
        }
      }
      return { material: snap ? { id: snap.materialRef.id, sku: snap.materialRef.sku, name: snap.materialRef.name, uom: snap.materialRef.uom, scale: snap.materialRef.scale } : undefined, nodes, edges };
    },
  });

  api.route({
    method: 'get',
    path: '/proposals',
    summary: 'List transfer proposals',
    tags: ['Proposals'],
    query: proposalListQuerySchema,
    handler: async ({ ctx, query }) => ({ items: await listProposals(ctx, query.state, query.limit) }),
  });
  api.route({
    method: 'post',
    path: '/proposals',
    summary: 'Create a proposal from selected legs of a stored plan',
    tags: ['Proposals'],
    body: createProposalInputSchema,
    successStatus: 201,
    handler: async ({ ctx, body }) => createProposal(ctx, body),
  });
  api.route({
    method: 'get',
    path: '/proposals/:id',
    summary: 'Proposal details',
    tags: ['Proposals'],
    params: idParams,
    handler: async ({ ctx, params }) => getProposal(ctx, params.id),
  });
  api.route({
    method: 'post',
    path: '/proposals/:id/confirm',
    summary: 'Confirm a proposal: revalidates and creates REQUESTED transfers (approval still required)',
    tags: ['Proposals'],
    params: idParams,
    body: confirmProposalInputSchema,
    idempotency: 'required',
    handler: async ({ ctx, params, body, res }) => {
      const { result, replayed } = await confirmProposal(ctx, params.id, body.planHash);
      markReplay(res, replayed);
      return result;
    },
  });
  api.route({
    method: 'post',
    path: '/proposals/:id/reject',
    summary: 'Reject a proposal',
    tags: ['Proposals'],
    params: idParams,
    body: rejectProposalInputSchema,
    handler: async ({ ctx, params, body }) => rejectProposal(ctx, params.id, body.reason),
  });
}


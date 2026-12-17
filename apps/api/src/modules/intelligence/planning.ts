import { Types } from 'mongoose';
import {
  ACTIVE_TRANSFER_STATUSES,
  type MaterialRef,
  type OperationalPolicy,
  type PlanComparisonDto,
  type PlanDto,
  type RebalanceRequest,
  type SimulationRequest,
  type SimulationResultDto,
  type WarehouseRef,
} from '@veyra/contracts';
import { donorFloor } from '@veyra/domain';
import {
  planNetwork,
  planSingleDestination,
  projectedFor,
  simulate,
  type Lane,
  type MaterialSpec,
  type NodeStock,
  type PlanResult,
  type PlanningPolicy,
} from '@veyra/optimization';
import { AppError, notFound } from '../../platform/errors.js';
import { oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { Material, type MaterialDoc } from '../catalog/material.models.js';
import { Inventory, type InventoryDoc } from '../inventory/inventory.models.js';
import { RouteLane, Warehouse, type RouteDoc, type WarehouseDoc } from '../warehouse/warehouse.models.js';
import { Transfer, type TransferDoc } from '../transfer/transfer.models.js';
import { getPolicy } from '../policy/policy.module.js';
import { Plan, type PlanDoc, type PlanLegRecord } from './intelligence.models.js';

const DEFAULT_LEAD_TIME_HOURS = 48;

export interface MaterialSnapshot {
  material: MaterialDoc;
  materialRef: MaterialRef;
  spec: MaterialSpec;
  nodes: NodeStock[];
  lanes: Lane[];
  policy: OperationalPolicy;
  policyVersion: number;
  planning: PlanningPolicy;
  inventoryVersions: { inventoryId: string; warehouseId: string; version: number }[];
  warehouses: Map<string, WarehouseDoc>;
  takenAt: Date;
}

export const toPlanningPolicy = (p: OperationalPolicy): PlanningPolicy => ({
  donorFloorOfTargetBp: p.donorFloorOfTargetBp,
  balancedLeadTimeWeightPaise: p.balancedLeadTimeWeightPaise,
  excessMultiplierBp: p.excessMultiplierBp,
  projectionHorizonHours: p.projectionHorizonHours,
});

export const toLane = (r: RouteDoc): Lane => ({
  sourceId: r.sourceWarehouseId.toString(),
  destinationId: r.destinationWarehouseId.toString(),
  costPerUnitPaise: r.costPerUnitPaise,
  leadTimeHours: r.leadTimeHours,
  capabilities: r.capabilities,
  maxUnitsPerTransfer: r.maxUnitsPerTransfer,
  active: r.active,
});

/** Hours until an active inbound transfer is expected to be physically available at its destination. */
export function etaHours(t: Pick<TransferDoc, 'status' | 'dispatch' | 'sourceWarehouseId' | 'destinationWarehouseId'>, lanes: Lane[], now = Date.now()): number {
  if (t.status === 'RECEIVED' || t.status === 'DISCREPANCY') return 0;
  const lead =
    lanes.find((l) => l.sourceId === t.sourceWarehouseId.toString() && l.destinationId === t.destinationWarehouseId.toString())?.leadTimeHours ??
    DEFAULT_LEAD_TIME_HOURS;
  if (t.status === 'DISPATCHED' && t.dispatch?.at) {
    return Math.max(0, Math.ceil((new Date(t.dispatch.at).getTime() + lead * 3_600_000 - now) / 3_600_000));
  }
  return lead;
}

/**
 * A consistent, read-only snapshot of one material across the warehouse network, used by the
 * rebalancer, the simulator, the alert scanner and the AI tools so every consumer applies the same
 * numbers and rules. Lot-tracked materials are aggregated per warehouse.
 */
export async function buildMaterialSnapshot(orgId: string, materialId: string): Promise<MaterialSnapshot> {
  const material = await Material.findOne({ _id: oid(materialId), orgId: oid(orgId) }).lean<MaterialDoc>();
  if (!material) throw notFound('Material');
  const [warehouses, positions, routes, transfers, { policy, version }] = await Promise.all([
    Warehouse.find({ orgId: oid(orgId) }).lean<WarehouseDoc[]>(),
    Inventory.find({ orgId: oid(orgId), materialId: material._id }).lean<InventoryDoc[]>(),
    RouteLane.find({ orgId: oid(orgId) }).lean<RouteDoc[]>(),
    Transfer.find({ orgId: oid(orgId), materialIds: material._id, status: { $in: ACTIVE_TRANSFER_STATUSES.filter((s) => s !== 'REQUESTED') } })
      .select({ status: 1, dispatch: 1, sourceWarehouseId: 1, destinationWarehouseId: 1, lines: 1 })
      .lean<TransferDoc[]>(),
    getPolicy(orgId),
  ]);
  const lanes = routes.map(toLane);
  const now = Date.now();
  const nodes: NodeStock[] = warehouses.map((w) => {
    const mine = positions.filter((p) => p.warehouseId.equals(w._id));
    const inbound = transfers
      .filter((t) => t.destinationWarehouseId.equals(w._id))
      .map((t) => ({
        transferId: t._id.toString(),
        quantity: t.lines
          .filter((l) => l.materialId.equals(material._id))
          .reduce((s, l) => s + (l.acceptedQuantity ?? l.dispatchedQuantity ?? l.quantity), 0),
        etaHours: etaHours(t, lanes, now),
      }));
    return {
      ref: { id: w._id.toString(), code: w.code, name: w.name },
      active: w.status === 'ACTIVE',
      capabilities: w.capabilities,
      onHand: mine.reduce((s, p) => s + p.onHand, 0),
      reserved: mine.reduce((s, p) => s + p.reserved, 0),
      safetyStock: mine.length ? Math.max(...mine.map((p) => p.safetyStock)) : 0,
      targetStock: mine.length ? Math.max(...mine.map((p) => p.targetStock)) : 0,
      inbound,
      inventoryVersion: mine.length === 1 ? mine[0]!.version : mine.reduce((s, p) => s + p.version, 0) || null,
    };
  });
  return {
    material,
    materialRef: { id: material._id.toString(), sku: material.sku, name: material.name, uom: material.uom, scale: material.scale },
    spec: { id: material._id.toString(), scale: material.scale, handlingRequirements: material.handlingRequirements, freightFactorBp: material.freightFactorBp },
    nodes,
    lanes,
    policy,
    policyVersion: version,
    planning: toPlanningPolicy(policy),
    inventoryVersions: positions.map((p) => ({ inventoryId: p._id.toString(), warehouseId: p.warehouseId.toString(), version: p.version })),
    warehouses: new Map(warehouses.map((w) => [w._id.toString(), w])),
    takenAt: new Date(now),
  };
}

function legRecords(result: PlanResult, snap: MaterialSnapshot): PlanLegRecord[] {
  const byId = new Map(snap.nodes.map((n) => [n.ref.id, n]));
  return result.legs.map((l, i) => {
    const src = byId.get(l.sourceId)!;
    const dst = byId.get(l.destinationId)!;
    return {
      legIndex: i,
      sourceId: l.sourceId,
      destinationId: l.destinationId,
      quantity: l.quantity,
      costPaise: l.costPaise,
      leadTimeHours: l.leadTimeHours,
      sourceAvailableBefore: src.onHand - src.reserved,
      sourceFloor: donorFloor(src, snap.planning.donorFloorOfTargetBp),
      destinationProjectedBefore: projectedFor(dst, snap.planning),
    };
  });
}

function planDtoFrom(doc: PlanDoc, snap: Pick<MaterialSnapshot, 'nodes' | 'materialRef'>, result: Omit<PlanResult, 'legs'>): Omit<PlanDto, 'id'> {
  const ref = (id: string): WarehouseRef => snap.nodes.find((n) => n.ref.id === id)?.ref ?? { id, code: '???', name: 'Unknown' };
  const fromSource = new Map<string, number>();
  const toDest = new Map<string, number>();
  for (const l of doc.legs) {
    fromSource.set(l.sourceId, (fromSource.get(l.sourceId) ?? 0) + l.quantity);
    toDest.set(l.destinationId, (toDest.get(l.destinationId) ?? 0) + l.quantity);
  }
  return {
    kind: doc.kind,
    material: snap.materialRef,
    objective: doc.objective,
    algorithm: doc.algorithm,
    optimality: doc.optimality,
    legs: doc.legs.map((l) => ({
      legIndex: l.legIndex,
      source: ref(l.sourceId),
      destination: ref(l.destinationId),
      quantity: l.quantity,
      costPaise: l.costPaise,
      leadTimeHours: l.leadTimeHours,
      estimatedArrival: new Date(doc.createdAt.getTime() + l.leadTimeHours * 3_600_000).toISOString(),
      sourceAvailableBefore: l.sourceAvailableBefore,
      sourceAvailableAfter: l.sourceAvailableBefore - (fromSource.get(l.sourceId) ?? 0),
      sourceFloor: l.sourceFloor,
      destinationProjectedBefore: l.destinationProjectedBefore,
      destinationProjectedAfter: l.destinationProjectedBefore + (toDest.get(l.destinationId) ?? 0),
    })),
    candidates: result.candidates.map((c) => ({
      warehouse: c.warehouse,
      available: c.available,
      floor: c.floor,
      surplus: c.surplus,
      eligible: c.eligible,
      rejectionReasons: c.rejectionReasons,
      costPerUnitPaise: c.lane?.costPerUnitPaise ?? null,
      leadTimeHours: c.lane?.leadTimeHours ?? null,
      allocated: c.allocated,
    })),
    destinations: result.destinations,
    totals: result.totals,
    constraints: result.constraints,
    assumptions: result.assumptions,
    feasible: doc.feasible,
    snapshot: { takenAt: doc.createdAt.toISOString(), policyVersion: doc.policyVersion, inventoryCount: doc.inventoryVersions.length },
    createdAt: doc.createdAt.toISOString(),
    expiresAt: doc.expiresAt.toISOString(),
  };
}

export function planToDto(doc: PlanDoc): PlanDto {
  return { id: doc._id.toString(), ...(doc.result as unknown as Omit<PlanDto, 'id'>) };
}

export async function createRebalancePlan(ctx: RequestContext, req: RebalanceRequest, opts: { agentRunId?: Types.ObjectId } = {}): Promise<PlanDto> {
  const snap = await buildMaterialSnapshot(ctx.actor.orgId, req.materialId);
  if (req.destinationWarehouseId && !snap.nodes.some((n) => n.ref.id === req.destinationWarehouseId)) throw notFound('Destination warehouse');
  const dest = req.destinationWarehouseId ? snap.nodes.find((n) => n.ref.id === req.destinationWarehouseId)! : null;
  const result = dest
    ? planSingleDestination(dest, snap.nodes, snap.lanes, snap.spec, snap.planning, {
        objective: req.objective,
        deadlineHours: req.deadlineHours,
        excludeWarehouseIds: req.excludeWarehouseIds,
        quantity: req.quantity,
      })
    : planNetwork(snap.nodes, snap.lanes, snap.spec, snap.planning, { objective: req.objective, deadlineHours: req.deadlineHours, excludeWarehouseIds: req.excludeWarehouseIds });
  return persistPlan(ctx, snap, 'REBALANCE', req, result, opts);
}

async function persistPlan(
  ctx: RequestContext,
  snap: MaterialSnapshot,
  kind: PlanDoc['kind'],
  request: unknown,
  result: PlanResult,
  opts: { agentRunId?: Types.ObjectId } = {},
  overrides: Partial<Pick<PlanDoc, 'algorithm' | 'optimality'>> = {},
): Promise<PlanDto> {
  const now = new Date();
  const doc: PlanDoc = {
    _id: new Types.ObjectId(),
    orgId: oid(ctx.actor.orgId),
    kind,
    materialId: snap.material._id,
    objective: result.objective,
    algorithm: overrides.algorithm ?? result.algorithm,
    optimality: overrides.optimality ?? result.optimality,
    request: JSON.parse(JSON.stringify(request)) as Record<string, unknown>,
    legs: legRecords(result, snap),
    result: {},
    feasible: result.legs.length > 0,
    policyVersion: snap.policyVersion,
    inventoryVersions: snap.inventoryVersions,
    createdBy: { id: ctx.actor.userId, name: ctx.actor.name, channel: ctx.actor.channel },
    ...(opts.agentRunId ? { agentRunId: opts.agentRunId } : {}),
    createdAt: now,
    expiresAt: new Date(now.getTime() + snap.policy.planTtlMinutes * 60_000),
  };
  doc.result = planDtoFrom(doc, snap, result) as unknown as Record<string, unknown>;
  await Plan.create(doc);
  return planToDto(doc);
}

export async function getPlan(ctx: RequestContext, id: string): Promise<PlanDoc> {
  const p = await Plan.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).lean<PlanDoc>();
  if (!p) throw notFound('Plan');
  return p;
}

export async function comparePlans(
  ctx: RequestContext,
  input: { materialId: string; destinationWarehouseId: string; quantity?: number | undefined; deadlineHours?: number | undefined },
  opts: { agentRunId?: Types.ObjectId } = {},
): Promise<PlanComparisonDto> {
  const options: PlanComparisonDto['options'] = [];
  let materialRef: MaterialRef | null = null;
  let destination: WarehouseRef | undefined;
  for (const objective of ['COST', 'SPEED', 'BALANCED'] as const) {
    const plan = await createRebalancePlan(
      ctx,
      { materialId: input.materialId, destinationWarehouseId: input.destinationWarehouseId, quantity: input.quantity, deadlineHours: input.deadlineHours, objective, excludeWarehouseIds: [] },
      opts,
    );
    materialRef = plan.material;
    destination = plan.destinations[0]?.warehouse;
    options.push({
      objective,
      planId: plan.id,
      totals: plan.totals,
      legs: plan.legs.map((l) => ({ source: l.source.code, quantity: l.quantity, costPaise: l.costPaise, leadTimeHours: l.leadTimeHours })),
    });
  }
  const cheapest = [...options].sort((a, b) => b.totals.allocated - a.totals.allocated || a.totals.costPaise - b.totals.costPaise)[0]!;
  const fastest = [...options].sort((a, b) => b.totals.allocated - a.totals.allocated || a.totals.maxLeadTimeHours - b.totals.maxLeadTimeHours)[0]!;
  const same = cheapest.totals.costPaise === fastest.totals.costPaise && cheapest.totals.maxLeadTimeHours === fastest.totals.maxLeadTimeHours;
  return {
    material: materialRef!,
    destination,
    options,
    recommendation: same
      ? { objective: 'COST', reason: 'The cheapest plan is also the fastest under the configured route assumptions.' }
      : {
          objective: 'BALANCED',
          reason: `Cheapest costs ${cheapest.totals.costPaise} paise with ${cheapest.totals.maxLeadTimeHours}h max lead time; fastest costs ${fastest.totals.costPaise} paise with ${fastest.totals.maxLeadTimeHours}h. Choose by urgency.`,
        },
  };
}

export async function runSimulation(ctx: RequestContext, req: SimulationRequest, opts: { agentRunId?: Types.ObjectId } = {}): Promise<SimulationResultDto> {
  const snap = await buildMaterialSnapshot(ctx.actor.orgId, req.materialId);
  for (const m of req.moves) {
    if (!snap.nodes.some((n) => n.ref.id === m.sourceWarehouseId) || !snap.nodes.some((n) => n.ref.id === m.destinationWarehouseId)) {
      throw notFound('Warehouse in simulated move');
    }
  }
  const out = simulate(snap.nodes, snap.lanes, snap.spec, { ...snap.planning, projectionHorizonHours: req.horizonHours }, {
    moves: req.moves,
    safetyStockMultiplierBp: req.safetyStockMultiplierBp,
    delayedTransfers: req.delayedTransfers,
    horizonHours: req.horizonHours,
  });
  let planId: string | undefined;
  if (req.saveAsPlan) {
    if (!out.feasible || req.moves.length === 0) {
      throw new AppError('VALIDATION_FAILED', 'Only feasible scenarios with at least one move can be saved as a plan');
    }
    const result: PlanResult = {
      algorithm: 'GREEDY_SINGLE_DESTINATION',
      optimality: 'HEURISTIC',
      objective: 'COST',
      legs: out.moves.map((m) => ({ sourceId: m.source.id, destinationId: m.destination.id, quantity: m.quantity, costPaise: m.costPaise ?? 0, leadTimeHours: m.leadTimeHours ?? 0 })),
      candidates: [],
      destinations: [],
      totals: {
        requested: out.moves.reduce((s, m) => s + m.quantity, 0),
        allocated: out.moves.reduce((s, m) => s + m.quantity, 0),
        unmet: 0,
        costPaise: out.totalCostPaise,
        maxLeadTimeHours: Math.max(0, ...out.moves.map((m) => m.leadTimeHours ?? 0)),
      },
      constraints: ['User-specified moves validated by the what-if simulator'],
      assumptions: ['Route costs and lead times are configured planning assumptions, not carrier quotations.'],
    };
    planId = (await persistPlan(ctx, snap, 'MANUAL_MOVE', req, result, opts, { algorithm: 'DIRECT', optimality: 'NOT_APPLICABLE' })).id;
  }
  return {
    material: snap.materialRef,
    horizonHours: req.horizonHours,
    safetyStockMultiplierBp: req.safetyStockMultiplierBp,
    rows: out.rows,
    moves: out.moves,
    violations: out.violations,
    networkOnHandBefore: out.networkOnHandBefore,
    networkOnHandAfter: out.networkOnHandAfter,
    shortagesBefore: out.shortagesBefore,
    shortagesAfter: out.shortagesAfter,
    totalCostPaise: out.totalCostPaise,
    feasible: out.feasible,
    planId,
    computedAt: snap.takenAt.toISOString(),
  };
}

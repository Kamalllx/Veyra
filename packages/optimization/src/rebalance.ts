import { formatQuantity, type Objective } from '@veyra/contracts';
import { deficitToTarget, donorFloor, donorSurplus, projectedStock } from '@veyra/domain';
import { legCostPaise } from './cost.js';
import { MinCostFlow } from './min-cost-flow.js';
import type {
  CandidateEvaluation,
  DestinationOutcome,
  Lane,
  MaterialSpec,
  NodeStock,
  PlanLeg,
  PlanResult,
  PlanningPolicy,
} from './types.js';

export interface PlanOptions {
  objective: Objective;
  deadlineHours?: number | undefined;
  excludeWarehouseIds?: readonly string[] | undefined;
}

const availableOf = (n: NodeStock) => n.onHand - n.reserved;

export function inboundWithin(n: NodeStock, horizonHours: number): number {
  return n.inbound.filter((i) => i.etaHours <= horizonHours).reduce((s, i) => s + i.quantity, 0);
}

export function projectedFor(n: NodeStock, policy: PlanningPolicy): number {
  return projectedStock(availableOf(n), inboundWithin(n, policy.projectionHorizonHours));
}

/**
 * Per-unit score used to rank lanes for an objective. Lower is better.
 * The material's freight factor is common to every lane of a plan, so raw unit cost ranks
 * lanes identically to effective cost.
 */
export function unitScore(lane: Lane, objective: Objective, policy: PlanningPolicy): number {
  switch (objective) {
    case 'COST':
      return lane.costPerUnitPaise;
    case 'SPEED':
      return lane.leadTimeHours;
    case 'BALANCED':
      return lane.costPerUnitPaise + policy.balancedLeadTimeWeightPaise * lane.leadTimeHours;
  }
}

function missing(required: readonly string[], offered: readonly string[]): string[] {
  return required.filter((r) => !offered.includes(r));
}

export function evaluateCandidates(
  destination: NodeStock,
  nodes: readonly NodeStock[],
  lanes: readonly Lane[],
  material: MaterialSpec,
  policy: PlanningPolicy,
  opts: PlanOptions,
  receiverIds: ReadonlySet<string> = new Set([destination.ref.id]),
): CandidateEvaluation[] {
  const fmt = (q: number) => formatQuantity(q, material.scale);
  const out: CandidateEvaluation[] = [];
  for (const node of nodes) {
    if (node.ref.id === destination.ref.id) continue;
    const reasons: string[] = [];
    const available = availableOf(node);
    const floor = donorFloor(node, policy.donorFloorOfTargetBp);
    const surplus = donorSurplus(available, floor);
    const lane =
      lanes.find((l) => l.sourceId === node.ref.id && l.destinationId === destination.ref.id) ?? null;
    if (!node.active) reasons.push('Warehouse is archived');
    if (opts.excludeWarehouseIds?.includes(node.ref.id)) reasons.push('Excluded by request');
    if (receiverIds.has(node.ref.id)) reasons.push('Also below target — cannot donate');
    const storageGap = missing(material.handlingRequirements, node.capabilities);
    if (storageGap.length) reasons.push(`Not rated for ${storageGap.join(', ')}`);
    if (!lane) reasons.push('No route configured to the destination');
    else {
      if (!lane.active) reasons.push('Route is inactive');
      const laneGap = missing(material.handlingRequirements, lane.capabilities);
      if (laneGap.length) reasons.push(`Route not rated for ${laneGap.join(', ')}`);
      if (opts.deadlineHours !== undefined && lane.leadTimeHours > opts.deadlineHours) {
        reasons.push(`Lead time ${lane.leadTimeHours}h exceeds the ${opts.deadlineHours}h deadline`);
      }
    }
    if (surplus <= 0) {
      reasons.push(`No surplus above donor floor (available ${fmt(available)}, floor ${fmt(floor)})`);
    }
    out.push({
      warehouse: node.ref,
      available,
      floor,
      surplus,
      eligible: reasons.length === 0,
      rejectionReasons: reasons,
      lane,
      allocated: 0,
    });
  }
  return out;
}

function destinationConstraints(dest: NodeStock, material: MaterialSpec): string[] {
  const problems: string[] = [];
  if (!dest.active) problems.push('Destination warehouse is archived');
  const gap = missing(material.handlingRequirements, dest.capabilities);
  if (gap.length) problems.push(`Destination is not rated for ${gap.join(', ')}`);
  return problems;
}

function baseAssumptions(policy: PlanningPolicy): string[] {
  return [
    'Route costs and lead times are configured planning assumptions, not carrier quotations.',
    `Projection horizon ${policy.projectionHorizonHours}h; only approved, dispatched or received inbound transfers count.`,
    'No consumption forecast is applied (demand within horizon = 0) — no historical demand model is claimed.',
    'Donors never lend against unreceived inbound stock; surplus is measured above max(safety stock, target floor).',
  ];
}

/**
 * Single-destination allocation. Donors are ranked by the objective's per-unit score and filled
 * greedily. For the COST objective with linear lane costs and independent donor capacities this
 * greedy fill is optimal (it is a single-sink transportation problem); SPEED and BALANCED rankings
 * are documented heuristics.
 */
export function planSingleDestination(
  destination: NodeStock,
  nodes: readonly NodeStock[],
  lanes: readonly Lane[],
  material: MaterialSpec,
  policy: PlanningPolicy,
  opts: PlanOptions & { quantity?: number | undefined },
): PlanResult {
  const projected = projectedFor(destination, policy);
  const requested = opts.quantity ?? deficitToTarget(projected, destination);
  const candidates = evaluateCandidates(destination, nodes, lanes, material, policy, opts);
  const destProblems = destinationConstraints(destination, material);
  const legs: PlanLeg[] = [];
  let remaining = destProblems.length ? 0 : requested;

  const ranked = candidates
    .filter((c) => c.eligible && c.lane)
    .sort((a, b) => {
      const sa = unitScore(a.lane!, opts.objective, policy);
      const sb = unitScore(b.lane!, opts.objective, policy);
      if (sa !== sb) return sa - sb;
      if (a.lane!.costPerUnitPaise !== b.lane!.costPerUnitPaise)
        return a.lane!.costPerUnitPaise - b.lane!.costPerUnitPaise;
      if (a.lane!.leadTimeHours !== b.lane!.leadTimeHours)
        return a.lane!.leadTimeHours - b.lane!.leadTimeHours;
      return a.warehouse.code.localeCompare(b.warehouse.code);
    });

  for (const c of ranked) {
    if (remaining <= 0) break;
    const cap = Math.min(remaining, c.surplus, c.lane!.maxUnitsPerTransfer ?? Number.MAX_SAFE_INTEGER);
    if (cap <= 0) continue;
    c.allocated = cap;
    remaining -= cap;
    legs.push({
      sourceId: c.warehouse.id,
      destinationId: destination.ref.id,
      quantity: cap,
      costPaise: legCostPaise(cap, c.lane!, material),
      leadTimeHours: c.lane!.leadTimeHours,
    });
  }

  const allocated = legs.reduce((s, l) => s + l.quantity, 0);
  const outcome: DestinationOutcome = {
    warehouse: destination.ref,
    projected,
    safetyStock: destination.safetyStock,
    targetStock: destination.targetStock,
    requested,
    allocated,
    unmet: requested - allocated,
  };
  const constraints = [
    ...destProblems,
    'Source ≠ destination; archived warehouses excluded',
    'Each donor keeps at least its donor floor',
    `Material handling requirements: ${material.handlingRequirements.length ? material.handlingRequirements.join(', ') : 'none'}`,
    ...(opts.deadlineHours ? [`Lead time ≤ ${opts.deadlineHours}h`] : []),
    ...(opts.excludeWarehouseIds?.length ? [`${opts.excludeWarehouseIds.length} warehouse(s) excluded by request`] : []),
  ];
  return {
    algorithm: 'GREEDY_SINGLE_DESTINATION',
    optimality: opts.objective === 'COST' ? 'OPTIMAL_FOR_COST_MODEL' : 'HEURISTIC',
    objective: opts.objective,
    legs,
    candidates: sortCandidates(candidates, opts.objective, policy),
    destinations: [outcome],
    totals: totalsOf(legs, requested),
    constraints,
    assumptions: baseAssumptions(policy),
  };
}

/**
 * Network-wide rebalancing for one material: every warehouse projected below target is a
 * receiver; every other warehouse with surplus above its floor is a donor. Solved as min-cost
 * max-flow. Deficits below safety stock are prioritised over deficits to target by a bonus arc
 * whose magnitude exceeds any lane score difference, so critical shortages are served first.
 */
export function planNetwork(
  nodes: readonly NodeStock[],
  lanes: readonly Lane[],
  material: MaterialSpec,
  policy: PlanningPolicy,
  opts: PlanOptions,
): PlanResult {
  const receivers = nodes
    .filter((n) => n.active && destinationConstraints(n, material).length === 0)
    .map((n) => ({ node: n, projected: projectedFor(n, policy) }))
    .filter((r) => r.projected < r.node.targetStock && !opts.excludeWarehouseIds?.includes(r.node.ref.id));
  const receiverIds = new Set(receivers.map((r) => r.node.ref.id));

  // Donor eligibility is evaluated per receiver lane; surplus is per donor.
  const donorMap = new Map<string, CandidateEvaluation>();
  const laneOptions: { donorId: string; receiverId: string; lane: Lane }[] = [];
  for (const r of receivers) {
    for (const c of evaluateCandidates(r.node, nodes, lanes, material, policy, opts, receiverIds)) {
      const existing = donorMap.get(c.warehouse.id);
      if (!existing) donorMap.set(c.warehouse.id, { ...c, rejectionReasons: c.eligible ? [] : c.rejectionReasons, eligible: c.eligible });
      else if (c.eligible) {
        existing.eligible = true;
        existing.rejectionReasons = [];
        existing.lane = existing.lane ?? c.lane;
      }
      if (c.eligible && c.lane) laneOptions.push({ donorId: c.warehouse.id, receiverId: r.node.ref.id, lane: c.lane });
    }
  }
  if (receivers.length === 0) {
    for (const n of nodes) {
      const available = availableOf(n);
      const floor = donorFloor(n, policy.donorFloorOfTargetBp);
      donorMap.set(n.ref.id, {
        warehouse: n.ref,
        available,
        floor,
        surplus: donorSurplus(available, floor),
        eligible: false,
        rejectionReasons: ['No warehouse is below target — nothing to rebalance'],
        lane: null,
        allocated: 0,
      });
    }
  }
  const donors = [...donorMap.values()].filter((d) => d.eligible);

  // Node indexing: 0 = source, 1 = sink, donors, receivers.
  const donorIndex = new Map(donors.map((d, i) => [d.warehouse.id, 2 + i]));
  const receiverIndex = new Map(receivers.map((r, i) => [r.node.ref.id, 2 + donors.length + i]));
  const mcf = new MinCostFlow(2 + donors.length + receivers.length);
  for (const d of donors) mcf.addEdge(0, donorIndex.get(d.warehouse.id)!, d.surplus, 0);

  const maxScore = Math.max(0, ...laneOptions.map((o) => unitScore(o.lane, opts.objective, policy)));
  const priorityBonus = maxScore + 1;
  for (const r of receivers) {
    const idx = receiverIndex.get(r.node.ref.id)!;
    const toSafety = Math.max(0, r.node.safetyStock - r.projected);
    const toTarget = Math.max(0, r.node.targetStock - r.projected) - toSafety;
    if (toSafety > 0) mcf.addEdge(idx, 1, toSafety, -priorityBonus);
    if (toTarget > 0) mcf.addEdge(idx, 1, toTarget, 0);
  }
  const arcHandles = laneOptions.map((o) => ({
    option: o,
    handle: mcf.addEdge(
      donorIndex.get(o.donorId)!,
      receiverIndex.get(o.receiverId)!,
      o.lane.maxUnitsPerTransfer ?? Number.MAX_SAFE_INTEGER,
      unitScore(o.lane, opts.objective, policy),
    ),
  }));
  mcf.solve(0, 1);

  const legs: PlanLeg[] = [];
  for (const { option, handle } of arcHandles) {
    const q = mcf.flowOn(handle);
    if (q <= 0) continue;
    legs.push({
      sourceId: option.donorId,
      destinationId: option.receiverId,
      quantity: q,
      costPaise: legCostPaise(q, option.lane, material),
      leadTimeHours: option.lane.leadTimeHours,
    });
    donorMap.get(option.donorId)!.allocated += q;
  }
  legs.sort((a, b) => b.quantity - a.quantity || a.sourceId.localeCompare(b.sourceId));

  const destinations: DestinationOutcome[] = receivers.map((r) => {
    const requested = Math.max(0, r.node.targetStock - r.projected);
    const allocated = legs.filter((l) => l.destinationId === r.node.ref.id).reduce((s, l) => s + l.quantity, 0);
    return {
      warehouse: r.node.ref,
      projected: r.projected,
      safetyStock: r.node.safetyStock,
      targetStock: r.node.targetStock,
      requested,
      allocated,
      unmet: requested - allocated,
    };
  });
  const requested = destinations.reduce((s, d) => s + d.requested, 0);
  return {
    algorithm: 'MIN_COST_FLOW',
    optimality: 'OPTIMAL_FOR_COST_MODEL',
    objective: opts.objective,
    legs,
    candidates: sortCandidates([...donorMap.values()], opts.objective, policy),
    destinations,
    totals: totalsOf(legs, requested),
    constraints: [
      'Maximise units delivered to warehouses below target, then minimise total objective score',
      'Shortfalls below safety stock are served before shortfalls to target',
      'Each donor keeps at least its donor floor; receivers never donate',
      `Material handling requirements: ${material.handlingRequirements.length ? material.handlingRequirements.join(', ') : 'none'}`,
      ...(opts.deadlineHours ? [`Lead time ≤ ${opts.deadlineHours}h`] : []),
    ],
    assumptions: [
      ...baseAssumptions(policy),
      'Single-commodity network flow: shared vehicle or warehouse capacity across materials is not modelled.',
    ],
  };
}

function sortCandidates(c: CandidateEvaluation[], objective: Objective, policy: PlanningPolicy): CandidateEvaluation[] {
  return [...c].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (a.allocated !== b.allocated) return b.allocated - a.allocated;
    const sa = a.lane ? unitScore(a.lane, objective, policy) : Number.MAX_SAFE_INTEGER;
    const sb = b.lane ? unitScore(b.lane, objective, policy) : Number.MAX_SAFE_INTEGER;
    return sa - sb || a.warehouse.code.localeCompare(b.warehouse.code);
  });
}

function totalsOf(legs: PlanLeg[], requested: number) {
  const allocated = legs.reduce((s, l) => s + l.quantity, 0);
  return {
    requested,
    allocated,
    unmet: Math.max(0, requested - allocated),
    costPaise: legs.reduce((s, l) => s + l.costPaise, 0),
    maxLeadTimeHours: legs.reduce((m, l) => Math.max(m, l.leadTimeHours), 0),
  };
}

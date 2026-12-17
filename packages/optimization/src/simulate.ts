import { formatQuantity, type StockHealth, type WarehouseRef } from '@veyra/contracts';
import { classifyHealth, donorFloor, scaleSafetyStock } from '@veyra/domain';
import { legCostPaise } from './cost.js';
import type { Lane, MaterialSpec, NodeStock, PlanningPolicy } from './types.js';

export interface SimulationMove {
  sourceWarehouseId: string;
  destinationWarehouseId: string;
  quantity: number;
}

export interface SimulationInput {
  moves: readonly SimulationMove[];
  safetyStockMultiplierBp: number;
  delayedTransfers: readonly { transferId: string; delayHours: number }[];
  horizonHours: number;
}

export interface SimState {
  onHand: number;
  reserved: number;
  available: number;
  inboundWithinHorizon: number;
  projected: number;
  health: StockHealth;
}

export interface SimRow {
  warehouse: WarehouseRef;
  safetyStock: number;
  targetStock: number;
  before: SimState;
  after: SimState;
}

export interface SimViolation {
  severity: 'ERROR' | 'WARNING' | 'INFO';
  code: string;
  message: string;
  warehouseId?: string | undefined;
  moveIndex?: number | undefined;
}

export interface SimulationOutput {
  rows: SimRow[];
  moves: {
    index: number;
    source: WarehouseRef;
    destination: WarehouseRef;
    quantity: number;
    costPaise: number | null;
    leadTimeHours: number | null;
    feasible: boolean;
  }[];
  violations: SimViolation[];
  networkOnHandBefore: number;
  networkOnHandAfter: number;
  shortagesBefore: number;
  shortagesAfter: number;
  totalCostPaise: number;
  feasible: boolean;
}

/**
 * Read-only what-if engine. "After" represents the state once every simulated move has been
 * approved and completed: the source's book stock falls by the moved quantity and the destination
 * receives it if the configured lead time lands inside the horizon. Nothing is persisted.
 * Uses the same stock classification, donor floor and reservation rules as live operations.
 */
export function simulate(
  nodes: readonly NodeStock[],
  lanes: readonly Lane[],
  material: MaterialSpec,
  policy: PlanningPolicy,
  input: SimulationInput,
): SimulationOutput {
  const fmt = (q: number) => formatQuantity(q, material.scale);
  const byId = new Map(nodes.map((n) => [n.ref.id, n]));
  const violations: SimViolation[] = [];
  const delays = new Map(input.delayedTransfers.map((d) => [d.transferId, d.delayHours]));
  const knownTransferIds = new Set(nodes.flatMap((n) => n.inbound.map((i) => i.transferId)));
  for (const d of input.delayedTransfers) {
    if (!knownTransferIds.has(d.transferId)) {
      violations.push({
        severity: 'WARNING',
        code: 'UNKNOWN_DELAYED_TRANSFER',
        message: 'A delayed transfer is not an active inbound transfer for this material and was ignored.',
      });
    }
  }

  const safetyOf = (n: NodeStock) => scaleSafetyStock(n.safetyStock, input.safetyStockMultiplierBp);
  const inboundBefore = (n: NodeStock) =>
    n.inbound.filter((i) => i.etaHours <= input.horizonHours).reduce((s, i) => s + i.quantity, 0);
  const inboundAfterDelays = (n: NodeStock) =>
    n.inbound
      .filter((i) => i.etaHours + (delays.get(i.transferId) ?? 0) <= input.horizonHours)
      .reduce((s, i) => s + i.quantity, 0);

  const state = (onHand: number, reserved: number, inbound: number, n: NodeStock): SimState => {
    const available = onHand - reserved;
    return {
      onHand,
      reserved,
      available,
      inboundWithinHorizon: inbound,
      projected: available + inbound,
      health: classifyHealth(
        available + inbound,
        { safetyStock: safetyOf(n), targetStock: n.targetStock },
        policy.excessMultiplierBp,
      ),
    };
  };

  // Working copies for "after".
  const after = new Map(
    nodes.map((n) => [n.ref.id, { onHand: n.onHand, reserved: n.reserved, inbound: inboundAfterDelays(n) }]),
  );

  const moveResults: SimulationOutput['moves'] = [];
  let totalCost = 0;
  input.moves.forEach((m, index) => {
    const src = byId.get(m.sourceWarehouseId);
    const dst = byId.get(m.destinationWarehouseId);
    if (!src || !dst) {
      violations.push({ severity: 'ERROR', code: 'UNKNOWN_WAREHOUSE', message: 'Move references an unknown warehouse.', moveIndex: index });
      return;
    }
    let feasible = true;
    const err = (code: string, message: string, warehouseId?: string) => {
      feasible = false;
      violations.push({ severity: 'ERROR', code, message, warehouseId, moveIndex: index });
    };
    if (src.ref.id === dst.ref.id) err('SAME_WAREHOUSE', 'Source and destination must differ.');
    if (!src.active) err('SOURCE_ARCHIVED', `${src.ref.code} is archived.`, src.ref.id);
    if (!dst.active) err('DESTINATION_ARCHIVED', `${dst.ref.code} is archived.`, dst.ref.id);
    const dstGap = material.handlingRequirements.filter((r) => !dst.capabilities.includes(r));
    if (dstGap.length) err('DESTINATION_CAPABILITY', `${dst.ref.code} is not rated for ${dstGap.join(', ')}.`, dst.ref.id);

    const s = after.get(src.ref.id)!;
    const availableNow = s.onHand - s.reserved;
    if (m.quantity > availableNow) {
      err(
        'INSUFFICIENT_AVAILABLE',
        `${src.ref.code} has ${fmt(availableNow)} available after earlier moves; ${fmt(m.quantity)} requested.`,
        src.ref.id,
      );
    }
    const lane = lanes.find((l) => l.sourceId === src.ref.id && l.destinationId === dst.ref.id && l.active);
    let costPaise: number | null = null;
    if (!lane) {
      violations.push({
        severity: 'WARNING',
        code: 'NO_ROUTE_ASSUMPTION',
        message: `No active route assumption ${src.ref.code} → ${dst.ref.code}; cost and lead time unknown, arrival assumed within horizon.`,
        moveIndex: index,
      });
    } else {
      const laneGap = material.handlingRequirements.filter((r) => !lane.capabilities.includes(r));
      if (laneGap.length) err('ROUTE_CAPABILITY', `Route ${src.ref.code} → ${dst.ref.code} is not rated for ${laneGap.join(', ')}.`);
      if (lane.maxUnitsPerTransfer && m.quantity > lane.maxUnitsPerTransfer) {
        err('ROUTE_CAPACITY', `Route capacity is ${fmt(lane.maxUnitsPerTransfer)} per transfer.`);
      }
      costPaise = legCostPaise(m.quantity, lane, material);
    }
    if (!feasible) {
      moveResults.push({ index, source: src.ref, destination: dst.ref, quantity: m.quantity, costPaise, leadTimeHours: lane?.leadTimeHours ?? null, feasible });
      return;
    }
    totalCost += costPaise ?? 0;
    s.onHand -= m.quantity;
    const d = after.get(dst.ref.id)!;
    const arrives = !lane || lane.leadTimeHours <= input.horizonHours;
    if (arrives) d.onHand += m.quantity;
    else {
      // In transit beyond the horizon: book stock moves at completion, so neither side sees it yet
      // within the horizon — the source has reserved it, the destination cannot count it.
      s.onHand += m.quantity;
      s.reserved += m.quantity;
      violations.push({
        severity: 'INFO',
        code: 'ARRIVES_AFTER_HORIZON',
        message: `${src.ref.code} → ${dst.ref.code} takes ${lane!.leadTimeHours}h, beyond the ${input.horizonHours}h horizon.`,
        moveIndex: index,
      });
    }
    moveResults.push({ index, source: src.ref, destination: dst.ref, quantity: m.quantity, costPaise, leadTimeHours: lane?.leadTimeHours ?? null, feasible });
  });

  const rows: SimRow[] = nodes.map((n) => {
    const a = after.get(n.ref.id)!;
    return {
      warehouse: n.ref,
      safetyStock: safetyOf(n),
      targetStock: n.targetStock,
      before: state(n.onHand, n.reserved, inboundBefore(n), n),
      after: state(a.onHand, a.reserved, a.inbound, n),
    };
  });

  for (const row of rows) {
    const n = byId.get(row.warehouse.id)!;
    const isSource = input.moves.some((m) => m.sourceWarehouseId === n.ref.id);
    const isDestination = input.moves.some((m) => m.destinationWarehouseId === n.ref.id);
    const floor = donorFloor({ safetyStock: row.safetyStock, targetStock: n.targetStock }, policy.donorFloorOfTargetBp);
    if (isSource && row.after.available < row.safetyStock && row.before.available >= row.safetyStock) {
      violations.push({
        severity: 'WARNING',
        code: 'SOURCE_BELOW_SAFETY',
        message: `${n.ref.code} would drop to ${fmt(row.after.available)} available, below its safety stock of ${fmt(row.safetyStock)}.`,
        warehouseId: n.ref.id,
      });
    } else if (isSource && row.after.available < floor) {
      violations.push({
        severity: 'WARNING',
        code: 'SOURCE_BELOW_DONOR_FLOOR',
        message: `${n.ref.code} would fall below its donor floor of ${fmt(floor)}.`,
        warehouseId: n.ref.id,
      });
    }
    if (isDestination && row.after.health === 'EXCESS' && row.before.health !== 'EXCESS') {
      violations.push({
        severity: 'WARNING',
        code: 'DESTINATION_EXCESS',
        message: `${n.ref.code} would hold excess stock (${fmt(row.after.projected)} projected vs target ${fmt(n.targetStock)}).`,
        warehouseId: n.ref.id,
      });
    }
    if (row.after.projected < row.safetyStock && row.before.projected >= row.safetyStock && !isSource) {
      violations.push({
        severity: 'WARNING',
        code: 'DELAY_CREATES_SHORTAGE',
        message: `${n.ref.code} would fall below safety stock within ${input.horizonHours}h (projected ${fmt(row.after.projected)}).`,
        warehouseId: n.ref.id,
      });
    }
    if (isDestination && row.after.projected < row.safetyStock) {
      violations.push({
        severity: 'INFO',
        code: 'REMAINING_SHORTFALL',
        message: `${n.ref.code} remains ${fmt(row.safetyStock - row.after.projected)} short of safety stock.`,
        warehouseId: n.ref.id,
      });
    }
  }

  const shortage = (s: SimState, safety: number) => s.projected < safety;
  return {
    rows,
    moves: moveResults,
    violations,
    networkOnHandBefore: rows.reduce((s, r) => s + r.before.onHand, 0),
    networkOnHandAfter: rows.reduce((s, r) => s + r.after.onHand, 0),
    shortagesBefore: rows.filter((r) => shortage(r.before, r.safetyStock)).length,
    shortagesAfter: rows.filter((r) => shortage(r.after, r.safetyStock)).length,
    totalCostPaise: totalCost,
    feasible: !violations.some((v) => v.severity === 'ERROR'),
  };
}

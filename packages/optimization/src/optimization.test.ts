import { describe, expect, it } from 'vitest';
import {
  MinCostFlow,
  legCostPaise,
  planNetwork,
  planSingleDestination,
  simulate,
  type Lane,
  type MaterialSpec,
  type NodeStock,
  type PlanningPolicy,
} from './index.js';

const policy: PlanningPolicy = {
  donorFloorOfTargetBp: 0,
  balancedLeadTimeWeightPaise: 10,
  excessMultiplierBp: 18_000,
  projectionHorizonHours: 72,
};
const bearing: MaterialSpec = { id: 'm1', scale: 0, handlingRequirements: [], freightFactorBp: 10_000 };

const node = (id: string, code: string, onHand: number, safety: number, target: number, extra: Partial<NodeStock> = {}): NodeStock => ({
  ref: { id, code, name: code },
  active: true,
  capabilities: [],
  onHand,
  reserved: 0,
  safetyStock: safety,
  targetStock: target,
  inbound: [],
  inventoryVersion: 1,
  ...extra,
});
const lane = (s: string, d: string, rupees: number, hours: number, extra: Partial<Lane> = {}): Lane => ({
  sourceId: s,
  destinationId: d,
  costPerUnitPaise: rupees * 100,
  leadTimeHours: hours,
  capabilities: ['HAZMAT'],
  active: true,
  ...extra,
});

// Spec §9.4 seeded scenario.
const pune = node('pune', 'PNQ-01', 80, 150, 300);
const blr = node('blr', 'BLR-01', 650, 350, 500);
const chennai = node('chn', 'MAA-01', 400, 300, 350);
const nodes = [pune, blr, chennai];
const lanes = [lane('blr', 'pune', 8, 48), lane('chn', 'pune', 12, 72), lane('blr', 'chn', 6, 24)];

describe('single-destination greedy rebalancer', () => {
  it('reproduces the seeded Pune scenario', () => {
    const plan = planSingleDestination(pune, nodes, lanes, bearing, policy, { objective: 'COST' });
    expect(plan.totals.requested).toBe(220);
    expect(plan.legs).toEqual([
      { sourceId: 'blr', destinationId: 'pune', quantity: 220, costPaise: 176_000, leadTimeHours: 48 },
    ]);
    expect(plan.totals.unmet).toBe(0);
    expect(plan.optimality).toBe('OPTIMAL_FOR_COST_MODEL');
    const chn = plan.candidates.find((c) => c.warehouse.id === 'chn')!;
    expect(chn.surplus).toBe(100);
    expect(chn.allocated).toBe(0);
  });

  it('splits across donors when the best donor is insufficient and reports unmet demand', () => {
    const plan = planSingleDestination(pune, nodes, lanes, bearing, policy, { objective: 'COST', quantity: 450 });
    expect(plan.legs.map((l) => [l.sourceId, l.quantity])).toEqual([
      ['blr', 300],
      ['chn', 100],
    ]);
    expect(plan.totals.unmet).toBe(50);
    expect(plan.totals.costPaise).toBe(300 * 800 + 100 * 1200);
  });

  it('applies deadlines and explains rejected candidates', () => {
    const plan = planSingleDestination(pune, nodes, lanes, bearing, policy, {
      objective: 'COST',
      quantity: 450,
      deadlineHours: 60,
    });
    const chn = plan.candidates.find((c) => c.warehouse.id === 'chn')!;
    expect(chn.eligible).toBe(false);
    expect(chn.rejectionReasons.join(' ')).toMatch(/exceeds the 60h deadline/);
    expect(plan.totals.unmet).toBe(150);
  });

  it('never allocates below a donor floor or from archived sites', () => {
    const plan = planSingleDestination(
      pune,
      [pune, { ...blr, active: false }, { ...chennai, reserved: 100 }],
      lanes,
      bearing,
      policy,
      { objective: 'COST' },
    );
    expect(plan.legs).toEqual([]);
    expect(plan.totals.unmet).toBe(220);
  });

  it('honours handling requirements on routes and destinations', () => {
    const hazmat: MaterialSpec = { ...bearing, handlingRequirements: ['HAZMAT'] };
    const plan = planSingleDestination(pune, nodes, lanes, hazmat, policy, { objective: 'COST' });
    expect(plan.legs).toEqual([]);
    expect(plan.constraints.join(' ')).toMatch(/Destination is not rated for HAZMAT/);
  });

  it('ranks by lead time for the SPEED objective', () => {
    const fastChennai = [lane('blr', 'pune', 8, 48), lane('chn', 'pune', 12, 12)];
    const plan = planSingleDestination(pune, nodes, fastChennai, bearing, policy, { objective: 'SPEED' });
    expect(plan.legs[0]!.sourceId).toBe('chn');
    expect(plan.optimality).toBe('HEURISTIC');
  });
});

describe('cost model', () => {
  it('computes exact integer paise with freight factors and decimal scales', () => {
    expect(legCostPaise(220, { costPerUnitPaise: 800 }, bearing)).toBe(176_000);
    // 12.5 kg (scale 3) at ₹4/kg with 1.5x freight factor = ₹75
    expect(legCostPaise(12_500, { costPerUnitPaise: 400 }, { ...bearing, scale: 3, freightFactorBp: 15_000 })).toBe(7_500);
  });
});

describe('min-cost flow solver', () => {
  it('solves a textbook instance', () => {
    const g = new MinCostFlow(4);
    g.addEdge(0, 1, 4, 1);
    g.addEdge(0, 2, 2, 5);
    g.addEdge(1, 2, 2, 1);
    g.addEdge(1, 3, 2, 6);
    g.addEdge(2, 3, 4, 1);
    const r = g.solve(0, 3);
    expect(r.flow).toBe(6);
    expect(r.cost).toBe(2 * 1 + 2 * 1 + 2 * 1 + 2 * 6 + 2 * 5 + 4 * 1); // 32
  });

  it('matches brute force on random small transportation problems', () => {
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let trial = 0; trial < 60; trial++) {
      const supply = [rand(5), rand(5)];
      const demand = [rand(5), rand(5)];
      const cost = [
        [1 + rand(9), 1 + rand(9)],
        [1 + rand(9), 1 + rand(9)],
      ];
      const g = new MinCostFlow(6);
      supply.forEach((s, i) => g.addEdge(0, 2 + i, s, 0));
      demand.forEach((d, j) => g.addEdge(4 + j, 1, d, 0));
      for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) g.addEdge(2 + i, 4 + j, 100, cost[i]![j]!);
      const r = g.solve(0, 1);

      let bestFlow = -1;
      let bestCost = Infinity;
      for (let a = 0; a <= 4; a++)
        for (let b = 0; b <= 4; b++)
          for (let c = 0; c <= 4; c++)
            for (let d = 0; d <= 4; d++) {
              if (a + b > supply[0]! || c + d > supply[1]!) continue;
              if (a + c > demand[0]! || b + d > demand[1]!) continue;
              const f = a + b + c + d;
              const k = a * cost[0]![0]! + b * cost[0]![1]! + c * cost[1]![0]! + d * cost[1]![1]!;
              if (f > bestFlow || (f === bestFlow && k < bestCost)) {
                bestFlow = f;
                bestCost = k;
              }
            }
      expect(r.flow).toBe(bestFlow);
      expect(r.cost).toBe(bestCost);
    }
  });
});

describe('network rebalancing (min-cost flow)', () => {
  it('agrees with the greedy plan for a single receiver under COST', () => {
    const net = planNetwork(nodes, lanes, bearing, policy, { objective: 'COST' });
    expect(net.legs).toEqual([{ sourceId: 'blr', destinationId: 'pune', quantity: 220, costPaise: 176_000, leadTimeHours: 48 }]);
    expect(net.optimality).toBe('OPTIMAL_FOR_COST_MODEL');
  });

  it('serves safety-stock shortfalls before target shortfalls when supply is scarce', () => {
    const a = node('a', 'AAA-01', 50, 100, 200); // 50 short of safety, 150 to target
    const b = node('b', 'BBB-01', 150, 100, 400); // at safety, 250 to target
    const donor = node('d', 'DDD-01', 260, 100, 100); // surplus 160
    const l = [lane('d', 'a', 9, 24), lane('d', 'b', 1, 24)];
    const plan = planNetwork([a, b, donor], l, bearing, policy, { objective: 'COST' });
    const toA = plan.legs.find((x) => x.destinationId === 'a')?.quantity ?? 0;
    expect(toA).toBeGreaterThanOrEqual(50);
    expect(plan.totals.allocated).toBe(160);
  });

  it('never lets a receiver donate and conserves supply', () => {
    const plan = planNetwork(nodes, lanes, bearing, policy, { objective: 'BALANCED' });
    for (const leg of plan.legs) expect(leg.sourceId).not.toBe('pune');
    const fromBlr = plan.legs.filter((x) => x.sourceId === 'blr').reduce((s, x) => s + x.quantity, 0);
    expect(fromBlr).toBeLessThanOrEqual(300);
  });
});

describe('what-if simulation', () => {
  it('projects before/after balances and conserves network stock', () => {
    const r = simulate(nodes, lanes, bearing, policy, {
      moves: [{ sourceWarehouseId: 'blr', destinationWarehouseId: 'pune', quantity: 200 }],
      safetyStockMultiplierBp: 10_000,
      delayedTransfers: [],
      horizonHours: 72,
    });
    const p = r.rows.find((x) => x.warehouse.id === 'pune')!;
    const b = r.rows.find((x) => x.warehouse.id === 'blr')!;
    expect(p.before.projected).toBe(80);
    expect(p.after.projected).toBe(280);
    expect(b.after.onHand).toBe(450);
    expect(r.networkOnHandAfter).toBe(r.networkOnHandBefore);
    expect(r.feasible).toBe(true);
    expect(r.shortagesBefore).toBe(1);
    expect(r.shortagesAfter).toBe(0);
    expect(r.totalCostPaise).toBe(160_000);
  });

  it('flags moves that would starve the source', () => {
    const r = simulate(nodes, lanes, bearing, policy, {
      moves: [{ sourceWarehouseId: 'blr', destinationWarehouseId: 'pune', quantity: 400 }],
      safetyStockMultiplierBp: 10_000,
      delayedTransfers: [],
      horizonHours: 72,
    });
    expect(r.violations.map((v) => v.code)).toContain('SOURCE_BELOW_SAFETY');
  });

  it('rejects moves exceeding cumulative availability', () => {
    const r = simulate(nodes, lanes, bearing, policy, {
      moves: [
        { sourceWarehouseId: 'chn', destinationWarehouseId: 'pune', quantity: 300 },
        { sourceWarehouseId: 'chn', destinationWarehouseId: 'pune', quantity: 200 },
      ],
      safetyStockMultiplierBp: 10_000,
      delayedTransfers: [],
      horizonHours: 72,
    });
    expect(r.feasible).toBe(false);
    expect(r.violations.find((v) => v.code === 'INSUFFICIENT_AVAILABLE')?.moveIndex).toBe(1);
  });

  it('models delayed inbound transfers and stricter safety policies', () => {
    const withInbound = node('pune', 'PNQ-01', 120, 150, 300, {
      inbound: [{ transferId: 't1', quantity: 100, etaHours: 24 }],
    });
    const r = simulate([withInbound, blr], lanes, bearing, policy, {
      moves: [],
      safetyStockMultiplierBp: 10_000,
      delayedTransfers: [{ transferId: 't1', delayHours: 96 }],
      horizonHours: 72,
    });
    const p = r.rows[0]!;
    expect(p.before.projected).toBe(220);
    expect(p.after.projected).toBe(120);
    expect(r.violations.map((v) => v.code)).toContain('DELAY_CREATES_SHORTAGE');

    const strict = simulate(nodes, lanes, bearing, policy, {
      moves: [],
      safetyStockMultiplierBp: 20_000,
      delayedTransfers: [],
      horizonHours: 72,
    });
    expect(strict.rows.find((x) => x.warehouse.id === 'blr')!.safetyStock).toBe(700);
    expect(strict.shortagesBefore).toBe(3);
  });
});

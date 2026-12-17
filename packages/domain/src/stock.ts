import type { StockHealth } from '@veyra/contracts';

export interface BalanceSnapshot {
  onHand: number;
  reserved: number;
}

export class InvariantViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvariantViolation';
  }
}

/** Core balance invariants: 0 ≤ reserved ≤ onHand, all safe integers. */
export function assertBalanceInvariants(b: BalanceSnapshot): void {
  if (!Number.isSafeInteger(b.onHand) || !Number.isSafeInteger(b.reserved)) {
    throw new InvariantViolation('Quantities must be safe integers');
  }
  if (b.onHand < 0) throw new InvariantViolation('On-hand stock cannot be negative');
  if (b.reserved < 0) throw new InvariantViolation('Reserved stock cannot be negative');
  if (b.reserved > b.onHand) throw new InvariantViolation('Reserved stock cannot exceed on-hand stock');
}

export const availableOf = (b: BalanceSnapshot): number => b.onHand - b.reserved;

export function canReserve(b: BalanceSnapshot, quantity: number): boolean {
  return quantity > 0 && availableOf(b) >= quantity;
}

/** Applying a signed delta to on-hand must not drop below what is already reserved. */
export function canApplyDelta(b: BalanceSnapshot, delta: number): boolean {
  const next = b.onHand + delta;
  return Number.isSafeInteger(next) && next >= 0 && next >= b.reserved;
}

export interface StockPolicyLevels {
  safetyStock: number;
  targetStock: number;
}

export function classifyHealth(
  available: number,
  levels: StockPolicyLevels,
  excessMultiplierBp: number,
): StockHealth {
  if (levels.safetyStock === 0 && levels.targetStock === 0) return 'UNPLANNED';
  if (available <= 0) return 'OUT';
  if (available * 2 < levels.safetyStock) return 'CRITICAL';
  if (available < levels.safetyStock) return 'LOW';
  if (levels.targetStock > 0 && available * 10_000 > levels.targetStock * excessMultiplierBp) {
    return 'EXCESS';
  }
  return 'HEALTHY';
}

/**
 * Minimum stock a warehouse must retain when acting as a donor in a rebalance.
 * floor = max(safetyStock, ceil(targetStock × floorOfTargetBp / 10000))
 */
export function donorFloor(levels: StockPolicyLevels, floorOfTargetBp: number): number {
  const ofTarget = Math.ceil((levels.targetStock * floorOfTargetBp) / 10_000);
  return Math.max(levels.safetyStock, ofTarget);
}

/** Never lend against unreceived inbound stock: surplus derives from available book stock only. */
export function donorSurplus(available: number, floor: number): number {
  return Math.max(0, available - floor);
}

/** Projected = available + confirmed inbound within horizon − known demand within horizon. */
export function projectedStock(available: number, inboundWithinHorizon: number, demandWithinHorizon = 0): number {
  return available + inboundWithinHorizon - demandWithinHorizon;
}

export function deficitToTarget(projected: number, levels: StockPolicyLevels): number {
  return Math.max(0, levels.targetStock - projected);
}

export function scaleSafetyStock(safetyStock: number, multiplierBp: number): number {
  return Math.ceil((safetyStock * multiplierBp) / 10_000);
}

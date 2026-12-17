import type { Lane, MaterialSpec } from './types.js';

/**
 * Estimated transport cost in integer paise for moving `quantity` base units on a lane.
 * cost = ceil(quantity / 10^scale × costPerUnitPaise × freightFactorBp / 10000)
 * Computed with BigInt so large gram/millilitre quantities never lose precision.
 */
export function legCostPaise(quantity: number, lane: Pick<Lane, 'costPerUnitPaise'>, material: MaterialSpec): number {
  const numerator = BigInt(quantity) * BigInt(lane.costPerUnitPaise) * BigInt(material.freightFactorBp);
  const denominator = 10n ** BigInt(material.scale) * 10_000n;
  const cost = (numerator + denominator - 1n) / denominator;
  if (cost > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Cost overflow');
  return Number(cost);
}

/** Helper for presenting quantities scale-independently in assumption text. */
export function perUnitDescription(lane: Lane, material: MaterialSpec): string {
  const factor = material.freightFactorBp / 10_000;
  return `₹${(lane.costPerUnitPaise / 100).toFixed(2)}/unit × freight factor ${factor.toFixed(2)}, ${lane.leadTimeHours}h lead time`;
}

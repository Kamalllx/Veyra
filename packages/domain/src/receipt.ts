export interface DispatchedLine {
  lineId: string;
  dispatchedQuantity: number;
}

export interface ReceiptCount {
  lineId: string;
  receivedQuantity: number;
  damagedQuantity: number;
}

export type DiscrepancyKind = 'SHORT' | 'OVER' | 'DAMAGED' | 'SHORT_AND_DAMAGED';

export interface LineDiscrepancy {
  lineId: string;
  expected: number;
  received: number;
  damaged: number;
  kind: DiscrepancyKind;
}

export type ReceiptEvaluation =
  | { valid: false; error: string }
  | { valid: true; matched: boolean; discrepancies: LineDiscrepancy[] };

/**
 * Compares a physical receipt with what was dispatched. Every line must be counted exactly once.
 * Any shortage, overage or damage produces a discrepancy — nothing is silently accepted.
 */
export function evaluateReceipt(dispatched: DispatchedLine[], counts: ReceiptCount[]): ReceiptEvaluation {
  const byId = new Map(counts.map((c) => [c.lineId, c]));
  if (byId.size !== counts.length) return { valid: false, error: 'Each line may be counted only once' };
  if (counts.length !== dispatched.length) {
    return { valid: false, error: 'A receipt count is required for every transfer line' };
  }
  const discrepancies: LineDiscrepancy[] = [];
  for (const line of dispatched) {
    const count = byId.get(line.lineId);
    if (!count) return { valid: false, error: `Missing receipt count for line ${line.lineId}` };
    if (count.damagedQuantity > count.receivedQuantity) {
      return { valid: false, error: 'Damaged quantity cannot exceed received quantity' };
    }
    const short = count.receivedQuantity < line.dispatchedQuantity;
    const over = count.receivedQuantity > line.dispatchedQuantity;
    const damaged = count.damagedQuantity > 0;
    if (!short && !over && !damaged) continue;
    const kind: DiscrepancyKind = over
      ? 'OVER'
      : short && damaged
        ? 'SHORT_AND_DAMAGED'
        : short
          ? 'SHORT'
          : 'DAMAGED';
    discrepancies.push({
      lineId: line.lineId,
      expected: line.dispatchedQuantity,
      received: count.receivedQuantity,
      damaged: count.damagedQuantity,
      kind,
    });
  }
  return { valid: true, matched: discrepancies.length === 0, discrepancies };
}

/**
 * Variance acceptance: the destination is credited with good (undamaged) units only; the
 * remainder is written off as transit loss at completion. Over-receipt can never be accepted
 * as a variance — it must be recounted or handled with a separate, audited adjustment.
 */
export function acceptedQuantities(
  dispatched: DispatchedLine[],
  counts: ReceiptCount[],
): { ok: true; lines: { lineId: string; accepted: number; variance: number }[] } | { ok: false; error: string } {
  const evaluation = evaluateReceipt(dispatched, counts);
  if (!evaluation.valid) return { ok: false, error: evaluation.error };
  const byId = new Map(counts.map((c) => [c.lineId, c]));
  const lines: { lineId: string; accepted: number; variance: number }[] = [];
  for (const line of dispatched) {
    const c = byId.get(line.lineId)!;
    if (c.receivedQuantity > line.dispatchedQuantity) {
      return { ok: false, error: 'Over-receipt cannot be accepted as a variance; recount the line' };
    }
    const accepted = c.receivedQuantity - c.damagedQuantity;
    lines.push({ lineId: line.lineId, accepted, variance: line.dispatchedQuantity - accepted });
  }
  return { ok: true, lines };
}

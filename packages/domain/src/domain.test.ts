import { describe, expect, it } from 'vitest';
import {
  acceptedQuantities,
  assertBalanceInvariants,
  authorizeTransition,
  canApplyDelta,
  canReserve,
  classifyHealth,
  describeAllowedActions,
  donorFloor,
  donorSurplus,
  evaluateReceipt,
  getTransferWorkflow,
  permissions,
  transferRelations,
  transferWorkflowV1,
  validateWorkflow,
  type Actor,
} from './index.js';

const W_SRC = 'a'.repeat(24);
const W_DST = 'b'.repeat(24);
const W_OTHER = 'c'.repeat(24);

const actor = (over: Partial<Actor>): Actor => ({
  userId: 'u1',
  orgId: 'o1',
  role: 'WAREHOUSE_MANAGER',
  name: 'Test',
  warehouseIds: [],
  channel: 'USER',
  ...over,
});
const parties = { sourceWarehouseId: W_SRC, destinationWarehouseId: W_DST, requestedById: 'requester' };

describe('transfer workflow definition', () => {
  it('is structurally valid', () => {
    expect(validateWorkflow(transferWorkflowV1)).toEqual([]);
  });
  it('has no transitions out of terminal states', () => {
    for (const s of transferWorkflowV1.terminal) {
      expect(transferWorkflowV1.transitions.filter((t) => t.from.includes(s))).toEqual([]);
    }
  });
  it('does not allow cancellation after dispatch', () => {
    for (const s of ['DISPATCHED', 'RECEIVED', 'DISCREPANCY'] as const) {
      const r = authorizeTransition(1, 'cancel', s, actor({ role: 'ADMIN' }), parties);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('INVALID_TRANSITION');
    }
  });
  it('rejects unknown workflow versions', () => {
    expect(() => getTransferWorkflow(99)).toThrow();
  });
  it('detects ambiguous and unreachable definitions', () => {
    const broken = {
      ...transferWorkflowV1,
      transitions: [...transferWorkflowV1.transitions, transferWorkflowV1.transitions[0]!],
    };
    expect(validateWorkflow(broken).some((p) => p.includes('ambiguous'))).toBe(true);
  });
});

describe('transfer authorization', () => {
  const sourceMgr = actor({ warehouseIds: [W_SRC] });
  const destMgr = actor({ warehouseIds: [W_DST] });
  const destOperator = actor({ role: 'OPERATOR', warehouseIds: [W_DST] });
  const outsider = actor({ warehouseIds: [W_OTHER] });

  it('lets only the source side approve, dispatch and reject', () => {
    expect(authorizeTransition(1, 'approve', 'REQUESTED', sourceMgr, parties).ok).toBe(true);
    expect(authorizeTransition(1, 'approve', 'REQUESTED', destMgr, parties).ok).toBe(false);
    expect(authorizeTransition(1, 'dispatch', 'APPROVED', sourceMgr, parties).ok).toBe(true);
    expect(authorizeTransition(1, 'dispatch', 'APPROVED', destMgr, parties).ok).toBe(false);
  });
  it('lets only the destination side receive and complete', () => {
    expect(authorizeTransition(1, 'receive', 'DISPATCHED', destOperator, parties).ok).toBe(true);
    expect(authorizeTransition(1, 'complete', 'RECEIVED', destOperator, parties).ok).toBe(false);
    expect(authorizeTransition(1, 'complete', 'RECEIVED', destMgr, parties).ok).toBe(true);
    expect(authorizeTransition(1, 'complete', 'RECEIVED', sourceMgr, parties).ok).toBe(false);
  });
  it('restricts variance acceptance to admins', () => {
    expect(authorizeTransition(1, 'resolve', 'DISCREPANCY', destMgr, parties, 'RECOUNT').ok).toBe(true);
    expect(authorizeTransition(1, 'resolve', 'DISCREPANCY', destMgr, parties, 'ACCEPT_VARIANCE').ok).toBe(false);
    expect(
      authorizeTransition(1, 'resolve', 'DISCREPANCY', actor({ role: 'ADMIN' }), parties, 'ACCEPT_VARIANCE').ok,
    ).toBe(true);
  });
  it('gives outsiders, auditors and AI agents no workflow authority', () => {
    expect(transferRelations(outsider, parties).size).toBe(0);
    expect(transferRelations(actor({ role: 'AUDITOR' }), parties).size).toBe(0);
    expect(transferRelations(actor({ role: 'ADMIN', channel: 'AGENT' }), parties).size).toBe(0);
    expect(describeAllowedActions(1, 'REQUESTED', actor({ role: 'ADMIN', channel: 'AGENT' }), parties)).toEqual([]);
  });
  it('lets the requester cancel only while REQUESTED', () => {
    const requester = actor({ role: 'OPERATOR', userId: 'requester', warehouseIds: [W_DST] });
    expect(authorizeTransition(1, 'cancel', 'REQUESTED', requester, parties).ok).toBe(true);
    expect(authorizeTransition(1, 'cancel', 'APPROVED', requester, parties).ok).toBe(false);
  });
  it('exposes allowed actions for the UI', () => {
    const actions = describeAllowedActions(1, 'REQUESTED', sourceMgr, parties).map((a) => a.action);
    expect(actions.sort()).toEqual(['approve', 'cancel', 'reject']);
  });
});

describe('non-workflow permissions', () => {
  it('scopes stock adjustments', () => {
    const mgr = actor({ warehouseIds: [W_SRC] });
    expect(permissions.adjustStock(mgr, W_SRC, 'GOODS_RECEIPT')).toBe(true);
    expect(permissions.adjustStock(mgr, W_DST, 'GOODS_RECEIPT')).toBe(false);
    expect(permissions.adjustStock(mgr, W_SRC, 'CORRECTION')).toBe(false);
    expect(permissions.adjustStock(actor({ role: 'OPERATOR', warehouseIds: [W_SRC] }), W_SRC, 'GOODS_RECEIPT')).toBe(false);
    expect(permissions.adjustStock(actor({ role: 'ADMIN', channel: 'AGENT' }), W_SRC, 'GOODS_RECEIPT')).toBe(false);
  });
  it('prevents auditors and agents from creating transfers', () => {
    expect(permissions.createTransfer(actor({ role: 'AUDITOR' }), W_SRC, W_DST)).toBe(false);
    expect(permissions.createTransfer(actor({ role: 'ADMIN', channel: 'AGENT' }), W_SRC, W_DST)).toBe(false);
    expect(permissions.createTransfer(actor({ role: 'OPERATOR', warehouseIds: [W_DST] }), W_SRC, W_DST)).toBe(true);
  });
});

describe('stock math', () => {
  it('enforces balance invariants', () => {
    expect(() => assertBalanceInvariants({ onHand: 10, reserved: 11 })).toThrow();
    expect(() => assertBalanceInvariants({ onHand: -1, reserved: 0 })).toThrow();
    expect(() => assertBalanceInvariants({ onHand: 10, reserved: 10 })).not.toThrow();
  });
  it('reserves only against available stock', () => {
    expect(canReserve({ onHand: 100, reserved: 80 }, 20)).toBe(true);
    expect(canReserve({ onHand: 100, reserved: 80 }, 21)).toBe(false);
    expect(canReserve({ onHand: 100, reserved: 0 }, 0)).toBe(false);
  });
  it('never lets adjustments breach reservations', () => {
    expect(canApplyDelta({ onHand: 100, reserved: 60 }, -40)).toBe(true);
    expect(canApplyDelta({ onHand: 100, reserved: 60 }, -41)).toBe(false);
  });
  it('classifies health', () => {
    const levels = { safetyStock: 150, targetStock: 300 };
    expect(classifyHealth(0, levels, 18_000)).toBe('OUT');
    expect(classifyHealth(70, levels, 18_000)).toBe('CRITICAL');
    expect(classifyHealth(80, levels, 18_000)).toBe('LOW');
    expect(classifyHealth(300, levels, 18_000)).toBe('HEALTHY');
    expect(classifyHealth(541, levels, 18_000)).toBe('EXCESS');
    expect(classifyHealth(10, { safetyStock: 0, targetStock: 0 }, 18_000)).toBe('UNPLANNED');
  });
  it('computes donor surplus against the floor (seeded Bengaluru example)', () => {
    const floor = donorFloor({ safetyStock: 350, targetStock: 500 }, 0);
    expect(floor).toBe(350);
    expect(donorSurplus(650, floor)).toBe(300);
    expect(donorFloor({ safetyStock: 100, targetStock: 500 }, 5_000)).toBe(250);
  });
});

describe('receipt evaluation', () => {
  const dispatched = [
    { lineId: 'L1', dispatchedQuantity: 100 },
    { lineId: 'L2', dispatchedQuantity: 50 },
  ];
  it('matches an exact receipt', () => {
    const r = evaluateReceipt(dispatched, [
      { lineId: 'L1', receivedQuantity: 100, damagedQuantity: 0 },
      { lineId: 'L2', receivedQuantity: 50, damagedQuantity: 0 },
    ]);
    expect(r).toEqual({ valid: true, matched: true, discrepancies: [] });
  });
  it('flags short, over and damaged lines', () => {
    const r = evaluateReceipt(dispatched, [
      { lineId: 'L1', receivedQuantity: 90, damagedQuantity: 5 },
      { lineId: 'L2', receivedQuantity: 51, damagedQuantity: 0 },
    ]);
    expect(r.valid && r.discrepancies.map((d) => d.kind)).toEqual(['SHORT_AND_DAMAGED', 'OVER']);
  });
  it('requires every line exactly once', () => {
    expect(evaluateReceipt(dispatched, [{ lineId: 'L1', receivedQuantity: 100, damagedQuantity: 0 }]).valid).toBe(false);
  });
  it('accepts variance only for short/damaged, never over-receipt', () => {
    const ok = acceptedQuantities(dispatched, [
      { lineId: 'L1', receivedQuantity: 90, damagedQuantity: 5 },
      { lineId: 'L2', receivedQuantity: 50, damagedQuantity: 0 },
    ]);
    expect(ok).toEqual({
      ok: true,
      lines: [
        { lineId: 'L1', accepted: 85, variance: 15 },
        { lineId: 'L2', accepted: 50, variance: 0 },
      ],
    });
    const over = acceptedQuantities(dispatched, [
      { lineId: 'L1', receivedQuantity: 101, damagedQuantity: 0 },
      { lineId: 'L2', receivedQuantity: 50, damagedQuantity: 0 },
    ]);
    expect(over.ok).toBe(false);
  });
});

import type { Types } from 'mongoose';
import {
  formatQuantity,
  type CreateTransferInput,
  type TransferAction,
  type TransferActionInput,
  type TransferDto,
  type TransferStatus,
} from '@veyra/contracts';
import {
  CURRENT_TRANSFER_WORKFLOW_VERSION,
  acceptedQuantities,
  authorizeTransition,
  canReadTransfer,
  evaluateReceipt,
  permissions,
  type TransferTransition,
} from '@veyra/domain';
import { AppError, conflict, forbidden, notFound, versionConflict } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { recordEvents, type DomainEventInput } from '../../platform/outbox.js';
import { executeIdempotent, type IdempotentResult } from '../../platform/idempotency.js';
import { oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import type { TxSession } from '../../platform/uow.js';
import { Counter, Transfer, type TransferDoc, type TransferHistoryEntry, type TransferLineDoc } from './transfer.models.js';
import { Inventory, Reservation, type InventoryDoc } from '../inventory/inventory.models.js';
import { appendMovements, applyStockChange, ensurePosition, type MovementInput } from '../inventory/ledger.js';
import { resolveLotKey } from '../inventory/inventory.module.js';
import { Material, type MaterialDoc } from '../catalog/material.models.js';
import { touchActiveWarehouse } from '../warehouse/warehouse.module.js';
import { toTransferDto } from './transfer.queries.js';

/**
 * Test seam for failure-injection tests (e.g. crash after the source debit). Never set in production.
 */
export const faultInjection: { afterSourceDebit?: (() => void) | undefined } = {};

const parties = (t: Pick<TransferDoc, 'sourceWarehouseId' | 'destinationWarehouseId' | 'requestedBy'>) => ({
  sourceWarehouseId: t.sourceWarehouseId.toString(),
  destinationWarehouseId: t.destinationWarehouseId.toString(),
  requestedById: t.requestedBy.id,
});

const warehouseIdsOf = (t: Pick<TransferDoc, 'sourceWarehouseId' | 'destinationWarehouseId'>) => [
  t.sourceWarehouseId.toString(),
  t.destinationWarehouseId.toString(),
];

/**
 * Transfer numbers come from a counter incremented outside the business transaction: allocating
 * inside would make every concurrent request conflict on one hot document. Numbers are unique but
 * may have gaps when a transaction aborts — an accepted, documented trade-off.
 */
async function nextTransferNumber(orgId: string): Promise<string> {
  const year = new Date().getUTCFullYear();
  const counter = await Counter.findOneAndUpdate(
    { _id: `transfer:${orgId}:${year}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  ).lean();
  return `TR-${year}-${String(counter!.seq).padStart(6, '0')}`;
}

function historyEntry(ctx: RequestContext, action: string, from: TransferStatus | null, to: TransferStatus, comment?: string, metadata?: Record<string, unknown>): TransferHistoryEntry {
  return {
    at: new Date(),
    action,
    fromStatus: from,
    toStatus: to,
    actorId: ctx.actor.userId,
    actorName: ctx.actor.name,
    actorRole: ctx.actor.role,
    ...(comment ? { comment } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

/**
 * Creates a REQUESTED transfer inside the caller's transaction. Shared by the HTTP command and by
 * AI proposal confirmation, so both paths enforce identical rules.
 */
export async function createTransferInTx(
  ctx: RequestContext,
  session: TxSession,
  input: CreateTransferInput,
  extra: { proposalId?: Types.ObjectId } = {},
): Promise<TransferDoc> {
  if (!permissions.createTransfer(ctx.actor, input.sourceWarehouseId, input.destinationWarehouseId)) {
    throw forbidden('You can only request transfers into or out of warehouses you are assigned to');
  }
  const source = await touchActiveWarehouse(ctx.actor.orgId, input.sourceWarehouseId, session, 'Source');
  const destination = await touchActiveWarehouse(ctx.actor.orgId, input.destinationWarehouseId, session, 'Destination');

  const materials = await Material.find({
    orgId: oid(ctx.actor.orgId),
    _id: { $in: input.lines.map((l) => oid(l.materialId)) },
  })
    .session(session)
    .lean<MaterialDoc[]>();
  const byId = new Map(materials.map((m) => [m._id.toString(), m]));

  const lines: TransferLineDoc[] = [];
  const shortages: { sku: string; requested: number; available: number }[] = [];
  for (const [i, l] of input.lines.entries()) {
    const m = byId.get(l.materialId);
    if (!m) throw notFound(`Material on line ${i + 1}`);
    if (!m.active) throw conflict(`${m.sku} is inactive and cannot be transferred`);
    const gap = m.handlingRequirements.filter((r) => !destination.capabilities.includes(r));
    if (gap.length) throw conflict(`${destination.code} is not rated for ${gap.join(', ')} required by ${m.sku}`);
    const lotKey = resolveLotKey(m, l.lotNumber);
    const pos = await Inventory.findOne({
      orgId: oid(ctx.actor.orgId),
      warehouseId: source._id,
      materialId: m._id,
      lotKey,
    })
      .session(session)
      .lean<InventoryDoc>();
    const available = pos ? pos.onHand - pos.reserved : 0;
    if (available < l.quantity) shortages.push({ sku: m.sku, requested: l.quantity, available });
    lines.push({
      lineId: `L${i + 1}`,
      materialId: m._id,
      sku: m.sku,
      lotKey,
      quantity: l.quantity,
      dispatchedQuantity: null,
      receivedQuantity: null,
      damagedQuantity: null,
      acceptedQuantity: null,
      varianceQuantity: null,
    });
  }
  if (shortages.length) {
    const s = shortages[0]!;
    const m = materials.find((x) => x.sku === s.sku)!;
    throw new AppError(
      'INSUFFICIENT_STOCK',
      `${source.code} has ${formatQuantity(s.available, m.scale)} ${s.sku} available; ${formatQuantity(s.requested, m.scale)} requested`,
      { shortages },
    );
  }

  const number = await nextTransferNumber(ctx.actor.orgId);
  const now = new Date();
  const [created] = await Transfer.create(
    [
      {
        orgId: oid(ctx.actor.orgId),
        number,
        status: 'REQUESTED',
        priority: input.priority,
        sourceWarehouseId: source._id,
        destinationWarehouseId: destination._id,
        sourceCode: source.code,
        destinationCode: destination.code,
        lines,
        materialIds: lines.map((l) => l.materialId),
        skus: lines.map((l) => l.sku),
        reason: input.reason,
        notes: input.notes,
        neededBy: input.neededBy ? new Date(input.neededBy) : undefined,
        workflowVersion: CURRENT_TRANSFER_WORKFLOW_VERSION,
        version: 0,
        requestedBy: { id: ctx.actor.userId, name: ctx.actor.name },
        history: [historyEntry(ctx, 'create', null, 'REQUESTED', input.reason, extra.proposalId ? { proposalId: extra.proposalId.toString() } : undefined)],
        milestones: { REQUESTED: now },
        proposalId: extra.proposalId,
      },
    ],
    { session },
  );
  const t = created!.toObject() as TransferDoc;
  await recordAudit(ctx, session, [
    {
      entityType: 'Transfer',
      entityId: t._id,
      entityLabel: t.number,
      action: 'transfer.create',
      toState: 'REQUESTED',
      warehouseIds: warehouseIdsOf(t),
      metadata: { lines: lines.map((l) => ({ sku: l.sku, lotKey: l.lotKey, quantity: l.quantity })), priority: input.priority, proposalId: extra.proposalId?.toString() },
    },
  ]);
  await recordEvents(ctx, session, [
    {
      type: 'TransferRequested',
      aggregateType: 'Transfer',
      aggregateId: t._id.toString(),
      aggregateVersion: 0,
      warehouseIds: warehouseIdsOf(t),
      payload: { number, sourceWarehouseId: source._id.toString(), destinationWarehouseId: destination._id.toString(), lineCount: lines.length, proposalId: extra.proposalId?.toString() },
    },
  ]);
  return t;
}

export async function createTransfer(ctx: RequestContext, input: CreateTransferInput): Promise<IdempotentResult<TransferDto>> {
  return executeIdempotent(ctx, 'transfer.create', input, async (session) => {
    const t = await createTransferInTx(ctx, session, input);
    return toTransferDto(ctx, t);
  });
}

// ------------------------------------------------------------------------------------ actions

interface ActionOutcome {
  to: TransferStatus;
  set: Record<string, unknown>;
  comment?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
  events: DomainEventInput[];
  auditMetadata?: Record<string, unknown> | undefined;
}

type Handler<A extends TransferAction> = (args: {
  ctx: RequestContext;
  session: TxSession;
  transfer: TransferDoc;
  transition: TransferTransition;
  input: TransferActionInput<A>;
}) => Promise<ActionOutcome>;

const event = (t: TransferDoc, type: DomainEventInput['type'], version: number, payload: Record<string, unknown> = {}): DomainEventInput => ({
  type,
  aggregateType: 'Transfer',
  aggregateId: t._id.toString(),
  aggregateVersion: version,
  warehouseIds: warehouseIdsOf(t),
  payload: { number: t.number, sourceWarehouseId: t.sourceWarehouseId.toString(), destinationWarehouseId: t.destinationWarehouseId.toString(), proposalId: t.proposalId?.toString(), ...payload },
});

/** Positions sorted deterministically so concurrent multi-line commands touch rows in the same order. */
const sortedLines = (lines: TransferLineDoc[]) =>
  [...lines].sort((a, b) => `${a.materialId.toString()}:${a.lotKey}`.localeCompare(`${b.materialId.toString()}:${b.lotKey}`));

const approve: Handler<'approve'> = async ({ ctx, session, transfer: t, input }) => {
  await touchActiveWarehouse(ctx.actor.orgId, t.sourceWarehouseId.toString(), session, 'Source');
  await touchActiveWarehouse(ctx.actor.orgId, t.destinationWarehouseId.toString(), session, 'Destination');
  const materials = await Material.find({ _id: { $in: t.materialIds } }).session(session).lean<MaterialDoc[]>();
  const matById = new Map(materials.map((m) => [m._id.toString(), m]));

  // Read all source positions first to report every shortage at once.
  const positions: { line: TransferLineDoc; pos: InventoryDoc | null }[] = [];
  for (const line of sortedLines(t.lines)) {
    const pos = await Inventory.findOne({ orgId: t.orgId, warehouseId: t.sourceWarehouseId, materialId: line.materialId, lotKey: line.lotKey })
      .session(session)
      .lean<InventoryDoc>();
    positions.push({ line, pos });
  }
  const shortages = positions
    .filter(({ line, pos }) => !pos || pos.onHand - pos.reserved < line.quantity)
    .map(({ line, pos }) => ({ lineId: line.lineId, sku: line.sku, requested: line.quantity, available: pos ? pos.onHand - pos.reserved : 0 }));
  if (shortages.length) {
    const s = shortages[0]!;
    const scale = matById.get(positions.find((p) => p.line.lineId === s.lineId)!.line.materialId.toString())?.scale ?? 0;
    throw new AppError(
      'INSUFFICIENT_STOCK',
      `Cannot reserve: ${s.sku} has ${formatQuantity(s.available, scale)} available at ${t.sourceCode}, ${formatQuantity(s.requested, scale)} requested. No line was reserved.`,
      { shortages },
    );
  }

  const movements: MovementInput[] = [];
  const reservations = [];
  for (const { line, pos } of positions) {
    // Conditional increment re-validates availability atomically; a concurrent approval that
    // consumed the same stock makes this return null (or triggers a write-conflict retry).
    const after = await applyStockChange(pos!._id, { onHand: 0, reserved: line.quantity }, session);
    if (!after) {
      throw new AppError('INSUFFICIENT_STOCK', `Stock for ${line.sku} was reserved by another transfer. No line was reserved.`);
    }
    reservations.push({
      orgId: t.orgId,
      transferId: t._id,
      lineId: line.lineId,
      inventoryId: after._id,
      warehouseId: t.sourceWarehouseId,
      materialId: line.materialId,
      lotKey: line.lotKey,
      quantity: line.quantity,
      status: 'ACTIVE' as const,
    });
    movements.push({
      movementKey: `RSV:${t._id.toString()}:${line.lineId}`,
      type: 'RESERVATION',
      position: after,
      delta: 0,
      reservedDelta: line.quantity,
      transferId: t._id,
      transferNumber: t.number,
      reason: `Reserved for ${t.number}`,
    });
    // Make the destination position visible (with zero stock) so incoming quantities show up.
    const m = matById.get(line.materialId.toString());
    await ensurePosition(
      { orgId: ctx.actor.orgId, warehouseId: t.destinationWarehouseId.toString(), materialId: line.materialId.toString(), lotKey: line.lotKey },
      { safetyStock: m?.defaultSafetyStock ?? 0, targetStock: m?.defaultTargetStock ?? 0 },
      session,
    );
  }
  await Reservation.insertMany(reservations, { session });
  await appendMovements(ctx, session, movements);
  return {
    to: 'APPROVED',
    set: {},
    comment: input.comment,
    events: [
      event(t, 'TransferApproved', t.version + 1),
      event(t, 'StockReserved', t.version + 1, { lines: t.lines.map((l) => ({ materialId: l.materialId.toString(), lotKey: l.lotKey, quantity: l.quantity })) }),
    ],
    auditMetadata: { reserved: t.lines.map((l) => ({ sku: l.sku, quantity: l.quantity })) },
  };
};

const reject: Handler<'reject'> = async ({ transfer: t, input }) => ({
  to: 'REJECTED',
  set: {},
  comment: input.reason,
  events: [event(t, 'TransferRejected', t.version + 1, { reason: input.reason })],
  auditMetadata: { reason: input.reason },
});

/** Releases every active reservation held by a transfer, with ledger entries. */
async function releaseReservations(ctx: RequestContext, session: TxSession, t: TransferDoc): Promise<number> {
  const active = await Reservation.find({ orgId: t.orgId, transferId: t._id, status: 'ACTIVE' }).session(session).lean();
  const movements: MovementInput[] = [];
  for (const r of active.sort((a, b) => a.inventoryId.toString().localeCompare(b.inventoryId.toString()))) {
    const after = await applyStockChange(r.inventoryId, { onHand: 0, reserved: -r.quantity }, session);
    if (!after) throw conflict(`Reservation for ${t.number} is inconsistent with stock; operation aborted`);
    movements.push({
      movementKey: `REL:${t._id.toString()}:${r.lineId}`,
      type: 'RESERVATION_RELEASE',
      position: after,
      delta: 0,
      reservedDelta: -r.quantity,
      transferId: t._id,
      transferNumber: t.number,
      reason: `Reservation released (${t.number} cancelled)`,
    });
  }
  await Reservation.updateMany({ orgId: t.orgId, transferId: t._id, status: 'ACTIVE' }, { $set: { status: 'RELEASED', closedAt: new Date() } }, { session });
  await appendMovements(ctx, session, movements);
  return active.length;
}

const cancel: Handler<'cancel'> = async ({ ctx, session, transfer: t, input }) => {
  const events = [event(t, 'TransferCancelled', t.version + 1, { reason: input.reason, fromStatus: t.status })];
  let released = 0;
  if (t.status === 'APPROVED') {
    released = await releaseReservations(ctx, session, t);
    events.push(event(t, 'ReservationReleased', t.version + 1, { lines: t.lines.map((l) => ({ materialId: l.materialId.toString(), lotKey: l.lotKey, quantity: l.quantity })) }));
  }
  return { to: 'CANCELLED', set: {}, comment: input.reason, events, auditMetadata: { reason: input.reason, reservationsReleased: released } };
};

const dispatch: Handler<'dispatch'> = async ({ ctx, session, transfer: t, input }) => {
  const reservations = await Reservation.find({ orgId: t.orgId, transferId: t._id, status: 'ACTIVE' }).session(session).lean();
  const covered = new Map(reservations.map((r) => [r.lineId, r.quantity]));
  for (const l of t.lines) {
    if (covered.get(l.lineId) !== l.quantity) throw conflict(`Line ${l.lineId} (${l.sku}) is not fully reserved; cannot dispatch`);
  }
  const lines = t.lines.map((l) => ({ ...l, dispatchedQuantity: l.quantity }));
  return {
    to: 'DISPATCHED',
    set: {
      lines,
      dispatch: {
        carrier: input.carrier,
        trackingReference: input.trackingReference,
        vehicleNumber: input.vehicleNumber,
        at: new Date(),
        by: { id: ctx.actor.userId, name: ctx.actor.name },
      },
    },
    comment: input.comment,
    events: [event(t, 'TransferDispatched', t.version + 1, { carrier: input.carrier, trackingReference: input.trackingReference })],
    auditMetadata: { carrier: input.carrier, trackingReference: input.trackingReference, vehicleNumber: input.vehicleNumber },
  };
};

const receive: Handler<'receive'> = async ({ ctx, transfer: t, transition, input }) => {
  const evaluation = evaluateReceipt(
    t.lines.map((l) => ({ lineId: l.lineId, dispatchedQuantity: l.dispatchedQuantity ?? l.quantity })),
    input.lines,
  );
  if (!evaluation.valid) throw new AppError('VALIDATION_FAILED', evaluation.error);
  const counts = new Map(input.lines.map((c) => [c.lineId, c]));
  const lines = t.lines.map((l) => {
    const c = counts.get(l.lineId)!;
    return {
      ...l,
      receivedQuantity: c.receivedQuantity,
      damagedQuantity: c.damagedQuantity,
      acceptedQuantity: evaluation.matched ? c.receivedQuantity : null,
      varianceQuantity: evaluation.matched ? 0 : null,
      ...(c.note ? { receiptNote: c.note } : {}),
    };
  });
  const to: TransferStatus = evaluation.matched ? 'RECEIVED' : 'DISCREPANCY';
  if (!transition.to.includes(to)) throw new AppError('INVALID_TRANSITION', 'Unexpected receipt outcome');
  const events = [event(t, 'TransferReceived', t.version + 1, { matched: evaluation.matched })];
  const set: Record<string, unknown> = { lines };
  if (!evaluation.matched) {
    set.discrepancy = {
      openedAt: new Date(),
      openedBy: { id: ctx.actor.userId, name: ctx.actor.name },
      lines: evaluation.discrepancies,
    };
    events.push(event(t, 'DiscrepancyDetected', t.version + 1, { discrepancies: evaluation.discrepancies }));
  }
  return { to, set, comment: input.comment, events, auditMetadata: { matched: evaluation.matched, discrepancies: evaluation.discrepancies } };
};

const resolve: Handler<'resolve'> = async ({ ctx, transfer: t, input }) => {
  const dispatched = t.lines.map((l) => ({ lineId: l.lineId, dispatchedQuantity: l.dispatchedQuantity ?? l.quantity }));
  const counts =
    input.lines && input.lines.length > 0
      ? input.lines.map((c) => ({ lineId: c.lineId, receivedQuantity: c.receivedQuantity, damagedQuantity: c.damagedQuantity }))
      : t.lines.map((l) => ({ lineId: l.lineId, receivedQuantity: l.receivedQuantity ?? 0, damagedQuantity: l.damagedQuantity ?? 0 }));
  let lines: TransferLineDoc[];
  if (input.resolution === 'RECOUNT') {
    if (!input.lines?.length) throw new AppError('VALIDATION_FAILED', 'A recount needs corrected counts for every line');
    const evaluation = evaluateReceipt(dispatched, counts);
    if (!evaluation.valid) throw new AppError('VALIDATION_FAILED', evaluation.error);
    if (!evaluation.matched) {
      throw conflict('The recount still differs from the dispatched quantities. Correct the count, or ask an admin to accept the variance.', {
        discrepancies: evaluation.discrepancies,
      });
    }
    lines = t.lines.map((l) => ({ ...l, receivedQuantity: l.dispatchedQuantity, damagedQuantity: 0, acceptedQuantity: l.dispatchedQuantity, varianceQuantity: 0 }));
  } else {
    const accepted = acceptedQuantities(dispatched, counts);
    if (!accepted.ok) throw conflict(accepted.error);
    const byLine = new Map(accepted.lines.map((a) => [a.lineId, a]));
    const countByLine = new Map(counts.map((c) => [c.lineId, c]));
    lines = t.lines.map((l) => ({
      ...l,
      receivedQuantity: countByLine.get(l.lineId)!.receivedQuantity,
      damagedQuantity: countByLine.get(l.lineId)!.damagedQuantity,
      acceptedQuantity: byLine.get(l.lineId)!.accepted,
      varianceQuantity: byLine.get(l.lineId)!.variance,
    }));
  }
  return {
    to: 'RECEIVED',
    set: {
      lines,
      'discrepancy.resolvedAt': new Date(),
      'discrepancy.resolvedBy': { id: ctx.actor.userId, name: ctx.actor.name },
      'discrepancy.resolution': input.resolution,
      'discrepancy.resolutionReason': input.reason,
    },
    comment: input.reason,
    events: [event(t, 'DiscrepancyResolved', t.version + 1, { resolution: input.resolution, variance: lines.map((l) => ({ lineId: l.lineId, variance: l.varianceQuantity })) })],
    auditMetadata: { resolution: input.resolution, reason: input.reason, variance: lines.map((l) => ({ sku: l.sku, variance: l.varianceQuantity })) },
  };
};

/**
 * Completion: the only point at which book stock moves between warehouses. In ONE transaction:
 * debit the source and release its reservation, credit the destination (creating the position if
 * needed), consume reservations, write balanced ledger entries, the status change, audit and the
 * outbox event. Any failure aborts everything.
 */
const complete: Handler<'complete'> = async ({ ctx, session, transfer: t, input }) => {
  const reservations = await Reservation.find({ orgId: t.orgId, transferId: t._id, status: 'ACTIVE' }).session(session).lean();
  const byLine = new Map(reservations.map((r) => [r.lineId, r]));
  const materials = await Material.find({ _id: { $in: t.materialIds } }).session(session).lean<MaterialDoc[]>();
  const matById = new Map(materials.map((m) => [m._id.toString(), m]));
  const movements: MovementInput[] = [];
  const summary: { lineId: string; sku: string; materialId: string; lotKey: string; dispatched: number; accepted: number; variance: number }[] = [];

  for (const line of sortedLines(t.lines)) {
    const dispatched = line.dispatchedQuantity ?? line.quantity;
    const accepted = line.acceptedQuantity ?? dispatched;
    const variance = dispatched - accepted;
    const reservation = byLine.get(line.lineId);
    if (!reservation || reservation.quantity !== dispatched) {
      throw conflict(`Reservation for line ${line.lineId} (${line.sku}) is missing or does not match the dispatched quantity`);
    }
    const sourceAfter = await applyStockChange(reservation.inventoryId, { onHand: -dispatched, reserved: -dispatched }, session);
    if (!sourceAfter) throw conflict(`Source stock for ${line.sku} is inconsistent with its reservation; completion aborted`);
    movements.push({
      movementKey: `OUT:${t._id.toString()}:${line.lineId}`,
      type: 'TRANSFER_OUT',
      position: sourceAfter,
      delta: -dispatched,
      reservedDelta: -dispatched,
      transferId: t._id,
      transferNumber: t.number,
      reason: variance > 0 ? `Transferred to ${t.destinationCode}; ${variance} base units written off as transit variance` : `Transferred to ${t.destinationCode}`,
      varianceQuantity: variance > 0 ? variance : undefined,
    });
    faultInjection.afterSourceDebit?.();

    const m = matById.get(line.materialId.toString());
    const destPos = await ensurePosition(
      { orgId: ctx.actor.orgId, warehouseId: t.destinationWarehouseId.toString(), materialId: line.materialId.toString(), lotKey: line.lotKey },
      { safetyStock: m?.defaultSafetyStock ?? 0, targetStock: m?.defaultTargetStock ?? 0 },
      session,
    );
    if (accepted > 0) {
      const destAfter = await applyStockChange(destPos._id, { onHand: accepted, reserved: 0 }, session);
      if (!destAfter) throw conflict(`Could not credit ${line.sku} at ${t.destinationCode}`);
      movements.push({
        movementKey: `IN:${t._id.toString()}:${line.lineId}`,
        type: 'TRANSFER_IN',
        position: destAfter,
        delta: accepted,
        reservedDelta: 0,
        transferId: t._id,
        transferNumber: t.number,
        reason: `Received from ${t.sourceCode}`,
      });
    }
    summary.push({ lineId: line.lineId, sku: line.sku, materialId: line.materialId.toString(), lotKey: line.lotKey, dispatched, accepted, variance });
  }
  await Reservation.updateMany({ orgId: t.orgId, transferId: t._id, status: 'ACTIVE' }, { $set: { status: 'CONSUMED', closedAt: new Date() } }, { session });
  await appendMovements(ctx, session, movements);
  return {
    to: 'COMPLETED',
    set: {},
    comment: input.comment,
    events: [event(t, 'TransferCompleted', t.version + 1, { lines: summary })],
    auditMetadata: { posted: summary },
  };
};

const handlers: { [A in TransferAction]: Handler<A> } = { approve, reject, cancel, dispatch, receive, resolve, complete };

/**
 * Executes an allowlisted workflow command: authorize against the versioned workflow, check the
 * caller's expected version, compare-and-set the status, apply stock effects, then audit + outbox —
 * all in one transaction, exactly once per idempotency key.
 */
export async function executeTransferAction<A extends TransferAction>(
  ctx: RequestContext,
  transferId: string,
  action: A,
  input: TransferActionInput<A>,
): Promise<IdempotentResult<TransferDto>> {
  return executeIdempotent(ctx, `transfer.${action}:${transferId}`, input, async (session) => {
    const t = await Transfer.findOne({ _id: oid(transferId), orgId: oid(ctx.actor.orgId) }).session(session).lean<TransferDoc>();
    if (!t || !canReadTransfer(ctx.actor, t.sourceWarehouseId.toString(), t.destinationWarehouseId.toString())) {
      throw notFound('Transfer');
    }
    const option = action === 'resolve' ? (input as TransferActionInput<'resolve'>).resolution : undefined;
    const check = authorizeTransition(t.workflowVersion, action, t.status, ctx.actor, parties(t), option);
    if (!check.ok) throw new AppError(check.reason === 'FORBIDDEN' ? 'FORBIDDEN' : 'INVALID_TRANSITION', check.message);
    if (t.version !== input.expectedVersion) throw versionConflict(`Transfer ${t.number}`);

    // Compare-and-set first: concurrent commands on the same transfer conflict here.
    const claimed = await Transfer.updateOne(
      { _id: t._id, status: t.status, version: t.version },
      { $inc: { version: 1 } },
      { session },
    );
    if (claimed.modifiedCount !== 1) throw versionConflict(`Transfer ${t.number}`);

    const handler = handlers[action] as Handler<A>;
    const outcome = await handler({ ctx, session, transfer: t, transition: check.transition, input });
    if (!check.transition.to.includes(outcome.to)) throw new AppError('INVALID_TRANSITION', 'Workflow produced an unexpected state');

    const updated = await Transfer.findOneAndUpdate(
      { _id: t._id, version: t.version + 1 },
      {
        $set: { ...outcome.set, status: outcome.to, [`milestones.${outcome.to}`]: new Date() },
        $push: { history: historyEntry(ctx, action, t.status, outcome.to, outcome.comment, outcome.metadata) },
      },
      { returnDocument: 'after', session },
    ).lean<TransferDoc>();
    if (!updated) throw versionConflict(`Transfer ${t.number}`);

    await recordAudit(ctx, session, [
      {
        entityType: 'Transfer',
        entityId: t._id,
        entityLabel: t.number,
        action: `transfer.${action}`,
        fromState: t.status,
        toState: outcome.to,
        warehouseIds: warehouseIdsOf(t),
        metadata: { ...outcome.auditMetadata, workflowVersion: t.workflowVersion, stockEffect: check.transition.stockEffect },
      },
    ]);
    await recordEvents(ctx, session, outcome.events);
    return toTransferDto(ctx, updated);
  });
}

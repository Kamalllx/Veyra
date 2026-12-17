import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  ADJUSTMENT_LABELS,
  UNTRACKED_LOT,
  formatQuantity,
  inventoryListQuerySchema,
  movementListQuerySchema,
  stockAdjustmentInputSchema,
  stockPolicyUpdateSchema,
  type InventoryRowDto,
  type MovementDto,
} from '@veyra/contracts';
import { canReadWarehouse, classifyHealth, permissions, warehouseScope } from '@veyra/domain';
import { type ApiRouter, idParams, markReplay } from '../../platform/http/router.js';
import { AppError, conflict, forbidden, notFound, versionConflict } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { recordEvents } from '../../platform/outbox.js';
import { executeIdempotent } from '../../platform/idempotency.js';
import { cursorFrom, decodeCursor, escapeRegex, keysetFilter, oid } from '../../platform/pagination.js';
import { runInTransaction } from '../../platform/uow.js';
import type { RequestContext } from '../../platform/request-context.js';
import type { Types } from 'mongoose';
import { Inventory, Movement, type InventoryDoc, type MovementDoc } from './inventory.models.js';
import { appendMovements, applyStockChange, ensurePosition, findPosition } from './ledger.js';
import { Lot, Material, type MaterialDoc } from '../catalog/material.models.js';
import { Transfer } from '../transfer/transfer.models.js';
import { touchActiveWarehouse } from '../warehouse/warehouse.module.js';
import { getPolicy } from '../policy/policy.module.js';
import { loadMaterials, loadWarehouses, materialRef, warehouseRef } from '../shared/refs.js';

export interface FlowTotals {
  incoming: number;
  outgoingInTransit: number;
  pendingReceipt: number;
}

export const flowKey = (warehouseId: string, materialId: string, lotKey: string) => `${warehouseId}:${materialId}:${lotKey}`;

/**
 * Derives in-flight quantities from active transfers (CQRS-lite read model computed on demand):
 * - incoming: destination quantities on APPROVED/DISPATCHED/RECEIVED/DISCREPANCY transfers
 * - outgoingInTransit: source quantities physically dispatched but not yet reconciled
 * - pendingReceipt: destination quantities physically received in good condition, awaiting completion
 */
export async function activeFlows(
  orgId: string,
  scope: { warehouseIds?: Types.ObjectId[]; materialIds?: Types.ObjectId[] } = {},
): Promise<Map<string, FlowTotals>> {
  const match: Record<string, unknown> = {
    orgId: oid(orgId),
    status: { $in: ['APPROVED', 'DISPATCHED', 'RECEIVED', 'DISCREPANCY'] },
  };
  if (scope.warehouseIds) {
    match.$or = [{ sourceWarehouseId: { $in: scope.warehouseIds } }, { destinationWarehouseId: { $in: scope.warehouseIds } }];
  }
  if (scope.materialIds) match.materialIds = { $in: scope.materialIds };
  const transfers = await Transfer.find(match)
    .select({ status: 1, sourceWarehouseId: 1, destinationWarehouseId: 1, lines: 1 })
    .lean();
  const flows = new Map<string, FlowTotals>();
  const bump = (key: string, field: keyof FlowTotals, qty: number) => {
    const f = flows.get(key) ?? { incoming: 0, outgoingInTransit: 0, pendingReceipt: 0 };
    f[field] += qty;
    flows.set(key, f);
  };
  for (const t of transfers) {
    const src = t.sourceWarehouseId.toString();
    const dst = t.destinationWarehouseId.toString();
    for (const l of t.lines) {
      const mat = l.materialId.toString();
      bump(flowKey(dst, mat, l.lotKey), 'incoming', l.acceptedQuantity ?? l.dispatchedQuantity ?? l.quantity);
      if (t.status !== 'APPROVED') bump(flowKey(src, mat, l.lotKey), 'outgoingInTransit', l.dispatchedQuantity ?? l.quantity);
      if (t.status === 'RECEIVED' || t.status === 'DISCREPANCY') {
        bump(flowKey(dst, mat, l.lotKey), 'pendingReceipt', (l.receivedQuantity ?? 0) - (l.damagedQuantity ?? 0));
      }
    }
  }
  return flows;
}

export async function toInventoryRows(orgId: string, docs: InventoryDoc[], flows?: Map<string, FlowTotals>): Promise<InventoryRowDto[]> {
  const [ws, ms, { policy }] = await Promise.all([
    loadWarehouses(orgId, docs.map((d) => d.warehouseId)),
    loadMaterials(orgId, docs.map((d) => d.materialId)),
    getPolicy(orgId),
  ]);
  const f =
    flows ??
    (await activeFlows(orgId, {
      warehouseIds: [...new Set(docs.map((d) => d.warehouseId.toString()))].map(oid),
      materialIds: [...new Set(docs.map((d) => d.materialId.toString()))].map(oid),
    }));
  return docs.map((d) => {
    const m = ms.get(d.materialId.toString());
    const flow = f.get(flowKey(d.warehouseId.toString(), d.materialId.toString(), d.lotKey)) ?? {
      incoming: 0,
      outgoingInTransit: 0,
      pendingReceipt: 0,
    };
    const available = d.onHand - d.reserved;
    return {
      id: d._id.toString(),
      warehouse: warehouseRef(ws.get(d.warehouseId.toString()), d.warehouseId.toString()),
      material: { ...materialRef(m, d.materialId.toString()), category: m?.category ?? '', trackingMode: m?.trackingMode ?? 'NONE' },
      lotKey: d.lotKey,
      onHand: d.onHand,
      reserved: d.reserved,
      available,
      incoming: flow.incoming,
      outgoingInTransit: flow.outgoingInTransit,
      pendingReceipt: flow.pendingReceipt,
      physicalEstimate: d.onHand - flow.outgoingInTransit + flow.pendingReceipt,
      safetyStock: d.safetyStock,
      targetStock: d.targetStock,
      health: classifyHealth(available, d, policy.excessMultiplierBp),
      version: d.version,
      updatedAt: d.updatedAt.toISOString(),
    };
  });
}

export async function toMovementDtos(orgId: string, docs: MovementDoc[]): Promise<MovementDto[]> {
  const [ws, ms] = await Promise.all([
    loadWarehouses(orgId, docs.map((d) => d.warehouseId)),
    loadMaterials(orgId, docs.map((d) => d.materialId)),
  ]);
  return docs.map((d) => ({
    id: d._id.toString(),
    movementKey: d.movementKey,
    type: d.type,
    adjustmentType: d.adjustmentType,
    warehouse: warehouseRef(ws.get(d.warehouseId.toString()), d.warehouseId.toString()),
    material: materialRef(ms.get(d.materialId.toString()), d.materialId.toString()),
    lotKey: d.lotKey,
    delta: d.delta,
    reservedDelta: d.reservedDelta,
    onHandAfter: d.onHandAfter,
    reservedAfter: d.reservedAfter,
    transferId: d.transferId?.toString(),
    transferNumber: d.transferNumber,
    reason: d.reason,
    reference: d.reference,
    actor: { id: d.actorId, name: d.actorName },
    createdAt: d.createdAt.toISOString(),
  }));
}

/** Resolves the lot key for a material: lot-tracked materials require a lot, others must not have one. */
export function resolveLotKey(material: Pick<MaterialDoc, 'trackingMode' | 'sku'>, lotNumber: string | undefined): string {
  if (material.trackingMode === 'LOT') {
    if (!lotNumber) throw new AppError('VALIDATION_FAILED', `${material.sku} is lot-tracked; a lot number is required`);
    return lotNumber;
  }
  if (lotNumber) throw new AppError('VALIDATION_FAILED', `${material.sku} is not lot-tracked; remove the lot number`);
  return UNTRACKED_LOT;
}

type AdjustmentInput = z.infer<typeof stockAdjustmentInputSchema>;

export async function adjustStock(ctx: RequestContext, input: AdjustmentInput) {
  if (!permissions.adjustStock(ctx.actor, input.warehouseId, input.type)) {
    throw forbidden(
      input.type === 'CORRECTION'
        ? 'Corrections require an operations admin'
        : 'You can only adjust stock at warehouses you manage',
    );
  }
  return executeIdempotent(ctx, 'inventory.adjust', input, async (session) => {
    const warehouse = await touchActiveWarehouse(ctx.actor.orgId, input.warehouseId, session, 'Target');
    const material = await Material.findOne({ _id: oid(input.materialId), orgId: oid(ctx.actor.orgId) }).session(session).lean<MaterialDoc>();
    if (!material) throw notFound('Material');
    if (!material.active) throw conflict(`${material.sku} is inactive`);
    const lotKey = resolveLotKey(material, input.lotNumber);
    const key = { orgId: ctx.actor.orgId, warehouseId: input.warehouseId, materialId: input.materialId, lotKey };
    const existing = await findPosition(key, session);
    if (!existing && ['GOODS_ISSUE', 'DAMAGE_WRITE_OFF'].includes(input.type)) {
      throw new AppError('INSUFFICIENT_STOCK', `There is no ${material.sku} stock at ${warehouse.code} to remove`);
    }
    if (input.type === 'OPENING_BALANCE' && existing && (existing.version > 0 || existing.onHand > 0)) {
      throw conflict('An opening balance can only be recorded for a new position; use a goods receipt or cycle count');
    }
    if (lotKey !== UNTRACKED_LOT) {
      await Lot.updateOne(
        { orgId: material.orgId, materialId: material._id, lotNumber: lotKey },
        { $setOnInsert: { firstSeenWarehouseId: warehouse._id, createdAt: new Date() } },
        { upsert: true, session },
      );
    }
    const position =
      existing ?? (await ensurePosition(key, { safetyStock: material.defaultSafetyStock, targetStock: material.defaultTargetStock }, session));

    let delta: number;
    switch (input.type) {
      case 'OPENING_BALANCE':
      case 'GOODS_RECEIPT':
        delta = input.quantity!;
        break;
      case 'GOODS_ISSUE':
      case 'DAMAGE_WRITE_OFF':
        delta = -input.quantity!;
        break;
      case 'CYCLE_COUNT':
        delta = input.quantity! - position.onHand;
        break;
      case 'CORRECTION':
        delta = input.delta!;
        break;
    }
    const after = await applyStockChange(position._id, { onHand: delta, reserved: 0 }, session);
    if (!after) {
      const fmt = (q: number) => formatQuantity(q, material.scale);
      throw new AppError(
        'INSUFFICIENT_STOCK',
        `This adjustment would leave ${fmt(position.onHand + delta)} on hand, below the ${fmt(position.reserved)} reserved for approved transfers`,
        { onHand: position.onHand, reserved: position.reserved, delta },
      );
    }
    const [movement] = await appendMovements(ctx, session, [
      {
        movementKey: `ADJ:${randomUUID()}`,
        type: 'ADJUSTMENT',
        adjustmentType: input.type,
        position: after,
        delta,
        reservedDelta: 0,
        reason: input.reason,
        reference: input.reference,
      },
    ]);
    const label = `${warehouse.code} · ${material.sku}${lotKey !== UNTRACKED_LOT ? ` · ${lotKey}` : ''}`;
    await recordAudit(ctx, session, [
      {
        entityType: 'Inventory',
        entityId: after._id,
        entityLabel: label,
        action: `inventory.${input.type.toLowerCase()}`,
        warehouseIds: [input.warehouseId],
        metadata: { delta, onHandBefore: position.onHand, onHandAfter: after.onHand, reason: input.reason, reference: input.reference, type: ADJUSTMENT_LABELS[input.type] },
      },
    ]);
    await recordEvents(ctx, session, [
      {
        type: 'InventoryAdjusted',
        aggregateType: 'Inventory',
        aggregateId: after._id.toString(),
        aggregateVersion: after.version,
        warehouseIds: [input.warehouseId],
        payload: { warehouseId: input.warehouseId, materialId: input.materialId, lotKey, delta, onHandAfter: after.onHand, adjustmentType: input.type },
      },
    ]);
    const [row] = await toInventoryRows(ctx.actor.orgId, [after], new Map());
    const [movementDto] = await toMovementDtos(ctx.actor.orgId, [movement!]);
    return { inventory: row!, movement: movementDto! };
  });
}

export async function updateStockPolicy(ctx: RequestContext, inventoryId: string, input: z.infer<typeof stockPolicyUpdateSchema>) {
  return runInTransaction(async (session) => {
    const before = await Inventory.findOne({ _id: oid(inventoryId), orgId: oid(ctx.actor.orgId) }).session(session).lean<InventoryDoc>();
    if (!before) throw notFound('Inventory position');
    if (!permissions.setStockPolicy(ctx.actor, before.warehouseId.toString())) throw forbidden();
    const after = await Inventory.findOneAndUpdate(
      { _id: before._id, version: input.expectedVersion },
      { $set: { safetyStock: input.safetyStock, targetStock: input.targetStock }, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    ).lean<InventoryDoc>();
    if (!after) throw versionConflict('This stock position');
    await recordAudit(ctx, session, [
      {
        entityType: 'Inventory',
        entityId: after._id,
        action: 'inventory.policy',
        warehouseIds: [after.warehouseId.toString()],
        metadata: { safetyStock: [before.safetyStock, after.safetyStock], targetStock: [before.targetStock, after.targetStock] },
      },
    ]);
    await recordEvents(ctx, session, [
      {
        type: 'StockPolicyChanged',
        aggregateType: 'Inventory',
        aggregateId: after._id.toString(),
        aggregateVersion: after.version,
        warehouseIds: [after.warehouseId.toString()],
        payload: { warehouseId: after.warehouseId.toString(), materialId: after.materialId.toString(), lotKey: after.lotKey },
      },
    ]);
    return (await toInventoryRows(ctx.actor.orgId, [after]))[0]!;
  });
}

export function inventoryRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/inventory',
    summary: 'Inventory explorer: book, reserved, available, in-flight and physical estimates',
    description: 'Network availability is visible to every signed-in user so that transfers can be requested and planned.',
    tags: ['Inventory'],
    query: inventoryListQuerySchema,
    handler: async ({ ctx, query }) => {
      const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
      if (query.warehouseId) filter.warehouseId = oid(query.warehouseId);
      if (query.materialId) filter.materialId = oid(query.materialId);
      if (query.q) {
        const rx = new RegExp(escapeRegex(query.q), 'i');
        const mats = await Material.find({ orgId: oid(ctx.actor.orgId), $or: [{ sku: rx }, { name: rx }] }).select({ _id: 1 }).limit(500).lean();
        filter.materialId = query.materialId ? oid(query.materialId) : { $in: mats.map((m) => m._id) };
      }
      const cursor = decodeCursor(query.cursor);
      if (cursor) filter._id = { $gt: oid(cursor.id) };
      const docs = await Inventory.find(filter).sort({ _id: 1 }).limit(query.limit + 1).lean<InventoryDoc[]>();
      const hasMore = docs.length > query.limit;
      const page = docs.slice(0, query.limit);
      let rows = await toInventoryRows(ctx.actor.orgId, page);
      if (query.health) rows = rows.filter((r) => r.health === query.health);
      return {
        items: rows,
        nextCursor: hasMore ? cursorFrom(page[page.length - 1]! as unknown as Record<string, unknown> & { _id: Types.ObjectId }, '_id') : null,
      };
    },
  });
  api.route({
    method: 'get',
    path: '/inventory/:id',
    summary: 'One stock position with its recent ledger',
    tags: ['Inventory'],
    params: idParams,
    handler: async ({ ctx, params }) => {
      const doc = await Inventory.findOne({ _id: oid(params.id), orgId: oid(ctx.actor.orgId) }).lean<InventoryDoc>();
      if (!doc) throw notFound('Inventory position');
      const [row] = await toInventoryRows(ctx.actor.orgId, [doc]);
      const canSeeLedger = canReadWarehouse(ctx.actor, doc.warehouseId.toString());
      const movements = canSeeLedger
        ? await toMovementDtos(ctx.actor.orgId, await Movement.find({ inventoryId: doc._id }).sort({ createdAt: -1, _id: -1 }).limit(50).lean<MovementDoc[]>())
        : [];
      const reconciliation = canSeeLedger ? await reconcilePosition(doc) : null;
      return { position: row, movements, reconciliation, ledgerVisible: canSeeLedger };
    },
  });
  api.route({
    method: 'post',
    path: '/inventory/adjustments',
    summary: 'Initialise or adjust stock through a controlled, audited command',
    tags: ['Inventory'],
    body: stockAdjustmentInputSchema,
    idempotency: 'required',
    successStatus: 201,
    handler: async ({ ctx, body, res }) => {
      const { result, replayed } = await adjustStock(ctx, body);
      markReplay(res, replayed);
      return result;
    },
  });
  api.route({
    method: 'put',
    path: '/inventory/:id/policy',
    summary: 'Set safety and target stock for a position',
    tags: ['Inventory'],
    params: idParams,
    body: stockPolicyUpdateSchema,
    handler: async ({ ctx, params, body }) => updateStockPolicy(ctx, params.id, body),
  });
  api.route({
    method: 'get',
    path: '/movements',
    summary: 'Movement ledger (scoped to warehouses you can access)',
    tags: ['Inventory'],
    query: movementListQuerySchema,
    handler: async ({ ctx, query }) => {
      const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
      const scope = warehouseScope(ctx.actor);
      if (query.warehouseId) {
        if (!canReadWarehouse(ctx.actor, query.warehouseId)) throw forbidden('You cannot view this warehouse ledger');
        filter.warehouseId = oid(query.warehouseId);
      } else if (scope) {
        filter.warehouseId = { $in: scope.map(oid) };
      }
      if (query.materialId) filter.materialId = oid(query.materialId);
      if (query.transferId) filter.transferId = oid(query.transferId);
      if (query.lotKey) filter.lotKey = query.lotKey;
      if (query.type) filter.type = query.type;
      if (query.from || query.to) {
        filter.createdAt = { ...(query.from ? { $gte: new Date(query.from) } : {}), ...(query.to ? { $lte: new Date(query.to) } : {}) };
      }
      const keyset = keysetFilter('createdAt', 'desc', decodeCursor(query.cursor), 'date');
      const docs = await Movement.find(Object.keys(keyset).length ? { $and: [filter, keyset] } : filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(query.limit + 1)
        .lean<MovementDoc[]>();
      const hasMore = docs.length > query.limit;
      const page = docs.slice(0, query.limit);
      return {
        items: await toMovementDtos(ctx.actor.orgId, page),
        nextCursor: hasMore ? cursorFrom(page[page.length - 1]! as unknown as Record<string, unknown> & { _id: Types.ObjectId }, 'createdAt') : null,
      };
    },
  });
}

/**
 * Ledger replay check: the sum of all movement deltas for a position must equal its current
 * book balance (and likewise for reservations). Exposed per position and used by tests.
 */
export async function reconcilePosition(doc: InventoryDoc): Promise<{ ledgerOnHand: number; ledgerReserved: number; consistent: boolean; movements: number }> {
  const [agg] = await Movement.aggregate<{ onHand: number; reserved: number; n: number }>([
    { $match: { inventoryId: doc._id } },
    { $group: { _id: null, onHand: { $sum: '$delta' }, reserved: { $sum: '$reservedDelta' }, n: { $sum: 1 } } },
  ]);
  const ledgerOnHand = agg?.onHand ?? 0;
  const ledgerReserved = agg?.reserved ?? 0;
  return { ledgerOnHand, ledgerReserved, consistent: ledgerOnHand === doc.onHand && ledgerReserved === doc.reserved, movements: agg?.n ?? 0 };
}

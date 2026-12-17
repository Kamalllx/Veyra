import { Types } from 'mongoose';
import type { AdjustmentType, MovementType } from '@veyra/contracts';
import { assertBalanceInvariants } from '@veyra/domain';
import { AppError } from '../../platform/errors.js';
import type { RequestContext } from '../../platform/request-context.js';
import type { TxSession } from '../../platform/uow.js';
import { Inventory, Movement, type InventoryDoc, type MovementDoc } from './inventory.models.js';

export interface PositionKey {
  orgId: string;
  warehouseId: string;
  materialId: string;
  lotKey: string;
}

const keyFilter = (k: PositionKey) => ({
  orgId: new Types.ObjectId(k.orgId),
  warehouseId: new Types.ObjectId(k.warehouseId),
  materialId: new Types.ObjectId(k.materialId),
  lotKey: k.lotKey,
});

export async function findPosition(k: PositionKey, session: TxSession): Promise<InventoryDoc | null> {
  return Inventory.findOne(keyFilter(k)).session(session).lean<InventoryDoc>();
}

/**
 * Ensures a position row exists (zero stock) using an upsert on the unique
 * (org, warehouse, material, lot) index. Concurrent creators collide on that index; the unit of
 * work retries the losing transaction, which then finds the winner's row.
 */
export async function ensurePosition(
  k: PositionKey,
  defaults: { safetyStock: number; targetStock: number },
  session: TxSession,
): Promise<InventoryDoc> {
  const doc = await Inventory.findOneAndUpdate(
    keyFilter(k),
    {
      $setOnInsert: {
        onHand: 0,
        reserved: 0,
        safetyStock: defaults.safetyStock,
        targetStock: defaults.targetStock,
        version: 0,
      },
    },
    { upsert: true, returnDocument: 'after', session },
  ).lean<InventoryDoc>();
  return doc!;
}

/**
 * Atomically applies signed deltas to on-hand and reserved stock, guarded by a conditional
 * filter so that on-hand never goes negative and reserved never exceeds on-hand — even if the
 * caller's earlier read is stale. Returns the post-update row or null if the guard failed.
 */
export async function applyStockChange(
  inventoryId: Types.ObjectId,
  change: { onHand: number; reserved: number },
  session: TxSession,
): Promise<InventoryDoc | null> {
  const doc = await Inventory.findOneAndUpdate(
    {
      _id: inventoryId,
      $expr: {
        $and: [
          { $gte: [{ $add: ['$onHand', change.onHand] }, 0] },
          { $gte: [{ $add: ['$reserved', change.reserved] }, 0] },
          { $lte: [{ $add: ['$reserved', change.reserved] }, { $add: ['$onHand', change.onHand] }] },
        ],
      },
    },
    { $inc: { onHand: change.onHand, reserved: change.reserved, version: 1 } },
    { returnDocument: 'after', session },
  ).lean<InventoryDoc>();
  if (doc) assertBalanceInvariants(doc);
  return doc;
}

export interface MovementInput {
  movementKey: string;
  type: MovementType;
  adjustmentType?: AdjustmentType | undefined;
  position: InventoryDoc;
  delta: number;
  reservedDelta: number;
  transferId?: Types.ObjectId | undefined;
  transferNumber?: string | undefined;
  reason?: string | undefined;
  reference?: string | undefined;
  varianceQuantity?: number | undefined;
}

/** Appends ledger entries. Unique movementKey makes each business effect postable exactly once. */
export async function appendMovements(ctx: RequestContext, session: TxSession, inputs: MovementInput[]): Promise<MovementDoc[]> {
  if (inputs.length === 0) return [];
  const now = new Date();
  try {
    const docs = await Movement.insertMany(
      inputs.map((m) => ({
        orgId: m.position.orgId,
        movementKey: m.movementKey,
        type: m.type,
        adjustmentType: m.adjustmentType,
        inventoryId: m.position._id,
        warehouseId: m.position.warehouseId,
        materialId: m.position.materialId,
        lotKey: m.position.lotKey,
        delta: m.delta,
        reservedDelta: m.reservedDelta,
        onHandAfter: m.position.onHand,
        reservedAfter: m.position.reserved,
        transferId: m.transferId,
        transferNumber: m.transferNumber,
        reason: m.reason,
        reference: m.reference,
        varianceQuantity: m.varianceQuantity,
        actorId: ctx.actor.userId,
        actorName: ctx.actor.name,
        requestId: ctx.requestId,
        createdAt: now,
      })),
      { session, ordered: true },
    );
    return docs.map((d) => d.toObject() as MovementDoc);
  } catch (err) {
    const e = err as { code?: number; keyPattern?: Record<string, unknown> };
    if (e.code === 11000 && e.keyPattern && 'movementKey' in e.keyPattern) {
      throw new AppError('CONFLICT', 'This stock movement has already been posted');
    }
    throw err;
  }
}

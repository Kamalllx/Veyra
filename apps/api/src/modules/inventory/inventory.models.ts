import { Schema, model, type Types } from 'mongoose';
import { ADJUSTMENT_TYPES, MOVEMENT_TYPES, type AdjustmentType, type MovementType } from '@veyra/contracts';

/**
 * One book-stock position per (warehouse, material, lot). Mutated only through conditional,
 * versioned updates inside transactions; every change has a matching ledger movement.
 */
export interface InventoryDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  warehouseId: Types.ObjectId;
  materialId: Types.ObjectId;
  lotKey: string;
  onHand: number;
  reserved: number;
  safetyStock: number;
  targetStock: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const inventorySchema = new Schema<InventoryDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    warehouseId: { type: Schema.Types.ObjectId, required: true },
    materialId: { type: Schema.Types.ObjectId, required: true },
    lotKey: { type: String, required: true },
    onHand: { type: Number, required: true, min: 0 },
    reserved: { type: Number, required: true, min: 0 },
    safetyStock: { type: Number, default: 0, min: 0 },
    targetStock: { type: Number, default: 0, min: 0 },
    version: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);
inventorySchema.index({ orgId: 1, warehouseId: 1, materialId: 1, lotKey: 1 }, { unique: true });
inventorySchema.index({ orgId: 1, materialId: 1, warehouseId: 1 });
export const Inventory = model<InventoryDoc>('Inventory', inventorySchema, 'inventory');

export interface ReservationDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  transferId: Types.ObjectId;
  lineId: string;
  inventoryId: Types.ObjectId;
  warehouseId: Types.ObjectId;
  materialId: Types.ObjectId;
  lotKey: string;
  quantity: number;
  status: 'ACTIVE' | 'RELEASED' | 'CONSUMED';
  createdAt: Date;
  closedAt?: Date;
}
const reservationSchema = new Schema<ReservationDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    transferId: { type: Schema.Types.ObjectId, required: true },
    lineId: { type: String, required: true },
    inventoryId: { type: Schema.Types.ObjectId, required: true },
    warehouseId: { type: Schema.Types.ObjectId, required: true },
    materialId: { type: Schema.Types.ObjectId, required: true },
    lotKey: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    status: { type: String, enum: ['ACTIVE', 'RELEASED', 'CONSUMED'], required: true },
    closedAt: Date,
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
reservationSchema.index({ orgId: 1, transferId: 1, inventoryId: 1 }, { unique: true });
reservationSchema.index({ orgId: 1, inventoryId: 1, status: 1 });
export const Reservation = model<ReservationDoc>('Reservation', reservationSchema, 'reservations');

/**
 * Append-only (by application) movement ledger. Corrections are new movements, never edits.
 * movementKey is deterministic for transfer effects (e.g. OUT:<transfer>:<line>) so a transfer
 * can never post the same effect twice, even if every other guard failed.
 */
export interface MovementDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  movementKey: string;
  type: MovementType;
  adjustmentType?: AdjustmentType;
  inventoryId: Types.ObjectId;
  warehouseId: Types.ObjectId;
  materialId: Types.ObjectId;
  lotKey: string;
  delta: number;
  reservedDelta: number;
  onHandAfter: number;
  reservedAfter: number;
  transferId?: Types.ObjectId;
  transferNumber?: string;
  reason?: string;
  reference?: string;
  varianceQuantity?: number;
  actorId: string;
  actorName: string;
  requestId: string;
  createdAt: Date;
}
const movementSchema = new Schema<MovementDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    movementKey: { type: String, required: true },
    type: { type: String, enum: MOVEMENT_TYPES, required: true },
    adjustmentType: { type: String, enum: ADJUSTMENT_TYPES },
    inventoryId: { type: Schema.Types.ObjectId, required: true },
    warehouseId: { type: Schema.Types.ObjectId, required: true },
    materialId: { type: Schema.Types.ObjectId, required: true },
    lotKey: { type: String, required: true },
    delta: { type: Number, required: true },
    reservedDelta: { type: Number, required: true },
    onHandAfter: { type: Number, required: true },
    reservedAfter: { type: Number, required: true },
    transferId: Schema.Types.ObjectId,
    transferNumber: String,
    reason: String,
    reference: String,
    varianceQuantity: Number,
    actorId: { type: String, required: true },
    actorName: { type: String, required: true },
    requestId: { type: String, required: true },
    createdAt: { type: Date, required: true },
  },
  { versionKey: false },
);
movementSchema.index({ orgId: 1, movementKey: 1 }, { unique: true });
movementSchema.index({ orgId: 1, createdAt: -1, _id: -1 });
movementSchema.index({ orgId: 1, materialId: 1, createdAt: -1, _id: -1 });
movementSchema.index({ orgId: 1, warehouseId: 1, createdAt: -1, _id: -1 });
movementSchema.index({ orgId: 1, transferId: 1, createdAt: 1 });
movementSchema.index({ inventoryId: 1, createdAt: 1, _id: 1 });
export const Movement = model<MovementDoc>('Movement', movementSchema, 'movements');

import { Schema, model, type Types } from 'mongoose';
import { PRIORITIES, TRANSFER_STATUSES, type Priority, type TransferStatus } from '@veyra/contracts';

export interface TransferLineDoc {
  lineId: string;
  materialId: Types.ObjectId;
  sku: string;
  lotKey: string;
  quantity: number;
  dispatchedQuantity: number | null;
  receivedQuantity: number | null;
  damagedQuantity: number | null;
  acceptedQuantity: number | null;
  varianceQuantity: number | null;
  receiptNote?: string;
}

export interface TransferHistoryEntry {
  at: Date;
  action: string;
  fromStatus: TransferStatus | null;
  toStatus: TransferStatus;
  actorId: string;
  actorName: string;
  actorRole: string;
  comment?: string;
  metadata?: Record<string, unknown>;
}

export interface TransferDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  number: string;
  status: TransferStatus;
  priority: Priority;
  sourceWarehouseId: Types.ObjectId;
  destinationWarehouseId: Types.ObjectId;
  sourceCode: string;
  destinationCode: string;
  lines: TransferLineDoc[];
  materialIds: Types.ObjectId[];
  skus: string[];
  reason?: string;
  notes?: string;
  neededBy?: Date;
  workflowVersion: number;
  version: number;
  requestedBy: { id: string; name: string };
  history: TransferHistoryEntry[];
  milestones: Partial<Record<TransferStatus, Date>>;
  dispatch?: {
    carrier?: string;
    trackingReference?: string;
    vehicleNumber?: string;
    at: Date;
    by: { id: string; name: string };
  };
  discrepancy?: {
    openedAt: Date;
    openedBy: { id: string; name: string };
    lines: { lineId: string; expected: number; received: number; damaged: number; kind: string }[];
    resolvedAt?: Date;
    resolvedBy?: { id: string; name: string };
    resolution?: 'RECOUNT' | 'ACCEPT_VARIANCE';
    resolutionReason?: string;
  };
  proposalId?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const lineSchema = new Schema<TransferLineDoc>(
  {
    lineId: { type: String, required: true },
    materialId: { type: Schema.Types.ObjectId, required: true },
    sku: { type: String, required: true },
    lotKey: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    dispatchedQuantity: { type: Number, default: null },
    receivedQuantity: { type: Number, default: null },
    damagedQuantity: { type: Number, default: null },
    acceptedQuantity: { type: Number, default: null },
    varianceQuantity: { type: Number, default: null },
    receiptNote: String,
  },
  { _id: false },
);

const historySchema = new Schema<TransferHistoryEntry>(
  {
    at: { type: Date, required: true },
    action: { type: String, required: true },
    fromStatus: { type: String, default: null },
    toStatus: { type: String, required: true },
    actorId: { type: String, required: true },
    actorName: { type: String, required: true },
    actorRole: { type: String, required: true },
    comment: String,
    metadata: Schema.Types.Mixed,
  },
  { _id: false },
);

const transferSchema = new Schema<TransferDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    number: { type: String, required: true },
    status: { type: String, enum: TRANSFER_STATUSES, required: true },
    priority: { type: String, enum: PRIORITIES, default: 'NORMAL' },
    sourceWarehouseId: { type: Schema.Types.ObjectId, required: true },
    destinationWarehouseId: { type: Schema.Types.ObjectId, required: true },
    sourceCode: { type: String, required: true },
    destinationCode: { type: String, required: true },
    lines: { type: [lineSchema], required: true },
    materialIds: { type: [Schema.Types.ObjectId], default: [] },
    skus: { type: [String], default: [] },
    reason: String,
    notes: String,
    neededBy: Date,
    workflowVersion: { type: Number, required: true },
    version: { type: Number, default: 0 },
    requestedBy: { id: String, name: String },
    history: { type: [historySchema], default: [] },
    milestones: { type: Schema.Types.Mixed, default: {} },
    dispatch: {
      type: new Schema(
        {
          carrier: String,
          trackingReference: String,
          vehicleNumber: String,
          at: Date,
          by: { id: String, name: String },
        },
        { _id: false },
      ),
      default: undefined,
    },
    discrepancy: { type: Schema.Types.Mixed, default: undefined },
    proposalId: Schema.Types.ObjectId,
  },
  { timestamps: true, versionKey: false, minimize: false },
);
transferSchema.index({ orgId: 1, number: 1 }, { unique: true });
transferSchema.index({ orgId: 1, createdAt: -1, _id: -1 });
transferSchema.index({ orgId: 1, status: 1, createdAt: -1, _id: -1 });
transferSchema.index({ orgId: 1, sourceWarehouseId: 1, createdAt: -1, _id: -1 });
transferSchema.index({ orgId: 1, destinationWarehouseId: 1, createdAt: -1, _id: -1 });
transferSchema.index({ orgId: 1, materialIds: 1, createdAt: -1 });
transferSchema.index({ orgId: 1, skus: 1 });
transferSchema.index({ orgId: 1, status: 1, neededBy: 1 });
transferSchema.index({ orgId: 1, updatedAt: -1, _id: -1 });
transferSchema.index({ orgId: 1, proposalId: 1 }, { sparse: true });
export const Transfer = model<TransferDoc>('Transfer', transferSchema, 'transfers');

export interface CounterDoc {
  _id: string;
  seq: number;
}
const counterSchema = new Schema<CounterDoc>({ _id: String, seq: Number }, { versionKey: false });
export const Counter = model<CounterDoc>('Counter', counterSchema, 'counters');

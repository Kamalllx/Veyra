import { Schema, model, type Types } from 'mongoose';
import { HANDLING_CAPABILITIES, UOMS, type HandlingCapability, type Uom } from '@veyra/contracts';

export interface MaterialDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  sku: string;
  name: string;
  category: string;
  description?: string;
  uom: Uom;
  scale: number;
  trackingMode: 'NONE' | 'LOT';
  specifications: { key: string; value: string }[];
  handlingRequirements: HandlingCapability[];
  defaultSafetyStock: number;
  defaultTargetStock: number;
  freightFactorBp: number;
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const materialSchema = new Schema<MaterialDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    sku: { type: String, required: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    category: { type: String, required: true, trim: true },
    description: String,
    uom: { type: String, enum: UOMS, required: true },
    scale: { type: Number, required: true, min: 0, max: 3 },
    trackingMode: { type: String, enum: ['NONE', 'LOT'], default: 'NONE' },
    specifications: { type: [new Schema({ key: String, value: String }, { _id: false })], default: [] },
    handlingRequirements: { type: [String], enum: HANDLING_CAPABILITIES, default: [] },
    defaultSafetyStock: { type: Number, default: 0, min: 0 },
    defaultTargetStock: { type: Number, default: 0, min: 0 },
    freightFactorBp: { type: Number, default: 10_000 },
    active: { type: Boolean, default: true },
    version: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);
materialSchema.index({ orgId: 1, sku: 1 }, { unique: true });
materialSchema.index({ orgId: 1, category: 1, sku: 1 });
materialSchema.index({ orgId: 1, name: 1 });
export const Material = model<MaterialDoc>('Material', materialSchema, 'materials');

export interface LotDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  materialId: Types.ObjectId;
  lotNumber: string;
  firstSeenWarehouseId: Types.ObjectId;
  createdAt: Date;
}
const lotSchema = new Schema<LotDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    materialId: { type: Schema.Types.ObjectId, required: true },
    lotNumber: { type: String, required: true },
    firstSeenWarehouseId: { type: Schema.Types.ObjectId, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);
lotSchema.index({ orgId: 1, materialId: 1, lotNumber: 1 }, { unique: true });
export const Lot = model<LotDoc>('Lot', lotSchema, 'lots');

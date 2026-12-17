import { Schema, model, type Types } from 'mongoose';
import {
  HANDLING_CAPABILITIES,
  WAREHOUSE_TYPES,
  type HandlingCapability,
  type WarehouseType,
} from '@veyra/contracts';

export interface WarehouseDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  code: string;
  name: string;
  type: WarehouseType;
  address: { line1: string; city: string; state: string; country: string; postalCode?: string };
  geo?: { lat: number; lng: number };
  capabilities: HandlingCapability[];
  contactName?: string;
  contactEmail?: string;
  notes?: string;
  status: 'ACTIVE' | 'ARCHIVED';
  version: number;
  /** Touched by every stock-affecting command so that archiving serialises against them. */
  lastActivityAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const warehouseSchema = new Schema<WarehouseDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    code: { type: String, required: true, uppercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    type: { type: String, enum: WAREHOUSE_TYPES, required: true },
    address: {
      line1: { type: String, default: '' },
      city: { type: String, required: true },
      state: { type: String, required: true },
      country: { type: String, required: true },
      postalCode: String,
    },
    geo: { type: new Schema({ lat: Number, lng: Number }, { _id: false }), default: undefined },
    capabilities: { type: [String], enum: HANDLING_CAPABILITIES, default: [] },
    contactName: String,
    contactEmail: String,
    notes: String,
    status: { type: String, enum: ['ACTIVE', 'ARCHIVED'], default: 'ACTIVE' },
    version: { type: Number, default: 0 },
    lastActivityAt: Date,
  },
  { timestamps: true, versionKey: false },
);
warehouseSchema.index({ orgId: 1, code: 1 }, { unique: true });
warehouseSchema.index({ orgId: 1, status: 1, code: 1 });
export const Warehouse = model<WarehouseDoc>('Warehouse', warehouseSchema, 'warehouses');

export interface RouteDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  sourceWarehouseId: Types.ObjectId;
  destinationWarehouseId: Types.ObjectId;
  costPerUnitPaise: number;
  leadTimeHours: number;
  capabilities: HandlingCapability[];
  maxUnitsPerTransfer?: number;
  active: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const routeSchema = new Schema<RouteDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    sourceWarehouseId: { type: Schema.Types.ObjectId, required: true },
    destinationWarehouseId: { type: Schema.Types.ObjectId, required: true },
    costPerUnitPaise: { type: Number, required: true, min: 0 },
    leadTimeHours: { type: Number, required: true, min: 1 },
    capabilities: { type: [String], enum: HANDLING_CAPABILITIES, default: [] },
    maxUnitsPerTransfer: Number,
    active: { type: Boolean, default: true },
    version: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);
routeSchema.index({ orgId: 1, sourceWarehouseId: 1, destinationWarehouseId: 1 }, { unique: true });
export const RouteLane = model<RouteDoc>('RouteLane', routeSchema, 'routes');

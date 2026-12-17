import { z } from 'zod';
import { freeText, objectIdSchema } from './common.js';

export const WAREHOUSE_TYPES = [
  'CENTRAL',
  'REGIONAL',
  'FACTORY',
  'SUPPLIER_SITE',
  'TRANSIT_HUB',
] as const;
export const warehouseTypeSchema = z.enum(WAREHOUSE_TYPES);
export type WarehouseType = z.infer<typeof warehouseTypeSchema>;

export const HANDLING_CAPABILITIES = [
  'HAZMAT',
  'TEMPERATURE_CONTROLLED',
  'FRAGILE',
  'OVERSIZED',
] as const;
export const handlingCapabilitySchema = z.enum(HANDLING_CAPABILITIES);
export type HandlingCapability = z.infer<typeof handlingCapabilitySchema>;

export const warehouseCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^[A-Z]{3}-[A-Z0-9]{2,6}$/,
    'Code must look like BLR-01 (3-letter city code, hyphen, 2–6 letters or digits)',
  );

export const addressSchema = z.object({
  line1: freeText(160).default(''),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(80),
  country: z.string().trim().min(2).max(80).default('India'),
  postalCode: z
    .string()
    .trim()
    .regex(/^[A-Z0-9 -]{3,10}$/i, 'Invalid postal code')
    .optional()
    .or(z.literal('')),
});
export type Address = z.infer<typeof addressSchema>;

export const geoSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const warehouseInputSchema = z.object({
  code: warehouseCodeSchema,
  name: z.string().trim().min(3).max(120),
  type: warehouseTypeSchema,
  address: addressSchema,
  geo: geoSchema.optional(),
  capabilities: z.array(handlingCapabilitySchema).max(HANDLING_CAPABILITIES.length).default([]),
  contactName: freeText(120).optional(),
  contactEmail: z.email().max(254).optional().or(z.literal('')),
  notes: freeText(1000).optional(),
});
export type WarehouseInput = z.infer<typeof warehouseInputSchema>;

export const warehouseUpdateSchema = warehouseInputSchema
  .omit({ code: true })
  .partial()
  .extend({ expectedVersion: z.number().int().min(0) });
export type WarehouseUpdate = z.infer<typeof warehouseUpdateSchema>;

export const warehouseStatusChangeSchema = z.object({
  expectedVersion: z.number().int().min(0),
  reason: z.string().trim().min(3).max(300),
});

export const warehouseListQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED', 'ALL']).default('ACTIVE'),
  type: warehouseTypeSchema.optional(),
});

export interface WarehouseDto {
  id: string;
  code: string;
  name: string;
  type: WarehouseType;
  address: Address;
  geo?: { lat: number; lng: number } | undefined;
  capabilities: HandlingCapability[];
  contactName?: string | undefined;
  contactEmail?: string | undefined;
  notes?: string | undefined;
  status: 'ACTIVE' | 'ARCHIVED';
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface WarehouseRef {
  id: string;
  code: string;
  name: string;
}

export const routeInputSchema = z.object({
  sourceWarehouseId: objectIdSchema,
  destinationWarehouseId: objectIdSchema,
  costPerUnitPaise: z.number().int().min(0).max(10_000_000),
  leadTimeHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
  capabilities: z.array(handlingCapabilitySchema).default([]),
  maxUnitsPerTransfer: z.number().int().min(1).optional(),
  active: z.boolean().default(true),
});
export type RouteInput = z.infer<typeof routeInputSchema>;

export interface RouteDto {
  id: string;
  source: WarehouseRef;
  destination: WarehouseRef;
  costPerUnitPaise: number;
  leadTimeHours: number;
  capabilities: HandlingCapability[];
  maxUnitsPerTransfer?: number | undefined;
  active: boolean;
  version: number;
  updatedAt: string;
}

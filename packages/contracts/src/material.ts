import { z } from 'zod';
import { quantitySchema, freeText } from './common.js';
import { handlingCapabilitySchema, type HandlingCapability } from './warehouse.js';

export const UOMS = ['PCS', 'SET', 'BOX', 'KG', 'M', 'L'] as const;
export const uomSchema = z.enum(UOMS);
export type Uom = z.infer<typeof uomSchema>;

/** Default decimal scale per unit of measure. Quantities are stored as integers of 10^-scale units. */
export const DEFAULT_SCALE: Record<Uom, number> = { PCS: 0, SET: 0, BOX: 0, KG: 3, M: 2, L: 3 };

export const UOM_LABELS: Record<Uom, string> = {
  PCS: 'pcs',
  SET: 'sets',
  BOX: 'boxes',
  KG: 'kg',
  M: 'm',
  L: 'L',
};

export const skuSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(
    /^[A-Z0-9][A-Z0-9._-]{2,39}$/,
    'SKU must be 3–40 characters: letters, digits, dot, dash or underscore',
  );

export const lotNumberSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._/-]{1,39}$/, 'Lot number must be 2–40 characters');

export const UNTRACKED_LOT = 'UNTRACKED';

export const MATERIAL_CATEGORIES = [
  'Bearings',
  'Fasteners',
  'Raw Steel',
  'Electrical',
  'Hydraulics',
  'Chemicals',
  'Packaging',
  'Castings',
  'Tooling',
  'Consumables',
] as const;

export const materialInputSchema = z.object({
  sku: skuSchema,
  name: z.string().trim().min(3).max(160),
  category: z.string().trim().min(2).max(60),
  description: freeText(1000).optional(),
  uom: uomSchema,
  scale: z.number().int().min(0).max(3).optional(),
  trackingMode: z.enum(['NONE', 'LOT']).default('NONE'),
  specifications: z
    .array(
      z.object({ key: z.string().trim().min(1).max(40), value: z.string().trim().min(1).max(120) }),
    )
    .max(20)
    .default([]),
  handlingRequirements: z.array(handlingCapabilitySchema).default([]),
  defaultSafetyStock: quantitySchema.default(0),
  defaultTargetStock: quantitySchema.default(0),
  /** Freight multiplier in basis points applied to route unit cost (10000 = 1.0x). */
  freightFactorBp: z.number().int().min(100).max(1_000_000).default(10_000),
});
export type MaterialInput = z.infer<typeof materialInputSchema>;

export const materialUpdateSchema = materialInputSchema
  .omit({ sku: true, uom: true, scale: true, trackingMode: true })
  .partial()
  .extend({ expectedVersion: z.number().int().min(0), active: z.boolean().optional() });
export type MaterialUpdate = z.infer<typeof materialUpdateSchema>;

export const materialListQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  category: z.string().trim().max(60).optional(),
  active: z.enum(['true', 'false', 'all']).default('true'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

export interface MaterialDto {
  id: string;
  sku: string;
  name: string;
  category: string;
  description?: string | undefined;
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
  createdAt: string;
  updatedAt: string;
}

export interface MaterialRef {
  id: string;
  sku: string;
  name: string;
  uom: Uom;
  scale: number;
}

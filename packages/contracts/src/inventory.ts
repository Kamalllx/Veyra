import { z } from 'zod';
import { objectIdSchema, positiveQuantitySchema, quantitySchema, freeText } from './common.js';
import { lotNumberSchema, type MaterialRef } from './material.js';
import type { WarehouseRef } from './warehouse.js';

export const ADJUSTMENT_TYPES = [
  'OPENING_BALANCE',
  'GOODS_RECEIPT',
  'GOODS_ISSUE',
  'DAMAGE_WRITE_OFF',
  'CYCLE_COUNT',
  'CORRECTION',
] as const;
export const adjustmentTypeSchema = z.enum(ADJUSTMENT_TYPES);
export type AdjustmentType = z.infer<typeof adjustmentTypeSchema>;

export const ADJUSTMENT_LABELS: Record<AdjustmentType, string> = {
  OPENING_BALANCE: 'Opening balance',
  GOODS_RECEIPT: 'Goods receipt',
  GOODS_ISSUE: 'Goods issue',
  DAMAGE_WRITE_OFF: 'Damage write-off',
  CYCLE_COUNT: 'Cycle count',
  CORRECTION: 'Correction',
};

/**
 * A stock adjustment is a controlled, permissioned command — never a direct write to onHand.
 * - OPENING_BALANCE / GOODS_RECEIPT: quantity is added.
 * - GOODS_ISSUE / DAMAGE_WRITE_OFF: quantity is removed (cannot breach reserved stock).
 * - CYCLE_COUNT: quantity is the physically counted on-hand; the delta is computed server-side.
 * - CORRECTION: signed delta, admin only.
 */
export const stockAdjustmentInputSchema = z
  .object({
    warehouseId: objectIdSchema,
    materialId: objectIdSchema,
    lotNumber: lotNumberSchema.optional(),
    type: adjustmentTypeSchema,
    quantity: quantitySchema.optional(),
    delta: z.number().int().optional(),
    reason: z.string().trim().min(3).max(500),
    reference: freeText(80).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'CORRECTION') {
      if (v.delta === undefined || v.delta === 0)
        ctx.addIssue({ code: 'custom', path: ['delta'], message: 'A non-zero delta is required' });
    } else if (v.type === 'CYCLE_COUNT') {
      if (v.quantity === undefined)
        ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'Counted quantity is required' });
    } else if (v.quantity === undefined || v.quantity <= 0) {
      ctx.addIssue({ code: 'custom', path: ['quantity'], message: 'Quantity must be greater than zero' });
    }
  });
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentInputSchema>;

export const stockPolicyUpdateSchema = z
  .object({
    safetyStock: quantitySchema,
    targetStock: quantitySchema,
    expectedVersion: z.number().int().min(0),
  })
  .refine((v) => v.targetStock >= v.safetyStock, {
    message: 'Target stock must be greater than or equal to safety stock',
    path: ['targetStock'],
  });

export const STOCK_HEALTH = ['OUT', 'CRITICAL', 'LOW', 'HEALTHY', 'EXCESS', 'UNPLANNED'] as const;
export type StockHealth = (typeof STOCK_HEALTH)[number];

export const inventoryListQuerySchema = z.object({
  warehouseId: objectIdSchema.optional(),
  materialId: objectIdSchema.optional(),
  q: z.string().trim().max(80).optional(),
  health: z.enum(STOCK_HEALTH).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  cursor: z.string().max(200).optional(),
});

export interface InventoryRowDto {
  id: string;
  warehouse: WarehouseRef;
  material: MaterialRef & { category: string; trackingMode: 'NONE' | 'LOT' };
  lotKey: string;
  /** Book stock — changes only through adjustments and completed transfers. */
  onHand: number;
  reserved: number;
  available: number;
  /** Destination view: approved/dispatched/received transfers not yet completed. */
  incoming: number;
  /** Source view: dispatched but not yet reconciled (physically left the building). */
  outgoingInTransit: number;
  /** Destination view: physically received, awaiting completion/reconciliation. */
  pendingReceipt: number;
  /** Estimated physical quantity on the floor = onHand − outgoingInTransit + pendingReceipt. */
  physicalEstimate: number;
  safetyStock: number;
  targetStock: number;
  health: StockHealth;
  version: number;
  updatedAt: string;
}

export const MOVEMENT_TYPES = [
  'ADJUSTMENT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'RESERVATION',
  'RESERVATION_RELEASE',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export interface MovementDto {
  id: string;
  movementKey: string;
  type: MovementType;
  adjustmentType?: AdjustmentType | undefined;
  warehouse: WarehouseRef;
  material: MaterialRef;
  lotKey: string;
  /** Signed change to book on-hand (0 for reservation movements). */
  delta: number;
  /** Signed change to reserved quantity. */
  reservedDelta: number;
  onHandAfter: number;
  reservedAfter: number;
  transferId?: string | undefined;
  transferNumber?: string | undefined;
  reason?: string | undefined;
  reference?: string | undefined;
  actor: { id: string; name: string };
  createdAt: string;
}

export const movementListQuerySchema = z.object({
  warehouseId: objectIdSchema.optional(),
  materialId: objectIdSchema.optional(),
  transferId: objectIdSchema.optional(),
  lotKey: z.string().trim().max(40).optional(),
  type: z.enum(MOVEMENT_TYPES).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

export const quantityLineSchema = z.object({
  materialId: objectIdSchema,
  quantity: positiveQuantitySchema,
});

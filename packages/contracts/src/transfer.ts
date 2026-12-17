import { z } from 'zod';
import { objectIdSchema, positiveQuantitySchema, quantitySchema, freeText } from './common.js';
import { lotNumberSchema, type MaterialRef } from './material.js';
import type { WarehouseRef } from './warehouse.js';

export const TRANSFER_STATUSES = [
  'REQUESTED',
  'APPROVED',
  'DISPATCHED',
  'RECEIVED',
  'DISCREPANCY',
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
] as const;
export const transferStatusSchema = z.enum(TRANSFER_STATUSES);
export type TransferStatus = z.infer<typeof transferStatusSchema>;

export const ACTIVE_TRANSFER_STATUSES: readonly TransferStatus[] = [
  'REQUESTED',
  'APPROVED',
  'DISPATCHED',
  'RECEIVED',
  'DISCREPANCY',
];
export const TERMINAL_TRANSFER_STATUSES: readonly TransferStatus[] = [
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
];

export const TRANSFER_ACTIONS = [
  'approve',
  'reject',
  'cancel',
  'dispatch',
  'receive',
  'resolve',
  'complete',
] as const;
export const transferActionSchema = z.enum(TRANSFER_ACTIONS);
export type TransferAction = z.infer<typeof transferActionSchema>;

export const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'CRITICAL'] as const;
export const prioritySchema = z.enum(PRIORITIES);
export type Priority = z.infer<typeof prioritySchema>;

export const transferLineInputSchema = z.object({
  materialId: objectIdSchema,
  lotNumber: lotNumberSchema.optional(),
  quantity: positiveQuantitySchema,
});

export const createTransferInputSchema = z
  .object({
    sourceWarehouseId: objectIdSchema,
    destinationWarehouseId: objectIdSchema,
    priority: prioritySchema.default('NORMAL'),
    neededBy: z.iso.datetime({ offset: true }).optional(),
    reason: freeText(500).optional(),
    notes: freeText(2000).optional(),
    lines: z.array(transferLineInputSchema).min(1, 'Add at least one line').max(50),
  })
  .superRefine((v, ctx) => {
    if (v.sourceWarehouseId === v.destinationWarehouseId) {
      ctx.addIssue({
        code: 'custom',
        path: ['destinationWarehouseId'],
        message: 'Source and destination must be different warehouses',
      });
    }
    const seen = new Set<string>();
    v.lines.forEach((line, i) => {
      const key = `${line.materialId}:${line.lotNumber ?? ''}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: ['lines', i, 'materialId'],
          message: 'Duplicate material/lot line — combine the quantities into one line',
        });
      }
      seen.add(key);
    });
  });
export type CreateTransferInput = z.infer<typeof createTransferInputSchema>;

const versioned = { expectedVersion: z.number().int().min(0) };

export const receiptLineInputSchema = z
  .object({
    lineId: z.string().min(1).max(40),
    receivedQuantity: quantitySchema,
    damagedQuantity: quantitySchema.default(0),
    note: freeText(300).optional(),
  })
  .refine((l) => l.damagedQuantity <= l.receivedQuantity, {
    message: 'Damaged quantity cannot exceed received quantity',
    path: ['damagedQuantity'],
  });

export const DISCREPANCY_RESOLUTIONS = ['RECOUNT', 'ACCEPT_VARIANCE'] as const;

export const transferActionInputSchemas = {
  approve: z.object({ ...versioned, comment: freeText(500).optional() }),
  reject: z.object({ ...versioned, reason: z.string().trim().min(3).max(500) }),
  cancel: z.object({ ...versioned, reason: z.string().trim().min(3).max(500) }),
  dispatch: z.object({
    ...versioned,
    carrier: freeText(80).optional(),
    trackingReference: freeText(80).optional(),
    vehicleNumber: freeText(20).optional(),
    comment: freeText(500).optional(),
  }),
  receive: z.object({
    ...versioned,
    lines: z.array(receiptLineInputSchema).min(1).max(50),
    comment: freeText(500).optional(),
  }),
  resolve: z.object({
    ...versioned,
    resolution: z.enum(DISCREPANCY_RESOLUTIONS),
    lines: z.array(receiptLineInputSchema).max(50).optional(),
    reason: z.string().trim().min(3).max(500),
  }),
  complete: z.object({ ...versioned, comment: freeText(500).optional() }),
} as const satisfies Record<TransferAction, z.ZodType>;

export type TransferActionInput<A extends TransferAction> = z.infer<
  (typeof transferActionInputSchemas)[A]
>;

export const transferListQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  status: z
    .union([transferStatusSchema, z.literal('ACTIVE'), z.literal('TERMINAL')])
    .optional(),
  warehouseId: objectIdSchema.optional(),
  direction: z.enum(['ANY', 'OUTBOUND', 'INBOUND']).default('ANY'),
  materialId: objectIdSchema.optional(),
  priority: prioritySchema.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  overdue: z.enum(['true', 'false']).optional(),
  sort: z.enum(['createdAt', 'updatedAt', 'neededBy', 'number']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(300).optional(),
});
export type TransferListQuery = z.infer<typeof transferListQuerySchema>;

export interface TransferLineDto {
  lineId: string;
  material: MaterialRef;
  lotKey: string;
  quantity: number;
  dispatchedQuantity: number | null;
  receivedQuantity: number | null;
  damagedQuantity: number | null;
  acceptedQuantity: number | null;
  varianceQuantity: number | null;
  receiptNote?: string | undefined;
}

export interface TransferDiscrepancyDto {
  openedAt: string;
  openedBy: { id: string; name: string };
  lines: {
    lineId: string;
    expected: number;
    received: number;
    damaged: number;
    kind: 'SHORT' | 'OVER' | 'DAMAGED' | 'SHORT_AND_DAMAGED';
  }[];
  resolvedAt?: string | undefined;
  resolvedBy?: { id: string; name: string } | undefined;
  resolution?: (typeof DISCREPANCY_RESOLUTIONS)[number] | undefined;
  resolutionReason?: string | undefined;
}

export interface ActionDescriptor {
  action: TransferAction;
  label: string;
  description: string;
  tone: 'primary' | 'neutral' | 'danger';
  requiresReason: boolean;
  stockEffect: string;
}

export interface TransferSummaryDto {
  id: string;
  number: string;
  status: TransferStatus;
  priority: Priority;
  source: WarehouseRef;
  destination: WarehouseRef;
  lineCount: number;
  lines: TransferLineDto[];
  neededBy?: string | undefined;
  overdue: boolean;
  requestedBy: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
  proposalId?: string | undefined;
}

export interface TransferDto extends TransferSummaryDto {
  reason?: string | undefined;
  notes?: string | undefined;
  workflowVersion: number;
  version: number;
  dispatch?:
    | {
        carrier?: string | undefined;
        trackingReference?: string | undefined;
        vehicleNumber?: string | undefined;
        at: string;
        by: { id: string; name: string };
      }
    | undefined;
  discrepancy?: TransferDiscrepancyDto | undefined;
  milestones: Partial<Record<TransferStatus, string>>;
  allowedActions: ActionDescriptor[];
}

export interface TimelineEntryDto {
  id: string;
  kind: 'STATUS' | 'MOVEMENT' | 'NOTE';
  at: string;
  action: string;
  fromStatus?: TransferStatus | undefined;
  toStatus?: TransferStatus | undefined;
  actor: { id: string; name: string; role?: string | undefined };
  summary: string;
  metadata?: Record<string, unknown> | undefined;
}

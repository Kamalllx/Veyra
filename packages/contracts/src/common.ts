import { z } from 'zod';

/** 24-hex MongoDB ObjectId represented as a string at API boundaries. */
export const objectIdSchema = z.string().regex(/^[a-f0-9]{24}$/i, 'Must be a valid identifier');
export type Id = z.infer<typeof objectIdSchema>;

/**
 * Quantities are non-negative integers expressed in the material's smallest unit
 * (base units). A material with scale 3 measured in KG stores grams.
 */
export const MAX_QUANTITY = Number.MAX_SAFE_INTEGER;
export const quantitySchema = z
  .number()
  .int('Quantity must be a whole number of base units')
  .min(0)
  .max(MAX_QUANTITY);
export const positiveQuantitySchema = quantitySchema.min(1, 'Quantity must be greater than zero');
export const signedQuantitySchema = z.number().int().min(-MAX_QUANTITY).max(MAX_QUANTITY);

export const ROLES = ['ADMIN', 'WAREHOUSE_MANAGER', 'OPERATOR', 'AUDITOR'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Operations admin',
  WAREHOUSE_MANAGER: 'Warehouse manager',
  OPERATOR: 'Operator',
  AUDITOR: 'Auditor',
};

export const cursorQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  total?: number | undefined;
}

export const ERROR_CODES = [
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'VERSION_CONFLICT',
  'INVALID_TRANSITION',
  'INSUFFICIENT_STOCK',
  'IDEMPOTENCY_KEY_REUSED',
  'IDEMPOTENCY_KEY_REQUIRED',
  'CSRF_FAILED',
  'RATE_LIMITED',
  'PROPOSAL_EXPIRED',
  'PROPOSAL_STALE',
  'AI_UNAVAILABLE',
  'AI_BUDGET_EXCEEDED',
  'DEPENDENCY_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorEnvelope {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    details?: unknown;
  };
}

/** Trimmed, bounded free text. Never interpreted as instructions anywhere in the system. */
export const freeText = (max: number) => z.string().trim().max(max);

export const isoDateTimeSchema = z.iso.datetime({ offset: true });

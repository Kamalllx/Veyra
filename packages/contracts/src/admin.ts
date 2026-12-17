import { z } from 'zod';
import { objectIdSchema, roleSchema, type Role } from './common.js';

// ---------------------------------------------------------------- Users & access

export const passwordSchema = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(200)
  .regex(/[a-z]/, 'Include a lowercase letter')
  .regex(/[A-Z]/, 'Include an uppercase letter')
  .regex(/[0-9]/, 'Include a digit');

export const createUserInputSchema = z.object({
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase()),
  name: z.string().trim().min(2).max(120),
  role: roleSchema,
  warehouseIds: z.array(objectIdSchema).max(200).default([]),
  password: passwordSchema,
});

export const updateUserAccessSchema = z.object({
  role: roleSchema,
  warehouseIds: z.array(objectIdSchema).max(200),
  active: z.boolean(),
  expectedVersion: z.number().int().min(0),
});

export interface UserDto {
  id: string;
  email: string;
  name: string;
  role: Role;
  warehouseIds: string[];
  active: boolean;
  lastLoginAt?: string | undefined;
  version: number;
  createdAt: string;
}

// ---------------------------------------------------------------- Audit

export const auditListQuerySchema = z.object({
  entityType: z.string().trim().max(40).optional(),
  entityId: objectIdSchema.optional(),
  actorId: objectIdSchema.optional(),
  action: z.string().trim().max(60).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

export interface AuditEventDto {
  id: string;
  entityType: string;
  entityId: string;
  entityLabel?: string | undefined;
  action: string;
  fromState?: string | undefined;
  toState?: string | undefined;
  actor: { id: string; name: string; role?: string | undefined };
  requestId: string;
  metadata?: Record<string, unknown> | undefined;
  at: string;
}

// ---------------------------------------------------------------- Operational policy

export const operationalPolicySchema = z
  .object({
    /** Stock above target × multiplier is flagged as excess. */
    excessMultiplierBp: z.number().int().min(10_000).max(100_000),
    /** Donors keep at least max(safety, target × floorBp). */
    donorFloorOfTargetBp: z.number().int().min(0).max(20_000),
    projectionHorizonHours: z
      .number()
      .int()
      .min(1)
      .max(24 * 30),
    proposalTtlMinutes: z.number().int().min(1).max(24 * 60),
    planTtlMinutes: z.number().int().min(1).max(24 * 60),
    overdueGraceHours: z.number().int().min(0).max(24 * 30),
    discrepancyEscalationHours: z.number().int().min(1).max(24 * 30),
    priorityApprovalSlaHours: z.number().int().min(1).max(24 * 30),
    /** Lead-time penalty used by the BALANCED objective, in paise per unit per hour. */
    balancedLeadTimeWeightPaise: z.number().int().min(0).max(100_000),
    ai: z.object({
      enabled: z.boolean(),
      dailyTokenBudget: z.number().int().min(0).max(50_000_000),
      maxModelCalls: z.number().int().min(1).max(10),
      maxToolCalls: z.number().int().min(1).max(20),
      runTimeoutSeconds: z.number().int().min(10).max(180),
    }),
  })
  .strict();
export type OperationalPolicy = z.infer<typeof operationalPolicySchema>;

export const updatePolicyInputSchema = z.object({
  policy: operationalPolicySchema,
  expectedVersion: z.number().int().min(0),
  changeNote: z.string().trim().min(3).max(300),
});

export interface PolicyDto {
  version: number;
  policy: OperationalPolicy;
  updatedAt: string;
  updatedBy?: { id: string; name: string } | undefined;
  changeNote?: string | undefined;
}

export const DEFAULT_POLICY: OperationalPolicy = {
  excessMultiplierBp: 18_000,
  donorFloorOfTargetBp: 0,
  projectionHorizonHours: 72,
  proposalTtlMinutes: 30,
  planTtlMinutes: 30,
  overdueGraceHours: 4,
  discrepancyEscalationHours: 24,
  priorityApprovalSlaHours: 4,
  balancedLeadTimeWeightPaise: 10,
  ai: {
    enabled: true,
    dailyTokenBudget: 2_000_000,
    maxModelCalls: 6,
    maxToolCalls: 10,
    runTimeoutSeconds: 60,
  },
};

// ---------------------------------------------------------------- Analytics

export const analyticsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  warehouseId: objectIdSchema.optional(),
  materialId: objectIdSchema.optional(),
});

export interface DashboardDto {
  generatedAt: string;
  kpis: {
    activeWarehouses: number;
    materialsTracked: number;
    stockPositions: number;
    atRiskPositions: number;
    excessPositions: number;
    pendingApprovals: number;
    activeTransfers: number;
    inTransit: number;
    overdueTransfers: number;
    openDiscrepancies: number;
    openAlerts: number;
    criticalAlerts: number;
    pendingProposals: number;
  };
  window: {
    days: number;
    completed: number;
    rejected: number;
    cancelled: number;
    completionRate: number | null;
    medianLeadTimeHours: number | null;
    p90LeadTimeHours: number | null;
    discrepancyRate: number | null;
  };
}

export interface MovementTrendPointDto {
  day: string;
  transfersCompleted: number;
  transfersCreated: number;
  adjustments: number;
  linesMoved: number;
}

export interface AnalyticsDto {
  generatedAt: string;
  days: number;
  trend: MovementTrendPointDto[];
  projection: { lastEventAt: string | null; lastProcessedAt: string | null; source: string };
  statusBreakdown: { status: string; count: number }[];
  laneVolumes: {
    source: string;
    destination: string;
    transfers: number;
    medianLeadTimeHours: number | null;
  }[];
  warehouseActivity: {
    warehouse: { id: string; code: string; name: string };
    outbound: number;
    inbound: number;
    discrepancies: number;
  }[];
  recommendations: {
    created: number;
    confirmed: number;
    rejected: number;
    expired: number;
    stale: number;
    resultingTransfersCompleted: number;
    acceptanceRate: number | null;
  };
  ai: { runs: number; succeeded: number; failed: number; tokens: number; medianDurationMs: number | null };
}

export interface NetworkGraphDto {
  material?: { id: string; sku: string; name: string; uom: string; scale: number } | undefined;
  nodes: {
    id: string;
    code: string;
    name: string;
    city: string;
    type: string;
    geo?: { lat: number; lng: number } | undefined;
    status: 'ACTIVE' | 'ARCHIVED';
    stock?:
      | {
          onHand: number;
          available: number;
          safetyStock: number;
          targetStock: number;
          health: string;
        }
      | undefined;
    openAlerts: number;
  }[];
  edges: {
    id: string;
    source: string;
    target: string;
    kind: 'ROUTE' | 'IN_TRANSIT' | 'RECOMMENDED';
    label?: string | undefined;
    quantity?: number | undefined;
    costPerUnitPaise?: number | undefined;
    leadTimeHours?: number | undefined;
    transferIds?: string[] | undefined;
  }[];
}

export type { Role };

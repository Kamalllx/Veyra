import { z } from 'zod';
import { objectIdSchema, positiveQuantitySchema } from './common.js';
import type { MaterialRef } from './material.js';
import type { WarehouseRef } from './warehouse.js';
import type { StockHealth } from './inventory.js';

// ---------------------------------------------------------------- Alerts

export const ALERT_TYPES = [
  'STOCK_OUT',
  'BELOW_SAFETY_STOCK',
  'PROJECTED_SHORTAGE',
  'EXCESS_STOCK',
  'REBALANCE_OPPORTUNITY',
  'OVERDUE_TRANSFER',
  'DELAYED_INBOUND',
  'PRIORITY_TRANSFER_AT_RISK',
  'STALE_DISCREPANCY',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

export const ALERT_SEVERITIES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const ALERT_STATES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const;
export type AlertState = (typeof ALERT_STATES)[number];

export const alertListQuerySchema = z.object({
  state: z.enum([...ALERT_STATES, 'ACTIVE']).default('ACTIVE'),
  severity: z.enum(ALERT_SEVERITIES).optional(),
  type: z.enum(ALERT_TYPES).optional(),
  warehouseId: objectIdSchema.optional(),
  materialId: objectIdSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export interface AlertDto {
  id: string;
  type: AlertType;
  severity: AlertSeverity;
  state: AlertState;
  title: string;
  message: string;
  warehouse?: WarehouseRef | undefined;
  material?: MaterialRef | undefined;
  transferId?: string | undefined;
  transferNumber?: string | undefined;
  evidence: Record<string, string | number | boolean | null>;
  firstDetectedAt: string;
  lastDetectedAt: string;
  acknowledgedAt?: string | undefined;
  resolvedAt?: string | undefined;
  resolution?: string | undefined;
}

// ---------------------------------------------------------------- Rebalancing plans

export const OBJECTIVES = ['COST', 'SPEED', 'BALANCED'] as const;
export const objectiveSchema = z.enum(OBJECTIVES);
export type Objective = z.infer<typeof objectiveSchema>;

export const rebalanceRequestSchema = z.object({
  materialId: objectIdSchema,
  /** When omitted the engine plans for every warehouse below target (network mode, min-cost flow). */
  destinationWarehouseId: objectIdSchema.optional(),
  /** Quantity to bring in. Defaults to the destination's deficit to target stock. */
  quantity: positiveQuantitySchema.optional(),
  objective: objectiveSchema.default('COST'),
  deadlineHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional(),
  excludeWarehouseIds: z.array(objectIdSchema).max(50).default([]),
});
export type RebalanceRequest = z.infer<typeof rebalanceRequestSchema>;

export interface PlanLegDto {
  legIndex: number;
  source: WarehouseRef;
  destination: WarehouseRef;
  quantity: number;
  costPaise: number;
  leadTimeHours: number;
  estimatedArrival: string;
  sourceAvailableBefore: number;
  sourceAvailableAfter: number;
  sourceFloor: number;
  destinationProjectedBefore: number;
  destinationProjectedAfter: number;
}

export interface PlanCandidateDto {
  warehouse: WarehouseRef;
  available: number;
  floor: number;
  surplus: number;
  eligible: boolean;
  rejectionReasons: string[];
  costPerUnitPaise: number | null;
  leadTimeHours: number | null;
  allocated: number;
}

export interface PlanDestinationDto {
  warehouse: WarehouseRef;
  projected: number;
  safetyStock: number;
  targetStock: number;
  requested: number;
  allocated: number;
  unmet: number;
}

export interface PlanTotalsDto {
  requested: number;
  allocated: number;
  unmet: number;
  costPaise: number;
  maxLeadTimeHours: number;
}

export interface PlanDto {
  id: string;
  kind: 'REBALANCE' | 'MANUAL_MOVE';
  material: MaterialRef;
  objective: Objective;
  algorithm: 'GREEDY_SINGLE_DESTINATION' | 'MIN_COST_FLOW' | 'DIRECT';
  optimality: 'OPTIMAL_FOR_COST_MODEL' | 'HEURISTIC' | 'NOT_APPLICABLE';
  legs: PlanLegDto[];
  candidates: PlanCandidateDto[];
  destinations: PlanDestinationDto[];
  totals: PlanTotalsDto;
  constraints: string[];
  assumptions: string[];
  feasible: boolean;
  snapshot: { takenAt: string; policyVersion: number; inventoryCount: number };
  createdAt: string;
  expiresAt: string;
}

export interface PlanComparisonDto {
  material: MaterialRef;
  destination?: WarehouseRef | undefined;
  options: {
    objective: Objective;
    planId: string;
    totals: PlanTotalsDto;
    legs: { source: string; quantity: number; costPaise: number; leadTimeHours: number }[];
  }[];
  recommendation: { objective: Objective; reason: string };
}

// ---------------------------------------------------------------- What-if simulation

export const simulationRequestSchema = z.object({
  materialId: objectIdSchema,
  moves: z
    .array(
      z.object({
        sourceWarehouseId: objectIdSchema,
        destinationWarehouseId: objectIdSchema,
        quantity: positiveQuantitySchema,
      }),
    )
    .max(10)
    .default([]),
  /** Scale all safety stocks (basis points, 10000 = unchanged) to test policy changes. */
  safetyStockMultiplierBp: z.number().int().min(0).max(100_000).default(10_000),
  delayedTransfers: z
    .array(z.object({ transferId: objectIdSchema, delayHours: z.number().int().min(1).max(720) }))
    .max(20)
    .default([]),
  horizonHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 30)
    .default(72),
  /** Persist the scenario as a plan so it can become a proposal. */
  saveAsPlan: z.boolean().default(false),
});
export type SimulationRequest = z.infer<typeof simulationRequestSchema>;

export interface SimulationStockState {
  onHand: number;
  reserved: number;
  available: number;
  inboundWithinHorizon: number;
  projected: number;
  health: StockHealth;
}

export interface SimulationRowDto {
  warehouse: WarehouseRef;
  safetyStock: number;
  targetStock: number;
  before: SimulationStockState;
  after: SimulationStockState;
}

export interface SimulationViolationDto {
  severity: 'ERROR' | 'WARNING' | 'INFO';
  code: string;
  message: string;
  warehouseId?: string | undefined;
  moveIndex?: number | undefined;
}

export interface SimulationResultDto {
  material: MaterialRef;
  horizonHours: number;
  safetyStockMultiplierBp: number;
  rows: SimulationRowDto[];
  moves: {
    index: number;
    source: WarehouseRef;
    destination: WarehouseRef;
    quantity: number;
    costPaise: number | null;
    leadTimeHours: number | null;
    feasible: boolean;
  }[];
  violations: SimulationViolationDto[];
  networkOnHandBefore: number;
  networkOnHandAfter: number;
  shortagesBefore: number;
  shortagesAfter: number;
  totalCostPaise: number;
  feasible: boolean;
  planId?: string | undefined;
  computedAt: string;
}

// ---------------------------------------------------------------- Proposals

export const PROPOSAL_STATES = ['PROPOSED', 'CONFIRMED', 'REJECTED', 'EXPIRED', 'STALE'] as const;
export type ProposalState = (typeof PROPOSAL_STATES)[number];

export const createProposalInputSchema = z.object({
  planId: objectIdSchema,
  legIndexes: z.array(z.number().int().min(0).max(50)).min(1).max(10),
  note: z.string().trim().max(500).optional(),
});

export const confirmProposalInputSchema = z.object({
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
});

export const rejectProposalInputSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

export interface ProposalDto {
  id: string;
  state: ProposalState;
  planId: string;
  planHash: string;
  material: MaterialRef;
  legs: PlanLegDto[];
  totals: { quantity: number; costPaise: number; maxLeadTimeHours: number };
  rationale: string[];
  assumptions: string[];
  policyVersion: number;
  createdBy: { id: string; name: string };
  agentRunId?: string | undefined;
  transferIds: string[];
  transferNumbers: string[];
  note?: string | undefined;
  staleReason?: string | undefined;
  rejectionReason?: string | undefined;
  expiresAt: string;
  createdAt: string;
  decidedAt?: string | undefined;
  decidedBy?: { id: string; name: string } | undefined;
}

export const proposalListQuerySchema = z.object({
  state: z.enum([...PROPOSAL_STATES, 'ALL']).default('ALL'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

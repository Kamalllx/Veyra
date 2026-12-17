import { Schema, model, type Types } from 'mongoose';
import {
  ALERT_SEVERITIES,
  ALERT_STATES,
  ALERT_TYPES,
  OBJECTIVES,
  PROPOSAL_STATES,
  type AlertSeverity,
  type AlertState,
  type AlertType,
  type Objective,
  type ProposalState,
} from '@veyra/contracts';

/** Derived operational alert. Never a source of truth for balances. */
export interface AlertDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  type: AlertType;
  severity: AlertSeverity;
  state: AlertState;
  /** true while OPEN or ACKNOWLEDGED; backs the unique partial index on fingerprint. */
  active: boolean;
  fingerprint: string;
  title: string;
  message: string;
  warehouseId?: Types.ObjectId;
  materialId?: Types.ObjectId;
  transferId?: Types.ObjectId;
  transferNumber?: string;
  evidence: Record<string, string | number | boolean | null>;
  firstDetectedAt: Date;
  lastDetectedAt: Date;
  acknowledgedAt?: Date;
  acknowledgedBy?: { id: string; name: string };
  resolvedAt?: Date;
  resolution?: string;
}

const alertSchema = new Schema<AlertDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    type: { type: String, enum: ALERT_TYPES, required: true },
    severity: { type: String, enum: ALERT_SEVERITIES, required: true },
    state: { type: String, enum: ALERT_STATES, required: true },
    active: { type: Boolean, required: true },
    fingerprint: { type: String, required: true },
    title: { type: String, required: true },
    message: { type: String, required: true },
    warehouseId: Schema.Types.ObjectId,
    materialId: Schema.Types.ObjectId,
    transferId: Schema.Types.ObjectId,
    transferNumber: String,
    evidence: { type: Schema.Types.Mixed, default: {} },
    firstDetectedAt: { type: Date, required: true },
    lastDetectedAt: { type: Date, required: true },
    acknowledgedAt: Date,
    acknowledgedBy: { id: String, name: String },
    resolvedAt: Date,
    resolution: String,
  },
  { versionKey: false, minimize: false },
);
alertSchema.index({ orgId: 1, fingerprint: 1 }, { unique: true, partialFilterExpression: { active: true } });
alertSchema.index({ orgId: 1, active: 1, severity: 1, lastDetectedAt: -1 });
alertSchema.index({ orgId: 1, materialId: 1, active: 1 });
alertSchema.index({ orgId: 1, warehouseId: 1, active: 1 });
alertSchema.index({ resolvedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 90, partialFilterExpression: { active: false } });
export const Alert = model<AlertDoc>('Alert', alertSchema, 'alerts');

export interface PlanLegRecord {
  legIndex: number;
  sourceId: string;
  destinationId: string;
  quantity: number;
  costPaise: number;
  leadTimeHours: number;
  sourceAvailableBefore: number;
  sourceFloor: number;
  destinationProjectedBefore: number;
}

/** A computed (read-only) rebalancing or what-if plan, kept briefly so proposals can reference it. */
export interface PlanDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  kind: 'REBALANCE' | 'MANUAL_MOVE';
  materialId: Types.ObjectId;
  objective: Objective;
  algorithm: 'GREEDY_SINGLE_DESTINATION' | 'MIN_COST_FLOW' | 'DIRECT';
  optimality: 'OPTIMAL_FOR_COST_MODEL' | 'HEURISTIC' | 'NOT_APPLICABLE';
  request: Record<string, unknown>;
  legs: PlanLegRecord[];
  result: Record<string, unknown>;
  feasible: boolean;
  policyVersion: number;
  inventoryVersions: { inventoryId: string; warehouseId: string; version: number }[];
  createdBy: { id: string; name: string; channel: string };
  agentRunId?: Types.ObjectId;
  createdAt: Date;
  expiresAt: Date;
}

const planSchema = new Schema<PlanDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    kind: { type: String, enum: ['REBALANCE', 'MANUAL_MOVE'], required: true },
    materialId: { type: Schema.Types.ObjectId, required: true },
    objective: { type: String, enum: OBJECTIVES, required: true },
    algorithm: { type: String, required: true },
    optimality: { type: String, required: true },
    request: { type: Schema.Types.Mixed, default: {} },
    legs: { type: Schema.Types.Mixed, default: [] },
    result: { type: Schema.Types.Mixed, default: {} },
    feasible: { type: Boolean, required: true },
    policyVersion: { type: Number, required: true },
    inventoryVersions: { type: Schema.Types.Mixed, default: [] },
    createdBy: { id: String, name: String, channel: String },
    agentRunId: Schema.Types.ObjectId,
    createdAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false, minimize: false },
);
planSchema.index({ orgId: 1, createdAt: -1 });
planSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 7 });
export const Plan = model<PlanDoc>('Plan', planSchema, 'plans');

export interface ProposalDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  state: ProposalState;
  planId: Types.ObjectId;
  planHash: string;
  materialId: Types.ObjectId;
  legs: PlanLegRecord[];
  rationale: string[];
  assumptions: string[];
  policyVersion: number;
  inventoryVersions: { inventoryId: string; warehouseId: string; version: number }[];
  createdBy: { id: string; name: string };
  agentRunId?: Types.ObjectId;
  transferIds: Types.ObjectId[];
  transferNumbers: string[];
  note?: string;
  staleReason?: string;
  rejectionReason?: string;
  outcome?: { transfersCompleted: number; transfersCancelled: number; lastUpdatedAt: Date };
  version: number;
  expiresAt: Date;
  createdAt: Date;
  decidedAt?: Date;
  decidedBy?: { id: string; name: string };
}

const proposalSchema = new Schema<ProposalDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    state: { type: String, enum: PROPOSAL_STATES, required: true },
    planId: { type: Schema.Types.ObjectId, required: true },
    planHash: { type: String, required: true },
    materialId: { type: Schema.Types.ObjectId, required: true },
    legs: { type: Schema.Types.Mixed, default: [] },
    rationale: { type: [String], default: [] },
    assumptions: { type: [String], default: [] },
    policyVersion: { type: Number, required: true },
    inventoryVersions: { type: Schema.Types.Mixed, default: [] },
    createdBy: { id: String, name: String },
    agentRunId: Schema.Types.ObjectId,
    transferIds: { type: [Schema.Types.ObjectId], default: [] },
    transferNumbers: { type: [String], default: [] },
    note: String,
    staleReason: String,
    rejectionReason: String,
    outcome: { type: Schema.Types.Mixed, default: undefined },
    version: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
    createdAt: { type: Date, required: true },
    decidedAt: Date,
    decidedBy: { id: String, name: String },
  },
  { versionKey: false, minimize: false },
);
proposalSchema.index({ orgId: 1, createdAt: -1 });
proposalSchema.index({ orgId: 1, state: 1, expiresAt: 1 });
proposalSchema.index({ orgId: 1, planHash: 1, 'createdBy.id': 1, state: 1 });
export const Proposal = model<ProposalDoc>('Proposal', proposalSchema, 'proposals');

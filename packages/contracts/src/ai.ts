import { z } from 'zod';
import { objectIdSchema } from './common';

export const AGENT_RUN_STATUSES = [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'NEEDS_CLARIFICATION',
  'FAILED',
  'TIMED_OUT',
] as const;
export type AgentRunStatus = (typeof AGENT_RUN_STATUSES)[number];

export const AGENT_INTENTS = [
  'INVENTORY_INSIGHT',
  'REBALANCE',
  'TRANSFER_PLANNING',
  'EXCEPTION_INVESTIGATION',
  'TRACEABILITY',
  'TASK_EXECUTION',
  'OPERATIONS_SUMMARY',
  'UNSUPPORTED',
] as const;
export type AgentIntent = (typeof AGENT_INTENTS)[number];

export const SPECIALIST_LABELS: Record<AgentIntent, string> = {
  INVENTORY_INSIGHT: 'Inventory Intelligence',
  REBALANCE: 'Optimization',
  TRANSFER_PLANNING: 'Transfer Planning',
  EXCEPTION_INVESTIGATION: 'Exception Investigation',
  TRACEABILITY: 'Traceability',
  TASK_EXECUTION: 'Task Desk',
  OPERATIONS_SUMMARY: 'Operations Copilot',
  UNSUPPORTED: 'Supervisor',
};

export const startAgentRunSchema = z.object({
  prompt: z.string().trim().min(3).max(2000),
  threadId: objectIdSchema.optional(),
  /** Optional structured context, e.g. launched from an alert or a transfer page. */
  context: z
    .object({
      alertId: objectIdSchema.optional(),
      transferId: objectIdSchema.optional(),
      materialId: objectIdSchema.optional(),
      warehouseId: objectIdSchema.optional(),
    })
    .default({}),
});
export type StartAgentRunInput = z.infer<typeof startAgentRunSchema>;

export const EVIDENCE_KINDS = [
  'MATERIAL',
  'WAREHOUSE',
  'INVENTORY',
  'TRANSFER',
  'TIMELINE',
  'ALERT',
  'PLAN',
  'COMPARISON',
  'POLICY',
  'PROPOSAL',
  'DISCREPANCY',
  'RUN',
  'METRICS',
  'MOVEMENTS',
  'QUERY',
  'ACTION',
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface EvidenceDto {
  id: string;
  kind: EvidenceKind;
  tool: string;
  label: string;
  href?: string | undefined;
  capturedAt: string;
  /** Authoritative structured values from deterministic services — rendered by the UI directly. */
  data: unknown;
}

/** One database operation executed while a tool ran — recorded verbatim for transparency. */
export interface DataAccessDto {
  collection: string;
  operation: string;
  /** Filter / pipeline as executed (ObjectIds and regexes rendered as text, long values truncated). */
  query: string;
  /** Sort, projection and limit options, when present. */
  options?: string | undefined;
  write: boolean;
}

export interface AgentStepDto {
  index: number;
  node: string;
  kind: 'MODEL' | 'TOOL' | 'POLICY' | 'ROUTE';
  name: string;
  status: 'OK' | 'ERROR' | 'REJECTED' | 'SKIPPED';
  startedAt: string;
  durationMs: number;
  summary: string;
  evidenceIds?: string[] | undefined;
  errorCode?: string | undefined;
  /** Structured parameters the model chose for this tool (the natural-language → query translation). */
  input?: unknown;
  /** Database operations the tool executed, captured at the driver boundary. */
  dataAccess?: DataAccessDto[] | undefined;
  /** Top-level fields returned to the model. */
  fieldsReturned?: string[] | undefined;
  /** Number of records the tool returned to the model, when it returns a list. */
  records?: number | undefined;
}

// ------------------------------------------------------------------------- action drafts

export const ACTION_KINDS = ['CREATE_TRANSFER', 'TRANSFER_ACTION', 'STOCK_ADJUSTMENT'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const ACTION_STATES = ['PENDING', 'EXECUTING', 'EXECUTED', 'REJECTED', 'EXPIRED', 'FAILED'] as const;
export type ActionState = (typeof ACTION_STATES)[number];

export interface ActionImpactDto {
  warehouse: string;
  material: string;
  measure: string;
  before: string;
  after: string;
  tone?: 'danger' | 'warning' | 'success' | undefined;
}

export interface ActionDraftDto {
  id: string;
  runId?: string | undefined;
  kind: ActionKind;
  state: ActionState;
  title: string;
  /** Human-readable rows describing exactly what will be executed. */
  details: { label: string; value: string }[];
  impacts: ActionImpactDto[];
  warnings: string[];
  approval: {
    mode: 'SELF' | 'ESCALATED';
    /** Who may approve, in words — e.g. "Warehouse manager of PNQ-01 or an operations admin". */
    rule: string;
    /** Why this routing was chosen. */
    reason: string;
    approvers: { id: string; name: string; role: string }[];
    /** Computed for the viewer. */
    canApprove: boolean;
    canReject: boolean;
  };
  requestedBy: { id: string; name: string; role: string };
  decidedBy?: { id: string; name: string } | undefined;
  decidedAt?: string | undefined;
  decisionNote?: string | undefined;
  result?: { message: string; href?: string | undefined; transferNumber?: string | undefined } | undefined;
  failure?: { code: string; message: string } | undefined;
  expiresAt: string;
  createdAt: string;
}

export const decideActionSchema = z.object({ note: z.string().trim().max(500).optional() });
export const rejectActionSchema = z.object({ reason: z.string().trim().min(3).max(500) });

export interface AgentFindingDto {
  text: string;
  evidenceIds: string[];
}

export interface AgentAnswerDto {
  /** MODEL: written by the model and validated. EVIDENCE: assembled deterministically from evidence. */
  generatedFrom?: 'MODEL' | 'EVIDENCE' | undefined;
  headline: string;
  summary: string;
  findings: AgentFindingDto[];
  recommendedActions: { label: string; href?: string | undefined; kind: 'NAVIGATE' | 'REVIEW_PROPOSAL' | 'REVIEW_ACTION' | 'MANUAL' }[];
  clarificationQuestion?: string | undefined;
}

export interface AgentRunDto {
  id: string;
  threadId: string;
  status: AgentRunStatus;
  prompt: string;
  intent?: AgentIntent | undefined;
  specialist?: string | undefined;
  steps: AgentStepDto[];
  evidence: EvidenceDto[];
  answer?: AgentAnswerDto | undefined;
  proposalIds: string[];
  planIds: string[];
  actionIds: string[];
  groundingIssues: string[];
  usage: { inputTokens: number; outputTokens: number; modelCalls: number; toolCalls: number };
  provider: string;
  modelId?: string | undefined;
  durationMs?: number | undefined;
  failureCode?: string | undefined;
  failureMessage?: string | undefined;
  createdBy: { id: string; name: string };
  createdAt: string;
  completedAt?: string | undefined;
}

export interface AgentRunSummaryDto {
  id: string;
  threadId: string;
  status: AgentRunStatus;
  prompt: string;
  intent?: AgentIntent | undefined;
  headline?: string | undefined;
  proposalCount: number;
  actionCount: number;
  toolCalls: number;
  durationMs?: number | undefined;
  createdAt: string;
}

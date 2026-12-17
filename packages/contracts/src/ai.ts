import { z } from 'zod';
import { objectIdSchema } from './common.js';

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
  'OPERATIONS_SUMMARY',
  'UNSUPPORTED',
] as const;
export type AgentIntent = (typeof AGENT_INTENTS)[number];

export const SPECIALIST_LABELS: Record<AgentIntent, string> = {
  INVENTORY_INSIGHT: 'Inventory Intelligence',
  REBALANCE: 'Optimization',
  TRANSFER_PLANNING: 'Transfer Planning',
  EXCEPTION_INVESTIGATION: 'Exception Investigation',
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
}

export interface AgentFindingDto {
  text: string;
  evidenceIds: string[];
}

export interface AgentAnswerDto {
  headline: string;
  summary: string;
  findings: AgentFindingDto[];
  recommendedActions: { label: string; href?: string | undefined; kind: 'NAVIGATE' | 'REVIEW_PROPOSAL' | 'MANUAL' }[];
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
  toolCalls: number;
  durationMs?: number | undefined;
  createdAt: string;
}

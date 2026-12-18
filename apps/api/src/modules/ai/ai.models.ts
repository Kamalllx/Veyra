import { Schema, model, type Types } from 'mongoose';
import { AGENT_INTENTS, AGENT_RUN_STATUSES, type AgentAnswerDto, type AgentIntent, type AgentRunStatus, type AgentStepDto, type EvidenceDto } from '@veyra/contracts';

export interface AgentRunDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  threadId: Types.ObjectId;
  status: AgentRunStatus;
  /** Prompt after sensitive-data redaction. */
  prompt: string;
  context: Record<string, string | undefined>;
  intent?: AgentIntent;
  specialist?: string;
  steps: AgentStepDto[];
  evidence: EvidenceDto[];
  answer?: AgentAnswerDto;
  proposalIds: Types.ObjectId[];
  planIds: Types.ObjectId[];
  actionIds: Types.ObjectId[];
  groundingIssues: string[];
  usage: { inputTokens: number; outputTokens: number; modelCalls: number; toolCalls: number };
  provider: string;
  modelId?: string;
  durationMs?: number;
  failureCode?: string;
  failureMessage?: string;
  createdBy: { id: string; name: string; role: string };
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
}

const agentRunSchema = new Schema<AgentRunDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    threadId: { type: Schema.Types.ObjectId, required: true },
    status: { type: String, enum: AGENT_RUN_STATUSES, required: true },
    prompt: { type: String, required: true },
    context: { type: Schema.Types.Mixed, default: {} },
    intent: { type: String, enum: AGENT_INTENTS },
    specialist: String,
    steps: { type: Schema.Types.Mixed, default: [] },
    evidence: { type: Schema.Types.Mixed, default: [] },
    answer: { type: Schema.Types.Mixed, default: undefined },
    proposalIds: { type: [Schema.Types.ObjectId], default: [] },
    planIds: { type: [Schema.Types.ObjectId], default: [] },
    actionIds: { type: [Schema.Types.ObjectId], default: [] },
    groundingIssues: { type: [String], default: [] },
    usage: { inputTokens: { type: Number, default: 0 }, outputTokens: { type: Number, default: 0 }, modelCalls: { type: Number, default: 0 }, toolCalls: { type: Number, default: 0 } },
    provider: { type: String, required: true },
    modelId: String,
    durationMs: Number,
    failureCode: String,
    failureMessage: String,
    createdBy: { id: String, name: String, role: String },
    createdAt: { type: Date, required: true },
    startedAt: Date,
    completedAt: Date,
  },
  { versionKey: false, minimize: false },
);
agentRunSchema.index({ orgId: 1, 'createdBy.id': 1, createdAt: -1 });
agentRunSchema.index({ orgId: 1, createdAt: -1 });
agentRunSchema.index({ orgId: 1, threadId: 1, createdAt: 1 });
agentRunSchema.index({ status: 1, createdAt: 1 });
export const AgentRun = model<AgentRunDoc>('AgentRun', agentRunSchema, 'agent_runs');

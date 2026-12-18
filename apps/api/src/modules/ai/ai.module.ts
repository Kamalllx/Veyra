import { Types } from 'mongoose';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  objectIdSchema,
  startAgentRunSchema,
  type AgentRunDto,
  type AgentRunSummaryDto,
  type FeatureFlags,
  type StartAgentRunInput,
} from '@veyra/contracts';
import { permissions } from '@veyra/domain';
import { BedrockConverseProvider, ProviderError, orchestrate, type ModelProvider, type ToolRegistry } from '@veyra/ai-orchestration';
import { type ApiRouter, idParams } from '../../platform/http/router.js';
import { AppError, forbidden, notFound } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { logger } from '../../platform/logger.js';
import { metrics } from '../../platform/metrics.js';
import { oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { getPolicy } from '../policy/policy.module.js';
import { Alert } from '../intelligence/intelligence.models.js';
import { Transfer } from '../transfer/transfer.models.js';
import { Material } from '../catalog/material.models.js';
import { Warehouse } from '../warehouse/warehouse.models.js';
import { installDataAccessCapture } from '../../platform/data-access.js';
import { AgentRun, type AgentRunDoc } from './ai.models.js';
import { buildToolRegistry, type AgentToolContext } from './ai.tools.js';
import { actionRoutes, expireDrafts } from './ai.actions.js';

/** Removes emails, phone numbers and credential-looking tokens before storage or inference. */
export function redactSensitive(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/g, '[phone]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[secret]')
    .replace(/\b(?:sk|pk|ghp|gho|xox[bp])[-_][A-Za-z0-9_-]{16,}\b/g, '[secret]');
}

export interface ProviderStatus {
  provider: 'bedrock' | 'groq' | 'ollama' | 'disabled';
  modelId: string | null;
  region: string | null;
  lastSuccessAt: string | null;
  lastError: { code: string; message: string; at: string } | null;
}

export interface AiServiceOptions {
  provider: ModelProvider | null;
  providerName: 'bedrock' | 'groq' | 'ollama' | 'disabled';
  region: string | null;
  runsPerMinute: number;
  dashboard: (ctx: RequestContext) => Promise<unknown>;
  /** Tests may run orchestration inline to make assertions deterministic. */
  inline?: boolean;
  /** Floor for the per-run time budget (local models need longer than the policy default). */
  minRunTimeoutSeconds?: number;
}

export function createBedrockProvider(cfg: { region: string; modelId: string; timeoutMs: number }): ModelProvider {
  return new BedrockConverseProvider({ region: cfg.region, modelId: cfg.modelId, timeoutMs: cfg.timeoutMs });
}

function toRunDto(r: AgentRunDoc): AgentRunDto {
  return {
    id: r._id.toString(),
    threadId: r.threadId.toString(),
    status: r.status,
    prompt: r.prompt,
    intent: r.intent,
    specialist: r.specialist,
    steps: r.steps,
    evidence: r.evidence,
    answer: r.answer,
    proposalIds: r.proposalIds.map(String),
    planIds: r.planIds.map(String),
    actionIds: (r.actionIds ?? []).map(String),
    groundingIssues: r.groundingIssues,
    usage: r.usage,
    provider: r.provider,
    modelId: r.modelId,
    durationMs: r.durationMs,
    failureCode: r.failureCode,
    failureMessage: r.failureMessage,
    createdBy: { id: r.createdBy.id, name: r.createdBy.name },
    createdAt: r.createdAt.toISOString(),
    completedAt: r.completedAt?.toISOString(),
  };
}

const toSummary = (r: AgentRunDoc): AgentRunSummaryDto => ({
  id: r._id.toString(),
  threadId: r.threadId.toString(),
  status: r.status,
  prompt: r.prompt,
  intent: r.intent,
  headline: r.answer?.headline,
  proposalCount: r.proposalIds.length,
  actionCount: r.actionIds?.length ?? 0,
  toolCalls: r.usage?.toolCalls ?? 0,
  durationMs: r.durationMs,
  createdAt: r.createdAt.toISOString(),
});

export class AiService {
  readonly status: ProviderStatus;
  private readonly registry: ToolRegistry<AgentToolContext>;
  private readonly inFlight = new Set<Promise<void>>();

  constructor(private readonly opts: AiServiceOptions) {
    installDataAccessCapture();
    this.registry = buildToolRegistry();
    this.status = {
      provider: opts.providerName,
      modelId: opts.provider?.modelId ?? null,
      region: opts.region,
      lastSuccessAt: null,
      lastError: null,
    };
  }

  get toolNames(): string[] {
    return this.registry.names();
  }

  async features(eventDelivery: FeatureFlags['eventDelivery'], orgId?: string): Promise<FeatureFlags> {
    const policyEnabled = orgId ? (await getPolicy(orgId)).policy.ai.enabled : true;
    return {
      aiEnabled: policyEnabled && this.opts.provider !== null,
      aiProvider: this.opts.provider ? this.opts.provider.name : 'disabled',
      aiConfigured: this.opts.provider !== null,
      aiModelId: this.opts.provider?.modelId ?? null,
      eventDelivery,
    };
  }

  private async contextNote(ctx: RequestContext, input: StartAgentRunInput): Promise<{ note?: string; context: Record<string, string> }> {
    const parts: string[] = [];
    const context: Record<string, string> = {};
    const orgId = oid(ctx.actor.orgId);
    if (input.context.alertId) {
      const a = await Alert.findOne({ _id: oid(input.context.alertId), orgId }).lean();
      if (a) {
        parts.push(`Alert: ${a.title} — ${a.message}`);
        context.alertId = input.context.alertId;
      }
    }
    if (input.context.transferId) {
      const t = await Transfer.findOne({ _id: oid(input.context.transferId), orgId }).select({ number: 1, status: 1 }).lean();
      if (t) {
        parts.push(`Transfer ${t.number} (id ${t._id.toString()}) currently ${t.status}`);
        context.transferId = input.context.transferId;
      }
    }
    if (input.context.materialId) {
      const m = await Material.findOne({ _id: oid(input.context.materialId), orgId }).select({ sku: 1, name: 1 }).lean();
      if (m) {
        parts.push(`Material ${m.sku} (id ${m._id.toString()}) — ${m.name}`);
        context.materialId = input.context.materialId;
      }
    }
    if (input.context.warehouseId) {
      const w = await Warehouse.findOne({ _id: oid(input.context.warehouseId), orgId }).select({ code: 1, name: 1 }).lean();
      if (w) {
        parts.push(`Warehouse ${w.code} (id ${w._id.toString()}) — ${w.name}`);
        context.warehouseId = input.context.warehouseId;
      }
    }
    return { note: parts.length ? parts.join('\n') : undefined, context };
  }

  async startRun(ctx: RequestContext, input: StartAgentRunInput): Promise<AgentRunDto> {
    if (!permissions.useCopilot(ctx.actor)) throw forbidden('The copilot is available to operators, managers and admins');
    const { policy } = await getPolicy(ctx.actor.orgId);
    if (!policy.ai.enabled) throw new AppError('AI_UNAVAILABLE', 'The AI copilot is disabled by policy. Deterministic intelligence tools remain available.');
    if (!this.opts.provider) throw new AppError('AI_UNAVAILABLE', 'No AI provider is configured for this environment. Deterministic intelligence tools remain available.');
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);
    const [usage] = await AgentRun.aggregate<{ tokens: number }>([
      { $match: { orgId: oid(ctx.actor.orgId), createdAt: { $gte: startOfDay } } },
      { $group: { _id: null, tokens: { $sum: { $add: ['$usage.inputTokens', '$usage.outputTokens'] } } } },
    ]);
    if ((usage?.tokens ?? 0) >= policy.ai.dailyTokenBudget) {
      throw new AppError('AI_BUDGET_EXCEEDED', 'The daily AI token budget for your organisation has been reached');
    }
    let threadId = new Types.ObjectId();
    let history: { prompt: string; headline?: string }[] = [];
    if (input.threadId) {
      const prior = await AgentRun.find({ orgId: oid(ctx.actor.orgId), threadId: oid(input.threadId), 'createdBy.id': ctx.actor.userId }).sort({ createdAt: 1 }).limit(10).lean<AgentRunDoc[]>();
      if (prior.length === 0) throw notFound('Conversation');
      threadId = prior[0]!.threadId;
      history = prior.map((p) => ({ prompt: p.prompt, headline: p.answer?.headline }));
    }
    const { note, context } = await this.contextNote(ctx, input);
    const prompt = redactSensitive(input.prompt);
    const run: AgentRunDoc = {
      _id: new Types.ObjectId(),
      orgId: oid(ctx.actor.orgId),
      threadId,
      status: 'QUEUED',
      prompt,
      context,
      steps: [],
      evidence: [],
      proposalIds: [],
      planIds: [],
      actionIds: [],
      groundingIssues: [],
      usage: { inputTokens: 0, outputTokens: 0, modelCalls: 0, toolCalls: 0 },
      provider: this.opts.provider.name,
      modelId: this.opts.provider.modelId,
      createdBy: { id: ctx.actor.userId, name: ctx.actor.name, role: ctx.actor.role },
      createdAt: new Date(),
    };
    if (input.threadId === undefined) run.threadId = run._id;
    await AgentRun.create(run);
    await recordAudit(ctx, null, [{ entityType: 'AgentRun', entityId: run._id, action: 'ai.run.start', metadata: { promptLength: prompt.length, context } }]);
    metrics.increment('ai_runs_started');
    const job = this.execute(ctx, run, history, note, policy.ai).catch((err: unknown) => logger.error({ err, runId: run._id.toString() }, 'AI run crashed'));
    if (this.opts.inline) await job;
    else {
      this.inFlight.add(job);
      void job.finally(() => this.inFlight.delete(job));
    }
    const fresh = await AgentRun.findById(run._id).lean<AgentRunDoc>();
    return toRunDto(fresh!);
  }

  private async execute(
    ctx: RequestContext,
    run: AgentRunDoc,
    history: { prompt: string; headline?: string }[],
    contextNote: string | undefined,
    budget: { maxModelCalls: number; maxToolCalls: number; runTimeoutSeconds: number },
  ): Promise<void> {
    const started = Date.now();
    await AgentRun.updateOne({ _id: run._id }, { $set: { status: 'RUNNING', startedAt: new Date() } });
    const agentCtx: AgentToolContext = {
      request: { ...ctx, actor: { ...ctx.actor, channel: 'AGENT' }, idempotencyKey: undefined },
      runId: run._id,
      dashboard: this.opts.dashboard,
    };
    let lastWrite = 0;
    const result = await orchestrate({
      provider: this.opts.provider!,
      registry: this.registry,
      budget: { maxModelCalls: budget.maxModelCalls, maxToolCalls: budget.maxToolCalls, timeoutMs: Math.max(budget.runTimeoutSeconds, this.opts.minRunTimeoutSeconds ?? 0) * 1000, maxTokensPerCall: 1500, toolTimeoutMs: 15_000 },
      ctx: agentCtx,
      input: { prompt: run.prompt, history, contextNote },
      observer: {
        onProgress: async (p) => {
          if (Date.now() - lastWrite < 250) return;
          lastWrite = Date.now();
          await AgentRun.updateOne({ _id: run._id, status: 'RUNNING' }, { $set: { steps: p.steps, evidence: p.evidence, intent: p.intent, specialist: p.specialist, usage: p.usage } });
        },
      },
    });
    const durationMs = Date.now() - started;
    await AgentRun.updateOne(
      { _id: run._id },
      {
        $set: {
          status: result.status,
          intent: result.intent,
          specialist: result.specialist,
          steps: result.steps,
          evidence: result.evidence,
          answer: result.answer,
          proposalIds: result.proposalIds.map(oid),
          planIds: result.planIds.map(oid),
          actionIds: result.actionIds.map(oid),
          groundingIssues: result.groundingIssues,
          usage: result.usage,
          durationMs,
          failureCode: result.failureCode,
          failureMessage: result.failureMessage,
          completedAt: new Date(),
        },
      },
    );
    if (result.failureCode?.startsWith('AI_')) {
      this.status.lastError = { code: result.failureCode, message: result.failureMessage ?? '', at: new Date().toISOString() };
      metrics.increment('ai_provider_errors', { code: result.failureCode });
    } else if (result.usage.modelCalls > 0 && result.status !== 'FAILED') {
      this.status.lastSuccessAt = new Date().toISOString();
    }
    metrics.increment('ai_runs_completed', { status: result.status });
    metrics.observe('ai_run_ms', durationMs);
    metrics.increment('ai_tokens', undefined, result.usage.inputTokens + result.usage.outputTokens);
    logger.info(
      { runId: run._id.toString(), status: result.status, intent: result.intent, toolCalls: result.usage.toolCalls, modelCalls: result.usage.modelCalls, tokens: result.usage.inputTokens + result.usage.outputTokens, durationMs, groundingIssues: result.groundingIssues.length },
      'AI run finished',
    );
  }

  /** Marks runs abandoned by a crashed or restarted API process as timed out. */
  async sweepStuckRuns(): Promise<number> {
    const cutoff = new Date(Date.now() - 5 * 60_000);
    const res = await AgentRun.updateMany(
      { status: { $in: ['QUEUED', 'RUNNING'] }, createdAt: { $lt: cutoff } },
      { $set: { status: 'TIMED_OUT', failureCode: 'ABANDONED', failureMessage: 'The run did not finish (API restart or crash).', completedAt: new Date() } },
    );
    return res.modifiedCount;
  }

  /** Marks pending action drafts past their approval window as expired. */
  async expireActionDrafts(): Promise<number> {
    return expireDrafts();
  }

  async checkProvider(): Promise<ProviderStatus> {
    if (!this.opts.provider) return this.status;
    try {
      await this.opts.provider.converse({ system: 'Health check.', messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK.' }] }], tools: [], maxTokens: 5, node: 'health' });
      this.status.lastSuccessAt = new Date().toISOString();
      this.status.lastError = null;
    } catch (err) {
      const code = err instanceof ProviderError ? err.code : 'UNAVAILABLE';
      this.status.lastError = { code: `AI_${code}`, message: (err as Error).message, at: new Date().toISOString() };
    }
    return this.status;
  }

  async drain(): Promise<void> {
    await Promise.allSettled([...this.inFlight]);
  }

  routes(api: ApiRouter): void {
    actionRoutes(api);
    const limiter = rateLimit({
      windowMs: 60_000,
      limit: this.opts.runsPerMinute,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      keyGenerator: (req) => (req as unknown as { ctx?: RequestContext }).ctx?.actor.userId ?? ipKeyGenerator(req.ip ?? '0.0.0.0'),
      handler: () => {
        throw new AppError('RATE_LIMITED', 'Too many copilot requests; wait a moment');
      },
    });
    api.route({
      method: 'post',
      path: '/ai/runs',
      summary: 'Start an Operations Copilot run (asynchronous; poll GET /ai/runs/:id)',
      tags: ['AI'],
      body: startAgentRunSchema,
      middleware: [limiter],
      successStatus: 202,
      handler: async ({ ctx, body }) => this.startRun(ctx, body),
    });
    api.route({
      method: 'get',
      path: '/ai/runs',
      summary: 'Your copilot run history (admins see all)',
      tags: ['AI'],
      query: z.object({ threadId: objectIdSchema.optional(), limit: z.coerce.number().int().min(1).max(100).default(30) }),
      handler: async ({ ctx, query }) => {
        const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
        if (ctx.actor.role !== 'ADMIN') filter['createdBy.id'] = ctx.actor.userId;
        if (query.threadId) filter.threadId = oid(query.threadId);
        const rows = await AgentRun.find(filter).sort({ createdAt: query.threadId ? 1 : -1 }).limit(query.limit).lean<AgentRunDoc[]>();
        return { items: rows.map(toSummary) };
      },
    });
    api.route({
      method: 'get',
      path: '/ai/runs/:id',
      summary: 'Copilot run with steps, evidence, answer and proposals',
      tags: ['AI'],
      params: idParams,
      handler: async ({ ctx, params }) => {
        const r = await AgentRun.findOne({ _id: oid(params.id), orgId: oid(ctx.actor.orgId) }).lean<AgentRunDoc>();
        if (!r || (r.createdBy.id !== ctx.actor.userId && ctx.actor.role !== 'ADMIN')) throw notFound('Run');
        return toRunDto(r);
      },
    });
    api.route({
      method: 'get',
      path: '/ai/status',
      summary: 'AI provider configuration and last observed health',
      tags: ['AI'],
      handler: async ({ ctx }) => ({ ...this.status, tools: this.toolNames, enabledByPolicy: (await getPolicy(ctx.actor.orgId)).policy.ai.enabled }),
    });
    api.route({
      method: 'post',
      path: '/ai/status/check',
      summary: 'Run a live provider health check (admin)',
      tags: ['AI'],
      handler: async ({ ctx }) => {
        if (ctx.actor.role !== 'ADMIN') throw forbidden();
        return this.checkProvider();
      },
    });
  }
}

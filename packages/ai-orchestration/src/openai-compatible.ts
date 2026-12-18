import {
  ProviderError,
  type ContentBlock,
  type ConverseRequest,
  type ConverseResponse,
  type ModelProvider,
} from './provider.js';
import { extractJsonObject } from './ollama.js';

export interface OpenAICompatibleOptions {
  /** Provider label recorded on runs (e.g. "groq"). */
  name: 'groq';
  /** e.g. https://api.groq.com/openai/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  /** Waits after every model is throttled, honouring Retry-After, while the run deadline allows. */
  maxRateLimitRetries?: number;
  /** Smaller model for the supervisor's routing call (separate rate-limit bucket). */
  routingModel?: string;
  /** Models tried, in order, when the current one is rate limited (each has its own bucket). */
  fallbackModels?: string[];
  /** For reasoning models (gpt-oss): keeps hidden reasoning — and token usage — small. */
  reasoningEffort?: 'low' | 'medium' | 'high';
  /** Per-request input limit to plan for (free tiers reject larger requests outright). */
  maxInputTokens?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
}

interface ChatResponse {
  choices?: { message?: { content?: string | null; tool_calls?: ChatToolCall[] }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  error?: { message?: string; code?: string; type?: string; failed_generation?: string };
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new ProviderError('TIMEOUT', 'The run deadline was reached while waiting for the provider rate limit', true));
    });
  });

/** Parses Retry-After / x-ratelimit-reset-* values such as "7", "7.66s", "1m2.5s", "450ms". */
export function parseResetMs(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  if (/^\d+(\.\d+)?$/.test(value)) return Math.ceil(Number(value) * 1000);
  let ms = 0;
  let matched = false;
  for (const m of value.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)) {
    matched = true;
    const n = Number(m[1]);
    ms += m[2] === 'ms' ? n : m[2] === 's' ? n * 1000 : m[2] === 'm' ? n * 60_000 : n * 3_600_000;
  }
  return matched ? Math.ceil(ms) : undefined;
}

/**
 * Adapter for OpenAI-compatible Chat Completions APIs with function calling (Groq today). Tool
 * calls are executed by Veyra, never by the provider. The tool list is kept identical on every call
 * of a run — a forced tool is expressed only through tool_choice — so the shared prompt prefix is
 * eligible for provider-side prompt caching (on Groq, cached tokens do not count toward rate limits).
 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly name: 'groq';
  readonly modelId: string;
  readonly maxInputTokens: number | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: NonNullable<OpenAICompatibleOptions['sleep']>;
  /** model → epoch ms until which it is known to be rate limited. Shared across runs. */
  private readonly throttledUntil = new Map<string, number>();

  constructor(private readonly opts: OpenAICompatibleOptions) {
    if (!opts.apiKey) throw new ProviderError('NOT_CONFIGURED', `${opts.name} API key is not configured`);
    this.name = opts.name;
    this.modelId = opts.model;
    this.maxInputTokens = opts.maxInputTokens;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  private toMessages(req: ConverseRequest): ChatMessage[] {
    const messages: ChatMessage[] = [{ role: 'system', content: req.system }];
    for (const m of req.messages) {
      const text = m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
      if (m.role === 'assistant') {
        const uses = m.content.filter((b): b is Extract<ContentBlock, { type: 'toolUse' }> => b.type === 'toolUse');
        messages.push({
          role: 'assistant',
          content: text || null,
          ...(uses.length ? { tool_calls: uses.map((u) => ({ id: u.id, type: 'function' as const, function: { name: u.name, arguments: JSON.stringify(u.input ?? {}) } })) } : {}),
        });
        continue;
      }
      for (const b of m.content) {
        if (b.type === 'toolResult') messages.push({ role: 'tool', tool_call_id: b.toolUseId, content: JSON.stringify(b.status === 'error' ? { error: b.json } : b.json) });
      }
      if (text) messages.push({ role: 'user', content: text });
    }
    return messages;
  }

  private candidates(req: ConverseRequest): string[] {
    const first = req.node === 'supervisor' && this.opts.routingModel ? [this.opts.routingModel] : [];
    return [...new Set([...first, this.opts.model, ...(this.opts.fallbackModels ?? [])])];
  }

  async converse(req: ConverseRequest): Promise<ConverseResponse> {
    // Models whose per-request limit is below this request are skipped for this call only.
    const tooSmall = new Set<string>();
    const models = this.candidates(req);
    const pick = () => {
      const now = Date.now();
      return models.find((m) => !tooSmall.has(m) && (this.throttledUntil.get(m) ?? 0) <= now);
    };
    const body: Record<string, unknown> & { model: string; temperature: number } = {
      model: models[0]!,
      messages: this.toMessages(req),
      ...(req.tools.length
        ? {
            tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
            tool_choice: !req.toolChoice || req.toolChoice.kind === 'auto' ? 'auto' : req.toolChoice.kind === 'any' ? 'required' : { type: 'function', function: { name: req.toolChoice.name } },
          }
        : {}),
      max_completion_tokens: req.maxTokens,
      temperature: req.temperature ?? 0.1,
    };
    const started = Date.now();
    const maxRetries = this.opts.maxRateLimitRetries ?? 6;
    let toolFailures = 0;
    let waits = 0;
    for (;;) {
      const model = pick();
      if (!model) {
        const usable = models.filter((m) => !tooSmall.has(m));
        // Every model rejected the request as too large: the caller must send less context.
        if (usable.length === 0) throw new ProviderError('CONTEXT_TOO_LARGE', 'The request was larger than the model accepts in one call');
        // The rest are throttled: wait for the earliest reset (bounded by the run deadline).
        if (waits++ >= maxRetries) throw new ProviderError('THROTTLED', `${this.opts.name} rate limit reached (free tier); try again in a minute`, true);
        const earliest = usable.reduce((a, b) => ((this.throttledUntil.get(a) ?? 0) <= (this.throttledUntil.get(b) ?? 0) ? a : b));
        await this.sleep(Math.min(Math.max((this.throttledUntil.get(earliest) ?? 0) - Date.now(), 250), 30_000) + 150, req.signal);
        this.throttledUntil.delete(earliest);
        continue;
      }
      body.model = model;
      if (this.opts.reasoningEffort && model.includes('gpt-oss')) body.reasoning_effort = this.opts.reasoningEffort;
      else delete body.reasoning_effort;
      const timeout = AbortSignal.timeout(this.opts.timeoutMs);
      const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await this.fetchImpl(`${this.opts.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.opts.apiKey}` },
          body: JSON.stringify(body),
          signal,
        });
      } catch (err) {
        if ((err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError') throw new ProviderError('TIMEOUT', `${this.opts.name} did not respond in time`, true);
        throw new ProviderError('UNAVAILABLE', `${this.opts.name} is not reachable`, true);
      }
      const json = (await res.json().catch(() => ({}))) as ChatResponse;
      const rawMessage = json.error?.message ?? '';
      if (res.status === 413 || /request too large|too many tokens|context.{0,20}length|maximum context/i.test(rawMessage)) {
        tooSmall.add(model);
        continue;
      }
      if (res.status === 429) {
        const wait = parseResetMs(res.headers.get('retry-after')) ?? parseResetMs(res.headers.get('x-ratelimit-reset-tokens')) ?? 5000;
        this.throttledUntil.set(model, Date.now() + wait);
        continue;
      }
      if (!res.ok) {
        // Provider messages can carry account identifiers and upsell text: keep a short, clean reason.
        const msg = (rawMessage || `HTTP ${res.status}`)
          .replace(/org_[A-Za-z0-9]+/g, '[org]')
          .replace(/\s*(Need more tokens|Upgrade to|Visit https?:)[\s\S]*$/i, '')
          .slice(0, 160);
        // A malformed tool call from the model: recover the arguments when the provider returns them.
        if (res.status === 400 && json.error?.code === 'tool_use_failed' && req.toolChoice?.kind === 'tool' && json.error.failed_generation) {
          const recovered = extractJsonObject(json.error.failed_generation);
          if (recovered !== undefined) {
            return { stopReason: 'tool_use', content: [{ type: 'toolUse', id: `call_r_${Date.now().toString(36)}`, name: req.toolChoice.name, input: recovered }], usage: { inputTokens: 0, outputTokens: 0 }, latencyMs: Date.now() - started };
          }
        }
        // Reasoning models occasionally emit a call to a non-existent tool (e.g. "commentary").
        // Retry with a little more temperature; if it persists, hand back the text so the
        // orchestrator moves on (it forces present_findings next) instead of failing the run.
        if (res.status === 400 && json.error?.code === 'tool_use_failed') {
          if (toolFailures++ < 2) {
            body.temperature = Math.min(0.7, body.temperature + 0.25);
            continue;
          }
          if (req.toolChoice?.kind !== 'tool') {
            const text = (json.error.failed_generation ?? '').replace(/<\|[^|]*\|>/g, ' ').trim().slice(0, 2000);
            return { stopReason: 'end_turn', content: [{ type: 'text', text: text || '(no content)' }], usage: { inputTokens: 0, outputTokens: 0 }, latencyMs: Date.now() - started };
          }
        }
        if (res.status === 401 || res.status === 403) throw new ProviderError('ACCESS_DENIED', `${this.opts.name} rejected the API key`);
        if (res.status === 404) throw new ProviderError('MODEL_NOT_FOUND', `${this.opts.name}: model ${model} not found`);
        throw new ProviderError(res.status >= 500 ? 'UNAVAILABLE' : 'INVALID_REQUEST', `${this.opts.name}: ${msg}`, res.status >= 500);
      }
      const message = json.choices?.[0]?.message;
      const content: ContentBlock[] = [];
      for (const c of message?.tool_calls ?? []) {
        let input: unknown;
        try {
          input = c.function.arguments ? (JSON.parse(c.function.arguments) as unknown) : {};
        } catch {
          input = extractJsonObject(c.function.arguments) ?? {};
        }
        content.push({ type: 'toolUse', id: c.id || `call_${Date.now().toString(36)}`, name: c.function.name, input });
      }
      const text = (message?.content ?? '').trim();
      if (content.length === 0 && req.toolChoice?.kind === 'tool') {
        const recovered = extractJsonObject(text);
        if (recovered !== undefined) content.push({ type: 'toolUse', id: `call_t_${Date.now().toString(36)}`, name: req.toolChoice.name, input: recovered });
      }
      if (text && content.length === 0) content.push({ type: 'text', text });
      const cached = json.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      return {
        stopReason: content.some((b) => b.type === 'toolUse') ? 'tool_use' : (json.choices?.[0]?.finish_reason ?? 'stop'),
        content,
        // Rate-limited (uncached) input is what the daily token budget should track.
        usage: { inputTokens: Math.max(0, (json.usage?.prompt_tokens ?? 0) - cached), outputTokens: json.usage?.completion_tokens ?? 0 },
        latencyMs: Date.now() - started,
        modelId: model,
      };
    }
  }
}

import {
  ProviderError,
  type ContentBlock,
  type ConverseRequest,
  type ConverseResponse,
  type ModelProvider,
} from './provider.js';

export interface OllamaProviderOptions {
  /** e.g. http://127.0.0.1:11434 (or http://host.docker.internal:11434 from a container). */
  baseUrl: string;
  model: string;
  timeoutMs: number;
  numCtx: number;
  fetchImpl?: typeof fetch;
}

interface OllamaToolCall {
  function: { name: string; arguments: unknown };
}

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
}

interface OllamaChatResponse {
  message?: { role: string; content?: string; tool_calls?: OllamaToolCall[] };
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/** Extracts the first balanced JSON object from free text (small models sometimes answer in prose). */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1)) as unknown;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Local inference through Ollama's /api/chat with native tool calling. Used for development on
 * machines without Bedrock access; runs are labelled provider="ollama" with the local model id, so
 * local answers are never presented as Bedrock. Tools still execute only inside Veyra.
 *
 * Ollama has no tool_choice. A forced tool is emulated by offering only that tool plus an explicit
 * instruction; if the model still answers in text, a JSON object in the text is accepted as the
 * tool input (and is then schema-validated by the orchestrator like any other tool call).
 */
export class OllamaProvider implements ModelProvider {
  readonly name = 'ollama' as const;
  readonly modelId: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: OllamaProviderOptions) {
    this.modelId = opts.model;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async converse(req: ConverseRequest): Promise<ConverseResponse> {
    const forced = req.toolChoice?.kind === 'tool' ? req.toolChoice.name : null;
    const tools = forced ? req.tools.filter((t) => t.name === forced) : req.tools;
    const names = new Map<string, string>();
    const messages: OllamaMessage[] = [
      {
        role: 'system',
        content: forced ? `${req.system}\n\nYou must respond now by calling the tool "${forced}" with arguments that match its schema. Do not reply with plain text.` : req.system,
      },
    ];
    for (const m of req.messages) {
      const text = m.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('\n');
      const uses = m.content.filter((b): b is Extract<ContentBlock, { type: 'toolUse' }> => b.type === 'toolUse');
      const results = m.content.filter((b): b is Extract<ContentBlock, { type: 'toolResult' }> => b.type === 'toolResult');
      for (const u of uses) names.set(u.id, u.name);
      if (m.role === 'assistant') {
        messages.push({ role: 'assistant', content: text, ...(uses.length ? { tool_calls: uses.map((u) => ({ function: { name: u.name, arguments: u.input } })) } : {}) });
        continue;
      }
      for (const r of results) {
        messages.push({ role: 'tool', tool_name: names.get(r.toolUseId) ?? 'tool', content: JSON.stringify(r.status === 'error' ? { error: r.json } : r.json) });
      }
      if (text) messages.push({ role: 'user', content: text });
    }

    const started = Date.now();
    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.opts.baseUrl.replace(/\/$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: this.opts.model,
          messages,
          tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
          stream: false,
          think: false,
          options: { temperature: req.temperature ?? 0.1, num_predict: req.maxTokens, num_ctx: this.opts.numCtx },
        }),
        signal,
      });
    } catch (err) {
      if ((err as Error).name === 'TimeoutError' || (err as Error).name === 'AbortError') throw new ProviderError('TIMEOUT', 'The local model did not respond in time', true);
      throw new ProviderError('UNAVAILABLE', `Ollama is not reachable at ${this.opts.baseUrl}. Start Ollama or set AI_PROVIDER=disabled.`, true);
    }
    const body = (await res.json().catch(() => ({}))) as OllamaChatResponse;
    if (!res.ok) {
      const msg = body.error ?? `HTTP ${res.status}`;
      if (res.status === 404) throw new ProviderError('MODEL_NOT_FOUND', `Model ${this.opts.model} is not installed in Ollama (run: ollama pull ${this.opts.model})`);
      throw new ProviderError(res.status >= 500 ? 'UNAVAILABLE' : 'INVALID_REQUEST', `Ollama: ${msg}`.slice(0, 300), res.status >= 500);
    }
    const content: ContentBlock[] = [];
    const text = (body.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    const calls = body.message?.tool_calls ?? [];
    calls.forEach((c, i) => {
      const args = typeof c.function.arguments === 'string' ? (extractJsonObject(c.function.arguments) ?? {}) : (c.function.arguments ?? {});
      content.push({ type: 'toolUse', id: `call_${Date.now().toString(36)}_${i}`, name: c.function.name, input: args });
    });
    if (calls.length === 0 && forced) {
      const recovered = extractJsonObject(text);
      if (recovered !== undefined) content.push({ type: 'toolUse', id: `call_${Date.now().toString(36)}_r`, name: forced, input: recovered });
    }
    if (text && content.length === 0) content.push({ type: 'text', text });
    return {
      stopReason: content.some((b) => b.type === 'toolUse') ? 'tool_use' : (body.done_reason ?? 'stop'),
      content,
      usage: { inputTokens: body.prompt_eval_count ?? 0, outputTokens: body.eval_count ?? 0 },
      latencyMs: Date.now() - started,
    };
  }
}

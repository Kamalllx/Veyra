import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock as BedrockBlock,
  type Message as BedrockMessage,
  type Tool,
  type ToolChoice as BedrockToolChoice,
} from '@aws-sdk/client-bedrock-runtime';
import type { DocumentType } from '@smithy/types';
import {
  ProviderError,
  type ContentBlock,
  type ConverseRequest,
  type ConverseResponse,
  type ModelProvider,
} from './provider.js';

export interface BedrockProviderOptions {
  region: string;
  modelId: string;
  timeoutMs: number;
  client?: BedrockRuntimeClient;
}

function toBedrockBlock(b: ContentBlock): BedrockBlock {
  switch (b.type) {
    case 'text':
      return { text: b.text };
    case 'toolUse':
      return { toolUse: { toolUseId: b.id, name: b.name, input: b.input as DocumentType } };
    case 'toolResult':
      return {
        toolResult: {
          toolUseId: b.toolUseId,
          status: b.status,
          content: [{ json: b.json as DocumentType }],
        },
      };
  }
}

function fromBedrockBlock(b: BedrockBlock): ContentBlock | null {
  if (b.text !== undefined) return { type: 'text', text: b.text };
  if (b.toolUse) {
    return { type: 'toolUse', id: b.toolUse.toolUseId ?? '', name: b.toolUse.name ?? '', input: b.toolUse.input ?? {} };
  }
  return null; // reasoning or other block types are not surfaced
}

function toolChoice(req: ConverseRequest): BedrockToolChoice | undefined {
  if (!req.toolChoice || req.toolChoice.kind === 'auto') return { auto: {} };
  if (req.toolChoice.kind === 'any') return { any: {} };
  return { tool: { name: req.toolChoice.name } };
}

/**
 * Amazon Bedrock Runtime Converse API adapter with client-side tool execution. Tools are never
 * executed by Bedrock; the orchestrator validates and runs them inside the application's
 * authorization boundary.
 */
export class BedrockConverseProvider implements ModelProvider {
  readonly name = 'bedrock' as const;
  readonly modelId: string;
  private readonly client: BedrockRuntimeClient;
  private readonly timeoutMs: number;

  constructor(opts: BedrockProviderOptions) {
    this.modelId = opts.modelId;
    this.timeoutMs = opts.timeoutMs;
    this.client = opts.client ?? new BedrockRuntimeClient({ region: opts.region, maxAttempts: 2 });
  }

  async converse(req: ConverseRequest): Promise<ConverseResponse> {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onAbort = () => controller.abort();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const tools: Tool[] = req.tools.map((t) => ({
        toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.inputSchema as DocumentType } },
      }));
      const messages: BedrockMessage[] = req.messages.map((m) => ({ role: m.role, content: m.content.map(toBedrockBlock) }));
      const out = await this.client.send(
        new ConverseCommand({
          modelId: this.modelId,
          system: [{ text: req.system }],
          messages,
          ...(tools.length ? { toolConfig: { tools, toolChoice: toolChoice(req) } } : {}),
          inferenceConfig: { maxTokens: req.maxTokens, temperature: req.temperature ?? 0 },
        }),
        { abortSignal: controller.signal },
      );
      const content = (out.output?.message?.content ?? []).map(fromBedrockBlock).filter((b): b is ContentBlock => b !== null);
      return {
        stopReason: out.stopReason ?? 'end_turn',
        content,
        usage: { inputTokens: out.usage?.inputTokens ?? 0, outputTokens: out.usage?.outputTokens ?? 0 },
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      throw mapBedrockError(err, controller.signal.aborted);
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
    }
  }
}

export function mapBedrockError(err: unknown, aborted: boolean): ProviderError {
  const name = (err as { name?: string })?.name ?? '';
  const message = (err as { message?: string })?.message ?? 'Unknown Bedrock error';
  if (aborted || name === 'AbortError' || name === 'ModelTimeoutException') return new ProviderError('TIMEOUT', 'Model inference timed out', true);
  if (name === 'ThrottlingException' || name === 'ServiceQuotaExceededException') return new ProviderError('THROTTLED', 'Model is throttled; try again shortly', true);
  if (name === 'AccessDeniedException') return new ProviderError('ACCESS_DENIED', 'Bedrock access denied for this model or account');
  if (name === 'ResourceNotFoundException') return new ProviderError('MODEL_NOT_FOUND', 'Configured Bedrock model was not found in this region');
  if (name === 'ValidationException') return new ProviderError('INVALID_REQUEST', `Bedrock rejected the request: ${message.slice(0, 200)}`);
  if (name === 'CredentialsProviderError' || /credential/i.test(message)) return new ProviderError('NOT_CONFIGURED', 'AWS credentials are not available to the API');
  return new ProviderError('UNAVAILABLE', `Bedrock unavailable: ${message.slice(0, 200)}`, true);
}

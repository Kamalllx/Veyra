/**
 * Model provider port. The orchestrator depends only on this interface; Amazon Bedrock is the
 * production adapter, Ollama a local-development adapter, and the deterministic ScriptedProvider is
 * for tests and offline evaluation only.
 */

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool input (generated from the tool's Zod schema). */
  inputSchema: Record<string, unknown>;
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'toolUse'; id: string; name: string; input: unknown }
  | { type: 'toolResult'; toolUseId: string; status: 'success' | 'error'; json: unknown };

export interface Message {
  role: 'user' | 'assistant';
  content: ContentBlock[];
}

export type ToolChoice = { kind: 'auto' } | { kind: 'any' } | { kind: 'tool'; name: string };

export interface ConverseRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  toolChoice?: ToolChoice;
  maxTokens: number;
  temperature?: number;
  signal?: AbortSignal;
  /** Logical node issuing the call (for tracing and scripted test providers). */
  node: string;
}

export interface ConverseResponse {
  stopReason: string;
  content: ContentBlock[];
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
  /** Model that actually served the call, when an adapter can route between models. */
  modelId?: string;
}

export interface ModelProvider {
  readonly name: 'bedrock' | 'groq' | 'ollama' | 'scripted';
  readonly modelId: string;
  /** Hard per-request input limit (tokens). The orchestrator condenses context to stay under it. */
  readonly maxInputTokens?: number;
  converse(req: ConverseRequest): Promise<ConverseResponse>;
}

export type ProviderErrorCode =
  | 'UNAVAILABLE'
  | 'THROTTLED'
  | 'TIMEOUT'
  | 'ACCESS_DENIED'
  | 'MODEL_NOT_FOUND'
  | 'INVALID_REQUEST'
  | 'INVALID_RESPONSE'
  | 'CONTEXT_TOO_LARGE'
  | 'NOT_CONFIGURED';

export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

import type { ContentBlock, ConverseRequest, ConverseResponse, ModelProvider } from './provider.js';

export type ScriptStep = (req: ConverseRequest, call: number) => ConverseResponse | Promise<ConverseResponse>;

/**
 * Deterministic provider for automated tests and offline evaluation. It replays scripted model
 * turns (tool requests and final answers) so orchestration, authorization and grounding logic can
 * be verified without network access. It is NOT selectable in runtime configuration and its runs
 * are labelled provider="scripted" — mocked inference is never presented as live AI.
 */
export class ScriptedProvider implements ModelProvider {
  readonly name = 'scripted' as const;
  readonly modelId = 'scripted-test-model';
  readonly requests: ConverseRequest[] = [];
  private call = 0;

  constructor(private readonly script: ScriptStep) {}

  async converse(req: ConverseRequest): Promise<ConverseResponse> {
    this.requests.push(structuredClone({ ...req, signal: undefined }));
    const res = await this.script(req, this.call++);
    return res;
  }
}

export const reply = {
  tool(name: string, input: unknown, id = `tu_${name}_${Math.random().toString(36).slice(2, 8)}`): ConverseResponse {
    return { stopReason: 'tool_use', content: [{ type: 'toolUse', id, name, input }], usage: { inputTokens: 100, outputTokens: 20 }, latencyMs: 1 };
  },
  tools(calls: { name: string; input: unknown }[]): ConverseResponse {
    const content: ContentBlock[] = calls.map((c, i) => ({ type: 'toolUse', id: `tu_${i}_${c.name}`, name: c.name, input: c.input }));
    return { stopReason: 'tool_use', content, usage: { inputTokens: 100, outputTokens: 20 }, latencyMs: 1 };
  },
  text(text: string): ConverseResponse {
    return { stopReason: 'end_turn', content: [{ type: 'text', text }], usage: { inputTokens: 100, outputTokens: 50 }, latencyMs: 1 };
  },
};

/** Finds the most recent tool result in a request (useful when scripting multi-step flows). */
export function lastToolResult(req: ConverseRequest, toolName?: string): unknown {
  const uses = new Map<string, string>();
  for (const m of req.messages) for (const b of m.content) if (b.type === 'toolUse') uses.set(b.id, b.name);
  for (let i = req.messages.length - 1; i >= 0; i--) {
    for (const b of req.messages[i]!.content) {
      if (b.type === 'toolResult' && (!toolName || uses.get(b.toolUseId) === toolName)) return b.json;
    }
  }
  return undefined;
}

import type { ContentBlock, Message } from './provider.js';

/**
 * Keeps model requests inside a provider's per-request input limit (e.g. Groq's free tier rejects
 * any single request above ~7–8k input tokens). Only what is sent to the MODEL is condensed — the
 * evidence shown to the user and used for grounding is never altered.
 */

/** Conservative estimate for JSON-heavy prompts (≈3.2 characters per token). */
export const estimateTokens = (chars: number) => Math.ceil(chars / 3.2);

interface CompactOptions {
  maxArray: number;
  maxString: number;
}

function compactValue(value: unknown, o: CompactOptions, depth = 0): unknown {
  if (typeof value === 'string') return value.length > o.maxString ? `${value.slice(0, o.maxString)}…` : value;
  if (value === null || typeof value !== 'object') return value;
  if (depth > 6) return '…';
  if (Array.isArray(value)) {
    const items = value.slice(0, o.maxArray).map((v) => compactValue(v, o, depth + 1));
    return value.length > o.maxArray ? [...items, `+${value.length - o.maxArray} more (complete list in the evidence shown to the user)`] : items;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (v !== undefined && v !== null) out[k] = compactValue(v, o, depth + 1);
  return out;
}

/** Bounded copy of a tool result for the model: long lists and strings are trimmed with a note. */
export function compactForModel(result: unknown, maxChars = 6000): unknown {
  let out = compactValue(result, { maxArray: 12, maxString: 240 });
  if (JSON.stringify(out).length <= maxChars) return out;
  out = compactValue(result, { maxArray: 5, maxString: 120 });
  const text = JSON.stringify(out);
  if (text.length <= maxChars) return out;
  return { truncated: text.slice(0, maxChars), note: 'Result truncated for the model; the complete data is in the evidence shown to the user.' };
}

type ToolResultBlock = Extract<ContentBlock, { type: 'toolResult' }>;

function condensed(json: unknown): unknown {
  const j = (json ?? {}) as { evidenceIds?: unknown; summary?: unknown; condensed?: boolean };
  if (j.condensed) return json;
  return { condensed: true, evidenceIds: j.evidenceIds, summary: j.summary, note: 'Condensed to fit the model request limit; the full result is in the evidence shown to the user.' };
}

/**
 * Condenses tool results in place, oldest first (the newest results are touched last), until the
 * request fits `budgetTokens`. Returns how many results were condensed.
 */
export function fitMessages(messages: Message[], fixedChars: number, budgetTokens: number): number {
  const fits = () => estimateTokens(fixedChars + JSON.stringify(messages).length) <= budgetTokens;
  if (fits()) return 0;
  const blocks: ToolResultBlock[] = messages.flatMap((m) => m.content.filter((b): b is ToolResultBlock => b.type === 'toolResult'));
  let count = 0;
  // Pass 1: condense to summaries (the evidence ids keep citations possible).
  for (const b of blocks) {
    if ((b.json as { condensed?: boolean } | null)?.condensed) continue;
    b.json = condensed(b.json);
    count++;
    if (fits()) return count;
  }
  // Pass 2: older free text (e.g. a long user prompt with history) is all that is left — trim it.
  for (const m of messages.slice(0, -1)) {
    for (const b of m.content) if (b.type === 'text' && b.text.length > 1200) b.text = `${b.text.slice(0, 1200)}…`;
  }
  return count;
}

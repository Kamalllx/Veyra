import { z } from 'zod';
import type { AgentIntent, DataAccessDto, EvidenceKind } from '@veyra/contracts';
import type { ToolSpec } from './provider.js';

export interface EvidenceInput {
  kind: EvidenceKind;
  label: string;
  href?: string | undefined;
  data: unknown;
}

export type ToolOutcome =
  | {
      ok: true;
      /** Compact, structured payload returned to the model. */
      result: unknown;
      /** Authoritative records shown to the user as evidence cards. */
      evidence: EvidenceInput[];
      summary: string;
      proposalIds?: string[];
      planIds?: string[];
      /** Drafted actions awaiting human approval. */
      actionIds?: string[];
      /** Number of records returned to the model, for list-style tools. */
      records?: number;
      /** Database operations performed, captured by the host application. */
      dataAccess?: DataAccessDto[];
    }
  | { ok: false; code: string; message: string; dataAccess?: DataAccessDto[] };

export interface ToolDefinition<C, S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  input: S;
  /** Per-call execution limit. */
  timeoutMs?: number;
  run: (ctx: C, input: z.output<S>) => Promise<ToolOutcome>;
}

export function defineTool<C, S extends z.ZodType>(def: ToolDefinition<C, S>): ToolDefinition<C, S> {
  return def;
}

const NAME = /^[a-z][a-z0-9_]{2,63}$/;

/**
 * Allowlisted, typed tool catalog. The model can only request tools by exact name; each
 * specialist sees a subset. Inputs are parsed with Zod before execution; unknown tools and invalid
 * inputs are rejected and reported back to the model as errors — never executed.
 */
export class ToolRegistry<C> {
  private readonly tools = new Map<string, ToolDefinition<C>>();

  register(...defs: ToolDefinition<C, z.ZodType>[]): this {
    for (const def of defs) {
      if (!NAME.test(def.name)) throw new Error(`Invalid tool name ${def.name}`);
      if (this.tools.has(def.name)) throw new Error(`Duplicate tool ${def.name}`);
      this.tools.set(def.name, def as ToolDefinition<C>);
    }
    return this;
  }

  get(name: string): ToolDefinition<C> | undefined {
    return this.tools.get(name);
  }

  names(): string[] {
    return [...this.tools.keys()];
  }

  specs(names: readonly string[]): ToolSpec[] {
    return names.map((n) => {
      const def = this.tools.get(n);
      if (!def) throw new Error(`Specialist references unknown tool ${n}`);
      return toSpec(def.name, def.description, def.input);
    });
  }
}

export function toSpec(name: string, description: string, schema: z.ZodType): ToolSpec {
  const json = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' }) as Record<string, unknown>;
  delete json.$schema;
  return { name, description, inputSchema: json };
}

/** Logical specialist agents: a role prompt plus an allowlisted tool subset. */
export interface SpecialistDefinition {
  intent: AgentIntent;
  label: string;
  role: string;
  tools: readonly string[];
}

export const PRESENT_FINDINGS = 'present_findings';

export const presentFindingsSchema = z.object({
  headline: z.string().min(3).max(160).describe('One-line conclusion for an operations manager'),
  summary: z.string().min(3).max(1200).describe('Short explanation. Cite evidence ids like [E2]. Do not invent numbers.'),
  findings: z
    .array(
      z.object({
        text: z.string().min(3).max(400),
        evidenceIds: z.array(z.string().regex(/^E\d{1,3}$/)).max(8).describe('Evidence ids supporting this finding'),
      }),
    )
    .max(8)
    .default([]),
  clarificationQuestion: z.string().max(300).optional().describe('Set only when the request is ambiguous or missing information'),
});
export type PresentFindingsInput = z.infer<typeof presentFindingsSchema>;

/**
 * Some reasoning models (gpt-oss) occasionally wrap tool arguments in an envelope such as
 * {"name": "commentary", "arguments": {...}}. Unwrap it (also when "arguments" is a JSON string)
 * so the real arguments reach schema validation. Anything else is returned unchanged.
 */
export function unwrapToolInput(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const o = input as Record<string, unknown>;
  const keys = Object.keys(o);
  const inner = o.arguments ?? o.parameters ?? o.input;
  if (inner === undefined || keys.some((k) => !['name', 'arguments', 'parameters', 'input', 'type'].includes(k))) return input;
  if (typeof inner === 'string') {
    try {
      return JSON.parse(inner) as unknown;
    } catch {
      return input;
    }
  }
  return inner && typeof inner === 'object' ? inner : input;
}

const citations = (s: string) => [...new Set(s.match(/E\d{1,3}/g) ?? [])].slice(0, 8);

/**
 * Repairs common structural slips (findings sent as a string or as plain strings, evidence ids as
 * one string, null optionals) so they reach strict schema validation. Content is never invented:
 * citations are only taken from the model's own text, and grounding still checks every figure.
 */
export function normalizeFindingsInput(raw: unknown): unknown {
  let input = unwrapToolInput(raw);
  // A bare list of findings, or a single finding sent as the whole answer.
  if (Array.isArray(input)) input = { findings: input };
  else if (input && typeof input === 'object') {
    const o = input as Record<string, unknown>;
    if (typeof o.text === 'string' && o.headline === undefined && o.summary === undefined && o.findings === undefined) input = { findings: [o] };
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const v = { ...(input as Record<string, unknown>) };
  if (v.clarificationQuestion === null || v.clarificationQuestion === '') delete v.clarificationQuestion;
  let f = v.findings;
  if (typeof f === 'string') {
    const text = f;
    try {
      f = JSON.parse(text) as unknown;
    } catch {
      f = text
        .split(/\n+/)
        .map((t) => t.replace(/^\s*(?:[-•*]|\d+[.)])\s+/, '').trim())
        .filter((t) => t.length >= 3);
    }
  }
  if (f === null || f === undefined) f = [];
  if (Array.isArray(f)) {
    v.findings = f.slice(0, 8).map((item) => {
      if (typeof item === 'string') return { text: item.slice(0, 400), evidenceIds: citations(item) };
      if (item && typeof item === 'object') {
        const o = item as Record<string, unknown>;
        const ids = typeof o.evidenceIds === 'string' ? citations(o.evidenceIds) : Array.isArray(o.evidenceIds) ? o.evidenceIds.map(String).flatMap(citations) : citations(String(o.text ?? ''));
        return { ...o, text: typeof o.text === 'string' ? o.text.slice(0, 400) : String(o.text ?? ''), evidenceIds: ids };
      }
      return item;
    });
  }
  // Missing headline/summary: derive them from the model's own text (never invent content).
  const text = (x: unknown) => (typeof x === 'string' ? x.trim() : '');
  const findingTexts = Array.isArray(v.findings) ? (v.findings as { text?: unknown }[]).map((f) => text(f?.text)).filter(Boolean) : [];
  if (text(v.headline).length < 3) {
    const source = text(v.summary) || findingTexts[0] || '';
    const first = source.split(/(?<=[.!?])\s+/)[0] ?? '';
    if (first.length >= 3) v.headline = first.slice(0, 160);
  } else v.headline = text(v.headline).slice(0, 160);
  if (text(v.summary).length < 3) {
    const source = findingTexts.join(' ') || text(v.headline);
    if (source.length >= 3) v.summary = source.slice(0, 1200);
  } else v.summary = text(v.summary).slice(0, 1200);
  return v;
}

export const ROUTE_REQUEST = 'route_request';
export const routeRequestSchema = z.object({
  intent: z.enum(['INVENTORY_INSIGHT', 'REBALANCE', 'TRANSFER_PLANNING', 'EXCEPTION_INVESTIGATION', 'TRACEABILITY', 'TASK_EXECUTION', 'OPERATIONS_SUMMARY', 'UNSUPPORTED']),
  reason: z.string().max(300).describe('Why this specialist fits the request'),
});

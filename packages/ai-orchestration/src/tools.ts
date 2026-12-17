import { z } from 'zod';
import type { AgentIntent, EvidenceKind } from '@veyra/contracts';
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
    }
  | { ok: false; code: string; message: string };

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

export const ROUTE_REQUEST = 'route_request';
export const routeRequestSchema = z.object({
  intent: z.enum(['INVENTORY_INSIGHT', 'REBALANCE', 'TRANSFER_PLANNING', 'EXCEPTION_INVESTIGATION', 'OPERATIONS_SUMMARY', 'UNSUPPORTED']),
  reason: z.string().max(300).describe('Why this specialist fits the request'),
});

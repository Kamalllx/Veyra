import { Schema, model, Types } from 'mongoose';
import type { RequestContext } from './request-context.js';
import type { TxSession } from './uow.js';

export interface AuditDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  entityType: string;
  entityId: Types.ObjectId;
  entityLabel?: string;
  action: string;
  fromState?: string;
  toState?: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  actorChannel: string;
  requestId: string;
  correlationId: string;
  warehouseIds: string[];
  metadata?: Record<string, unknown>;
  at: Date;
}

const auditSchema = new Schema<AuditDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    entityType: { type: String, required: true },
    entityId: { type: Schema.Types.ObjectId, required: true },
    entityLabel: String,
    action: { type: String, required: true },
    fromState: String,
    toState: String,
    actorId: { type: String, required: true },
    actorName: { type: String, required: true },
    actorRole: { type: String, required: true },
    actorChannel: { type: String, required: true },
    requestId: { type: String, required: true },
    correlationId: { type: String, required: true },
    warehouseIds: { type: [String], default: [] },
    metadata: Schema.Types.Mixed,
    at: { type: Date, required: true },
  },
  { versionKey: false },
);
auditSchema.index({ orgId: 1, at: -1, _id: -1 });
auditSchema.index({ orgId: 1, entityId: 1, at: 1 });
auditSchema.index({ orgId: 1, actorId: 1, at: -1 });
auditSchema.index({ orgId: 1, warehouseIds: 1, at: -1 });
export const AuditEvent = model<AuditDoc>('AuditEvent', auditSchema, 'audit_events');

const SENSITIVE_KEYS = /password|token|secret|authorization|cookie/i;

/** Removes secrets from audit metadata; audit is application-append-only and must never hold credentials. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => redact(v, depth + 1));
  if (value && typeof value === 'object' && !(value instanceof Date) && !(value instanceof Types.ObjectId)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SENSITIVE_KEYS.test(k) ? '[REDACTED]' : redact(v, depth + 1),
      ]),
    );
  }
  if (typeof value === 'string' && value.length > 2000) return `${value.slice(0, 2000)}…`;
  return value;
}

export interface AuditInput {
  entityType: string;
  entityId: Types.ObjectId | string;
  entityLabel?: string | undefined;
  action: string;
  fromState?: string | undefined;
  toState?: string | undefined;
  warehouseIds?: string[] | undefined;
  metadata?: Record<string, unknown> | undefined;
}

/** Writes audit records in the caller's transaction so audit and state change commit together. */
export async function recordAudit(ctx: RequestContext, session: TxSession | null, entries: AuditInput[]): Promise<void> {
  if (entries.length === 0) return;
  const at = new Date();
  await AuditEvent.insertMany(
    entries.map((e) => ({
      orgId: new Types.ObjectId(ctx.actor.orgId),
      entityType: e.entityType,
      entityId: new Types.ObjectId(e.entityId.toString()),
      entityLabel: e.entityLabel,
      action: e.action,
      fromState: e.fromState,
      toState: e.toState,
      actorId: ctx.actor.userId,
      actorName: ctx.actor.name,
      actorRole: ctx.actor.role,
      actorChannel: ctx.actor.channel,
      requestId: ctx.requestId,
      correlationId: ctx.correlationId,
      warehouseIds: e.warehouseIds ?? [],
      metadata: e.metadata ? (redact(e.metadata) as Record<string, unknown>) : undefined,
      at,
    })),
    session ? { session } : {},
  );
}

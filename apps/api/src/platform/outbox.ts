import { randomUUID } from 'node:crypto';
import { Schema, model, Types } from 'mongoose';
import { EVENT_SCHEMA_VERSION, EVENT_TYPES, type EventEnvelope, type EventType } from '@veyra/contracts';
import type { RequestContext } from './request-context.js';
import type { TxSession } from './uow.js';

export type OutboxStatus = 'PENDING' | 'PUBLISHED' | 'PROCESSED' | 'DEAD';

export interface OutboxDoc {
  _id: Types.ObjectId;
  eventId: string;
  type: EventType;
  schemaVersion: number;
  orgId: Types.ObjectId;
  aggregateType: EventEnvelope['aggregateType'];
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: Date;
  correlationId: string;
  actorId: string;
  warehouseIds: string[];
  payload: Record<string, unknown>;
  status: OutboxStatus;
  attempts: number;
  leaseOwner?: string | null;
  leaseUntil?: Date | null;
  nextAttemptAt: Date;
  lastError?: string | null;
  publishedAt?: Date | null;
  processedAt?: Date | null;
}

const outboxSchema = new Schema<OutboxDoc>(
  {
    eventId: { type: String, required: true },
    type: { type: String, enum: EVENT_TYPES, required: true },
    schemaVersion: { type: Number, required: true },
    orgId: { type: Schema.Types.ObjectId, required: true },
    aggregateType: { type: String, required: true },
    aggregateId: { type: String, required: true },
    aggregateVersion: { type: Number, required: true },
    occurredAt: { type: Date, required: true },
    correlationId: { type: String, required: true },
    actorId: { type: String, required: true },
    warehouseIds: { type: [String], default: [] },
    payload: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['PENDING', 'PUBLISHED', 'PROCESSED', 'DEAD'], default: 'PENDING' },
    attempts: { type: Number, default: 0 },
    leaseOwner: { type: String, default: null },
    leaseUntil: { type: Date, default: null },
    nextAttemptAt: { type: Date, required: true },
    lastError: { type: String, default: null },
    publishedAt: { type: Date, default: null },
    processedAt: { type: Date, default: null },
  },
  { versionKey: false, minimize: false },
);
outboxSchema.index({ eventId: 1 }, { unique: true });
outboxSchema.index({ status: 1, nextAttemptAt: 1 });
outboxSchema.index({ orgId: 1, occurredAt: -1 });
outboxSchema.index({ aggregateId: 1, occurredAt: 1 });
export const OutboxEvent = model<OutboxDoc>('OutboxEvent', outboxSchema, 'outbox');

/** Consumer de-duplication marker: one row per (consumer, eventId), written with the effect. */
export interface ProcessedEventDoc {
  consumer: string;
  eventId: string;
  processedAt: Date;
}
const processedSchema = new Schema<ProcessedEventDoc>(
  {
    consumer: { type: String, required: true },
    eventId: { type: String, required: true },
    processedAt: { type: Date, required: true },
  },
  { versionKey: false },
);
processedSchema.index({ consumer: 1, eventId: 1 }, { unique: true });
processedSchema.index({ processedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 30 });
export const ProcessedEvent = model<ProcessedEventDoc>('ProcessedEvent', processedSchema, 'processed_events');

export interface DomainEventInput {
  type: EventType;
  aggregateType: EventEnvelope['aggregateType'];
  aggregateId: string;
  aggregateVersion: number;
  warehouseIds: string[];
  payload: Record<string, unknown>;
}

/**
 * Appends events to the transactional outbox. Must be called with the same session as the state
 * change: the event exists if and only if the change committed. Publication happens later, outside
 * the transaction, by the worker.
 */
export async function recordEvents(
  ctx: RequestContext,
  session: TxSession,
  events: DomainEventInput[],
): Promise<string[]> {
  if (events.length === 0) return [];
  const now = new Date();
  const docs = events.map((e) => ({
    eventId: randomUUID(),
    type: e.type,
    schemaVersion: EVENT_SCHEMA_VERSION,
    orgId: new Types.ObjectId(ctx.actor.orgId),
    aggregateType: e.aggregateType,
    aggregateId: e.aggregateId,
    aggregateVersion: e.aggregateVersion,
    occurredAt: now,
    correlationId: ctx.correlationId,
    actorId: ctx.actor.userId,
    warehouseIds: e.warehouseIds,
    payload: e.payload,
    status: 'PENDING' as const,
    attempts: 0,
    nextAttemptAt: now,
  }));
  await OutboxEvent.insertMany(docs, { session, ordered: true });
  return docs.map((d) => d.eventId);
}

export function toEnvelope(doc: OutboxDoc): EventEnvelope {
  return {
    eventId: doc.eventId,
    type: doc.type,
    schemaVersion: doc.schemaVersion,
    orgId: doc.orgId.toString(),
    aggregateType: doc.aggregateType,
    aggregateId: doc.aggregateId,
    aggregateVersion: doc.aggregateVersion,
    occurredAt: doc.occurredAt.toISOString(),
    correlationId: doc.correlationId,
    actorId: doc.actorId,
    warehouseIds: doc.warehouseIds,
    payload: doc.payload,
  };
}

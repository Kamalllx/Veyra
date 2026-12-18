import { Schema, model, Types } from 'mongoose';
import type { EventEnvelope, EventType } from '@veyra/contracts';
import { OutboxEvent, ProcessedEvent, toEnvelope, type OutboxDoc } from '../../platform/outbox.js';
import { runInTransaction, type TxSession } from '../../platform/uow.js';
import { isDuplicateKeyError, notFound } from '../../platform/errors.js';
import { logger } from '../../platform/logger.js';
import { metrics } from '../../platform/metrics.js';
import { Proposal } from '../intelligence/intelligence.models.js';
import { runRadarScan } from '../intelligence/radar.js';
import { Transfer } from '../transfer/transfer.models.js';

// ------------------------------------------------------------------ analytics read model

export interface MovementDailyDoc {
  orgId: Types.ObjectId;
  day: string;
  transfersCreated: number;
  transfersCompleted: number;
  adjustments: number;
  linesMoved: number;
  discrepancies: number;
  updatedAt: Date;
}
const movementDailySchema = new Schema<MovementDailyDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    day: { type: String, required: true },
    transfersCreated: { type: Number, default: 0 },
    transfersCompleted: { type: Number, default: 0 },
    adjustments: { type: Number, default: 0 },
    linesMoved: { type: Number, default: 0 },
    discrepancies: { type: Number, default: 0 },
    updatedAt: { type: Date, required: true },
  },
  { versionKey: false },
);
movementDailySchema.index({ orgId: 1, day: 1 }, { unique: true });
export const MovementDaily = model<MovementDailyDoc>('MovementDaily', movementDailySchema, 'analytics_movement_daily');

export interface ProjectionStateDoc {
  orgId: Types.ObjectId;
  name: string;
  lastEventAt: Date;
  lastProcessedAt: Date;
  eventsApplied: number;
}
const projectionStateSchema = new Schema<ProjectionStateDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    lastEventAt: { type: Date, required: true },
    lastProcessedAt: { type: Date, required: true },
    eventsApplied: { type: Number, default: 0 },
  },
  { versionKey: false },
);
projectionStateSchema.index({ orgId: 1, name: 1 }, { unique: true });
export const ProjectionState = model<ProjectionStateDoc>('ProjectionState', projectionStateSchema, 'analytics_projection_state');

// ------------------------------------------------------------------ consumer registry

export interface EventConsumer {
  name: string;
  handles: readonly EventType[];
  /**
   * 'transactional' consumers run inside a transaction together with their de-duplication
   * marker (exactly-once effect). 'idempotent' consumers recompute authoritative state, so a
   * duplicate run is harmless; their marker is written after success.
   */
  mode: 'transactional' | 'idempotent';
  handle: (event: EventEnvelope, session: TxSession | null) => Promise<void>;
}

const dayOf = (iso: string) => iso.slice(0, 10);

const analyticsProjection: EventConsumer = {
  name: 'analytics-projection',
  handles: ['TransferRequested', 'TransferCompleted', 'InventoryAdjusted', 'DiscrepancyDetected'],
  mode: 'transactional',
  async handle(event, session) {
    const inc: Record<string, number> = {};
    if (event.type === 'TransferRequested') inc.transfersCreated = 1;
    if (event.type === 'TransferCompleted') {
      inc.transfersCompleted = 1;
      inc.linesMoved = Array.isArray(event.payload.lines) ? event.payload.lines.length : 0;
    }
    if (event.type === 'InventoryAdjusted') inc.adjustments = 1;
    if (event.type === 'DiscrepancyDetected') inc.discrepancies = 1;
    const orgId = new Types.ObjectId(event.orgId);
    await MovementDaily.updateOne(
      { orgId, day: dayOf(event.occurredAt) },
      { $inc: inc, $set: { updatedAt: new Date() } },
      { upsert: true, session: session ?? undefined },
    );
    // Order-insensitive: keep the max event time seen, never move it backwards.
    await ProjectionState.updateOne(
      { orgId, name: 'movement-daily' },
      { $max: { lastEventAt: new Date(event.occurredAt) }, $set: { lastProcessedAt: new Date() }, $inc: { eventsApplied: 1 } },
      { upsert: true, session: session ?? undefined },
    );
  },
};

const proposalOutcomes: EventConsumer = {
  name: 'proposal-outcomes',
  handles: ['TransferCompleted', 'TransferCancelled', 'TransferRejected'],
  mode: 'transactional',
  async handle(event, session) {
    const proposalId = event.payload.proposalId;
    if (typeof proposalId !== 'string' || !Types.ObjectId.isValid(proposalId)) return;
    const field = event.type === 'TransferCompleted' ? 'outcome.transfersCompleted' : 'outcome.transfersCancelled';
    await Proposal.updateOne(
      { _id: new Types.ObjectId(proposalId) },
      { $inc: { [field]: 1 }, $set: { 'outcome.lastUpdatedAt': new Date() } },
      { session: session ?? undefined },
    );
  },
};

/** Re-evaluates shortage alerts for the materials an event touched. */
const shortageRadar: EventConsumer = {
  name: 'shortage-radar',
  handles: ['InventoryAdjusted', 'StockReserved', 'ReservationReleased', 'TransferCompleted', 'TransferApproved', 'TransferDispatched', 'StockPolicyChanged', 'PolicyUpdated'],
  mode: 'idempotent',
  async handle(event) {
    const materialIds = new Set<string>();
    const p = event.payload as Record<string, unknown>;
    if (typeof p.materialId === 'string') materialIds.add(p.materialId);
    if (Array.isArray(p.lines)) for (const l of p.lines as { materialId?: string }[]) if (l.materialId) materialIds.add(l.materialId);
    if (event.type === 'PolicyUpdated') {
      await runRadarScan(event.orgId, `event:${event.eventId}`);
      return;
    }
    if (event.type === 'TransferApproved' || event.type === 'TransferDispatched') {
      const t = await Transfer.findById(event.aggregateId).select({ materialIds: 1 }).lean();
      for (const m of t?.materialIds ?? []) materialIds.add(m.toString());
    }
    if (materialIds.size === 0) return;
    await runRadarScan(event.orgId, `event:${event.eventId}`, { materialIds: [...materialIds] });
  },
};

export const CONSUMERS: readonly EventConsumer[] = [analyticsProjection, proposalOutcomes, shortageRadar];

export interface ProcessResult {
  eventId: string;
  type: EventType;
  consumers: { name: string; outcome: 'applied' | 'duplicate' | 'skipped' }[];
}

/**
 * Applies every interested consumer to one event exactly once per consumer. The authoritative
 * event is loaded from the outbox by id — message bodies from the queue are never trusted.
 */
export async function processEvent(eventId: string): Promise<ProcessResult> {
  const doc = await OutboxEvent.findOne({ eventId }).lean<OutboxDoc>();
  if (!doc) throw notFound('Event');
  const event = toEnvelope(doc);
  const results: ProcessResult['consumers'] = [];
  for (const consumer of CONSUMERS) {
    if (!consumer.handles.includes(event.type)) continue;
    const already = await ProcessedEvent.exists({ consumer: consumer.name, eventId });
    if (already) {
      results.push({ name: consumer.name, outcome: 'duplicate' });
      metrics.increment('event_duplicates', { consumer: consumer.name });
      continue;
    }
    const started = Date.now();
    try {
      if (consumer.mode === 'transactional') {
        await runInTransaction(async (session) => {
          await ProcessedEvent.create([{ consumer: consumer.name, eventId, processedAt: new Date() }], { session });
          await consumer.handle(event, session);
        });
      } else {
        await consumer.handle(event, null);
        await ProcessedEvent.create({ consumer: consumer.name, eventId, processedAt: new Date() });
      }
      results.push({ name: consumer.name, outcome: 'applied' });
      metrics.observe('event_consumer_ms', Date.now() - started, { consumer: consumer.name });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        results.push({ name: consumer.name, outcome: 'duplicate' });
        continue;
      }
      metrics.increment('event_consumer_failures', { consumer: consumer.name });
      logger.error({ err, eventId, consumer: consumer.name }, 'Event consumer failed');
      throw err;
    }
  }
  return { eventId, type: event.type, consumers: results };
}

/**
 * Rebuilds the movement-daily read model for one organisation from the outbox (the event log),
 * then marks those events as applied for the projection consumer. Used after bulk/backdated data
 * loads (seeding) and as an operational recovery tool. Run while the worker is quiescent for the
 * organisation, otherwise events applied concurrently could be counted twice.
 */
export async function rebuildMovementProjection(orgId: string): Promise<{ days: number; events: number }> {
  const org = new Types.ObjectId(orgId);
  const types = analyticsProjection.handles;
  const events = await OutboxEvent.find({ orgId: org, type: { $in: types } }).select({ eventId: 1, type: 1, occurredAt: 1, payload: 1 }).lean<OutboxDoc[]>();
  const byDay = new Map<string, { transfersCreated: number; transfersCompleted: number; adjustments: number; linesMoved: number; discrepancies: number }>();
  let last = new Date(0);
  for (const e of events) {
    const day = new Date(e.occurredAt).toISOString().slice(0, 10);
    const d = byDay.get(day) ?? { transfersCreated: 0, transfersCompleted: 0, adjustments: 0, linesMoved: 0, discrepancies: 0 };
    if (e.type === 'TransferRequested') d.transfersCreated += 1;
    if (e.type === 'TransferCompleted') {
      d.transfersCompleted += 1;
      d.linesMoved += Array.isArray(e.payload.lines) ? e.payload.lines.length : 0;
    }
    if (e.type === 'InventoryAdjusted') d.adjustments += 1;
    if (e.type === 'DiscrepancyDetected') d.discrepancies += 1;
    byDay.set(day, d);
    if (e.occurredAt > last) last = new Date(e.occurredAt);
  }
  const now = new Date();
  await runInTransaction(async (session) => {
    await MovementDaily.deleteMany({ orgId: org }, { session });
    if (byDay.size) {
      await MovementDaily.insertMany([...byDay].map(([day, c]) => ({ orgId: org, day, ...c, updatedAt: now })), { session });
    }
    await ProjectionState.updateOne(
      { orgId: org, name: 'movement-daily' },
      { $set: { lastEventAt: last, lastProcessedAt: now, eventsApplied: events.length } },
      { upsert: true, session },
    );
  });
  const ops = events.map((e) => ({
    updateOne: { filter: { consumer: analyticsProjection.name, eventId: e.eventId }, update: { $setOnInsert: { processedAt: now } }, upsert: true },
  }));
  for (let i = 0; i < ops.length; i += 1000) await ProcessedEvent.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  return { days: byDay.size, events: events.length };
}

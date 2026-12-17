import { Types } from 'mongoose';
import type { EventEnvelope } from '@veyra/contracts';
import { OutboxEvent, toEnvelope, type OutboxDoc } from '../../platform/outbox.js';
import { metrics } from '../../platform/metrics.js';

export const MAX_ATTEMPTS = 8;

/** Exponential backoff with a cap: 2s, 4s, 8s … 10 min. */
export const backoffMs = (attempts: number) => Math.min(10 * 60_000, 1000 * 2 ** Math.max(1, attempts));

/**
 * Leases up to `limit` due events to one worker. Each claim is an atomic findOneAndUpdate, so two
 * workers never hold the same lease; an expired lease (crashed worker) becomes claimable again.
 */
export async function claimEvents(workerId: string, limit: number, leaseSeconds: number): Promise<EventEnvelope[]> {
  const claimed: EventEnvelope[] = [];
  for (let i = 0; i < limit; i++) {
    const now = new Date();
    const doc = await OutboxEvent.findOneAndUpdate(
      {
        status: 'PENDING',
        nextAttemptAt: { $lte: now },
        $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }],
      },
      { $set: { leaseOwner: workerId, leaseUntil: new Date(now.getTime() + leaseSeconds * 1000) }, $inc: { attempts: 1 } },
      { sort: { nextAttemptAt: 1, _id: 1 }, returnDocument: 'after' },
    ).lean<OutboxDoc>();
    if (!doc) break;
    claimed.push(toEnvelope(doc));
  }
  if (claimed.length) metrics.increment('outbox_claimed', undefined, claimed.length);
  return claimed;
}

export async function completeEvent(eventId: string, workerId: string, status: 'PUBLISHED' | 'PROCESSED'): Promise<boolean> {
  const now = new Date();
  const res = await OutboxEvent.updateOne(
    { eventId, leaseOwner: workerId },
    {
      $set: {
        status,
        leaseOwner: null,
        leaseUntil: null,
        lastError: null,
        ...(status === 'PUBLISHED' ? { publishedAt: now } : { processedAt: now }),
      },
    },
  );
  metrics.increment('outbox_completed', { status });
  return res.modifiedCount === 1;
}

export async function failEvent(eventId: string, workerId: string, error: string): Promise<'RETRY' | 'DEAD' | 'NOT_OWNER'> {
  const doc = await OutboxEvent.findOne({ eventId, leaseOwner: workerId }).lean<OutboxDoc>();
  if (!doc) return 'NOT_OWNER';
  const dead = doc.attempts >= MAX_ATTEMPTS;
  await OutboxEvent.updateOne(
    { eventId, leaseOwner: workerId },
    {
      $set: {
        status: dead ? 'DEAD' : 'PENDING',
        leaseOwner: null,
        leaseUntil: null,
        lastError: error.slice(0, 1000),
        nextAttemptAt: new Date(Date.now() + backoffMs(doc.attempts)),
      },
    },
  );
  metrics.increment(dead ? 'outbox_dead_lettered' : 'outbox_retries');
  return dead ? 'DEAD' : 'RETRY';
}

/** Manual recovery after fixing a root cause: dead-lettered events become pending again. */
export async function replayDeadEvents(filter: { orgId?: string; eventIds?: string[] }): Promise<number> {
  const query: Record<string, unknown> = { status: 'DEAD' };
  if (filter.eventIds?.length) query.eventId = { $in: filter.eventIds };
  if (filter.orgId) query.orgId = new Types.ObjectId(filter.orgId);
  const res = await OutboxEvent.updateMany(query, { $set: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), lastError: null } });
  metrics.increment('outbox_replayed', undefined, res.modifiedCount);
  return res.modifiedCount;
}

export async function outboxStats(orgId?: string) {
  const match = orgId ? { orgId: new Types.ObjectId(orgId) } : {};
  const [byStatus, oldestPending, recentDead] = await Promise.all([
    OutboxEvent.aggregate<{ _id: string; n: number }>([{ $match: match }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    OutboxEvent.findOne({ ...match, status: 'PENDING' }).sort({ occurredAt: 1 }).select({ occurredAt: 1 }).lean(),
    OutboxEvent.find({ ...match, status: 'DEAD' }).sort({ occurredAt: -1 }).limit(20).select({ eventId: 1, type: 1, aggregateId: 1, lastError: 1, attempts: 1, occurredAt: 1 }).lean(),
  ]);
  const counts = Object.fromEntries(byStatus.map((b) => [b._id, b.n]));
  return {
    counts: { PENDING: counts.PENDING ?? 0, PUBLISHED: counts.PUBLISHED ?? 0, PROCESSED: counts.PROCESSED ?? 0, DEAD: counts.DEAD ?? 0 },
    oldestPendingAgeSeconds: oldestPending ? Math.round((Date.now() - oldestPending.occurredAt.getTime()) / 1000) : 0,
    recentDead: recentDead.map((d) => ({ eventId: d.eventId, type: d.type, aggregateId: d.aggregateId, attempts: d.attempts, lastError: d.lastError, occurredAt: d.occurredAt.toISOString() })),
  };
}

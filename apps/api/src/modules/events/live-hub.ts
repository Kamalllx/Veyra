import type { mongo } from 'mongoose';

type ChangeStream = mongo.ChangeStream;
import type { LiveEventDto } from '@veyra/contracts';
import { OutboxEvent, type OutboxDoc } from '../../platform/outbox.js';
import { logger } from '../../platform/logger.js';
import { metrics } from '../../platform/metrics.js';

export interface LiveSubscriber {
  orgId: string;
  /** null = organisation-wide visibility (admin/auditor). */
  warehouseScope: readonly string[] | null;
  send: (event: LiveEventDto) => void;
}

/**
 * Fans out committed domain events to connected browsers as invalidation hints. The source is
 * the shared outbox collection (MongoDB change stream, or polling fallback), so every API replica
 * sees every event — no in-memory emitter is the sole source of truth. Clients always refetch
 * authoritative data via the REST API after a hint.
 */
export class LiveEventHub {
  private readonly subscribers = new Set<LiveSubscriber>();
  private stream: ChangeStream | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private lastPolledAt = new Date();
  private readonly recentIds: string[] = [];
  private readonly recentSet = new Set<string>();
  private stopped = false;

  constructor(private readonly mode: 'change-stream' | 'poll') {}

  start(): void {
    if (this.mode === 'change-stream') this.startChangeStream();
    else this.startPolling();
  }

  private startChangeStream(): void {
    try {
      this.stream = OutboxEvent.watch([{ $match: { operationType: 'insert' } }], { fullDocument: 'default' }) as unknown as ChangeStream;
      this.stream.on('change', (change: { fullDocument?: OutboxDoc }) => {
        if (change.fullDocument) this.dispatch(change.fullDocument);
      });
      this.stream.on('error', (err: unknown) => {
        logger.warn({ err }, 'Live change stream failed; falling back to polling');
        void this.stream?.close().catch(() => undefined);
        this.stream = null;
        if (!this.stopped) this.startPolling();
      });
      logger.info('Live events: MongoDB change stream on outbox');
    } catch (err) {
      logger.warn({ err }, 'Change streams unavailable; using polling');
      this.startPolling();
    }
  }

  private startPolling(): void {
    if (this.pollTimer) return;
    this.lastPolledAt = new Date(Date.now() - 5_000);
    this.pollTimer = setInterval(() => void this.poll(), 2_000);
    this.pollTimer.unref();
    logger.info('Live events: polling outbox every 2s');
  }

  private async poll(): Promise<void> {
    if (this.subscribers.size === 0) {
      this.lastPolledAt = new Date(Date.now() - 5_000);
      return;
    }
    try {
      // Look back a few seconds: commit order can differ from occurredAt order; ids are de-duplicated.
      const since = new Date(this.lastPolledAt.getTime() - 5_000);
      const docs = await OutboxEvent.find({ occurredAt: { $gte: since } }).sort({ occurredAt: 1 }).limit(500).lean<OutboxDoc[]>();
      this.lastPolledAt = new Date();
      for (const d of docs) this.dispatch(d);
    } catch (err) {
      logger.warn({ err }, 'Live event poll failed');
    }
  }

  private dispatch(doc: OutboxDoc): void {
    if (this.recentSet.has(doc.eventId)) return;
    this.recentSet.add(doc.eventId);
    this.recentIds.push(doc.eventId);
    if (this.recentIds.length > 2000) this.recentSet.delete(this.recentIds.shift()!);
    const orgId = doc.orgId.toString();
    const dto: LiveEventDto = {
      eventId: doc.eventId,
      type: doc.type,
      aggregateType: doc.aggregateType,
      aggregateId: doc.aggregateId,
      occurredAt: new Date(doc.occurredAt).toISOString(),
    };
    for (const s of this.subscribers) {
      if (s.orgId !== orgId) continue;
      const visible = s.warehouseScope === null || doc.warehouseIds.length === 0 || doc.warehouseIds.some((w) => s.warehouseScope!.includes(w));
      if (!visible) continue;
      try {
        s.send(dto);
        metrics.increment('live_events_sent');
      } catch {
        this.subscribers.delete(s);
      }
    }
  }

  subscribe(s: LiveSubscriber): () => void {
    this.subscribers.add(s);
    metrics.increment('live_connections_opened');
    return () => {
      this.subscribers.delete(s);
    };
  }

  get connectionCount(): number {
    return this.subscribers.size;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    await this.stream?.close().catch(() => undefined);
  }
}

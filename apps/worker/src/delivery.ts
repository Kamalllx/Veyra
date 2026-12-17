import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  SendMessageBatchCommand,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import type { Logger } from 'pino';
import type { InternalApi } from './internal-client.js';

export interface DeliveryStats {
  claimed: number;
  processed: number;
  published: number;
  failed: number;
  deadLettered: number;
  lastLoopAt: string | null;
  lastError: string | null;
}

export const newStats = (): DeliveryStats => ({ claimed: 0, processed: 0, published: 0, failed: 0, deadLettered: 0, lastLoopAt: null, lastError: null });

/**
 * Local delivery: claim leased outbox events and apply consumers directly through the internal
 * API. Used for local development and single-node deployments without SQS. Same consumers and
 * idempotency guarantees as the SQS path.
 */
export async function runLocalDeliveryOnce(api: InternalApi, workerId: string, batch: number, lease: number, stats: DeliveryStats, log: Logger): Promise<number> {
  const events = await api.claim(workerId, batch, lease);
  stats.claimed += events.length;
  for (const e of events) {
    try {
      await api.process(e.eventId);
      await api.complete(e.eventId, workerId, 'PROCESSED');
      stats.processed += 1;
    } catch (err) {
      stats.failed += 1;
      stats.lastError = (err as Error).message;
      const outcome = await api.fail(e.eventId, workerId, (err as Error).message).catch(() => 'NOT_OWNER' as const);
      if (outcome === 'DEAD') stats.deadLettered += 1;
      log.warn({ eventId: e.eventId, type: e.type, outcome, err: (err as Error).message }, 'Event processing failed');
    }
  }
  stats.lastLoopAt = new Date().toISOString();
  return events.length;
}

/**
 * SQS publisher: leased outbox events are sent to the queue after the producing transaction has
 * committed. A crash between send and acknowledgement can duplicate a message — consumers are
 * idempotent, so at-least-once delivery is safe.
 */
export async function runSqsPublishOnce(api: InternalApi, sqs: SQSClient, queueUrl: string, workerId: string, batch: number, lease: number, stats: DeliveryStats, log: Logger): Promise<number> {
  const events = await api.claim(workerId, Math.min(batch, 10), lease);
  stats.claimed += events.length;
  if (events.length === 0) return 0;
  const res = await sqs.send(
    new SendMessageBatchCommand({
      QueueUrl: queueUrl,
      Entries: events.map((e, i) => ({
        Id: String(i),
        // Only identifiers travel on the queue; consumers load the authoritative event by id.
        MessageBody: JSON.stringify({ eventId: e.eventId, type: e.type, orgId: e.orgId, schemaVersion: e.schemaVersion }),
        MessageAttributes: {
          eventType: { DataType: 'String', StringValue: e.type },
          correlationId: { DataType: 'String', StringValue: e.correlationId },
        },
      })),
    }),
  );
  const failedIds = new Set((res.Failed ?? []).map((f) => f.Id));
  for (const [i, e] of events.entries()) {
    if (failedIds.has(String(i))) {
      stats.failed += 1;
      const outcome = await api.fail(e.eventId, workerId, 'SQS SendMessageBatch entry failed');
      if (outcome === 'DEAD') stats.deadLettered += 1;
    } else {
      await api.complete(e.eventId, workerId, 'PUBLISHED');
      stats.published += 1;
    }
  }
  if (failedIds.size) log.warn({ failed: failedIds.size }, 'Some SQS publications failed; they will be retried');
  stats.lastLoopAt = new Date().toISOString();
  return events.length;
}

/**
 * SQS consumer: long-polls, applies consumers via the internal API, deletes only on success.
 * Failures become visible again after the visibility timeout; the queue's redrive policy moves
 * repeatedly failing messages to the dead-letter queue.
 */
export async function runSqsConsumeOnce(api: InternalApi, sqs: SQSClient, queueUrl: string, stats: DeliveryStats, log: Logger, signal?: AbortSignal): Promise<number> {
  const res = await sqs.send(
    new ReceiveMessageCommand({ QueueUrl: queueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 20, VisibilityTimeout: 60, MessageAttributeNames: ['All'] }),
    { abortSignal: signal },
  );
  const messages = res.Messages ?? [];
  for (const m of messages) {
    let eventId: string | undefined;
    try {
      eventId = (JSON.parse(m.Body ?? '{}') as { eventId?: string }).eventId;
      if (!eventId || !/^[0-9a-f-]{36}$/i.test(eventId)) throw new Error('Malformed message body');
      await api.process(eventId);
      await sqs.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: m.ReceiptHandle! }));
      stats.processed += 1;
    } catch (err) {
      stats.failed += 1;
      stats.lastError = (err as Error).message;
      log.warn({ eventId, receiveCount: m.Attributes?.ApproximateReceiveCount, err: (err as Error).message }, 'SQS message processing failed; will be retried or dead-lettered');
    }
  }
  stats.lastLoopAt = new Date().toISOString();
  return messages.length;
}

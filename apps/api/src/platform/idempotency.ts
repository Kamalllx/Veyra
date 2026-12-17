import { createHash } from 'node:crypto';
import { Schema, model, Types } from 'mongoose';
import { AppError, isDuplicateKeyError } from './errors.js';
import type { RequestContext } from './request-context.js';
import { runInTransaction, type TxSession } from './uow.js';
import { metrics } from './metrics.js';

export interface IdempotencyDoc {
  orgId: Types.ObjectId;
  actorId: string;
  operation: string;
  key: string;
  payloadHash: string;
  response: unknown;
  createdAt: Date;
  expiresAt: Date;
}

const schema = new Schema<IdempotencyDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    actorId: { type: String, required: true },
    operation: { type: String, required: true },
    key: { type: String, required: true },
    payloadHash: { type: String, required: true },
    response: { type: Schema.Types.Mixed },
    createdAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false, minimize: false },
);
schema.index({ orgId: 1, actorId: 1, operation: 1, key: 1 }, { unique: true });
// Records outlive any realistic client retry window. Business constraints (state CAS, unique
// movement keys) continue to prevent double effects after expiry.
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const IdempotencyRecord = model<IdempotencyDoc>('IdempotencyRecord', schema, 'idempotency_keys');

const RETENTION_MS = 48 * 60 * 60 * 1000;

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export const hashPayload = (payload: unknown) => createHash('sha256').update(stableStringify(payload)).digest('hex');

export interface IdempotentResult<T> {
  result: T;
  replayed: boolean;
}

/**
 * Executes a state-changing command at most once per (actor, operation, key).
 * - Same key + same payload → the originally committed response is returned (replayed=true).
 * - Same key + different payload → 409 IDEMPOTENCY_KEY_REUSED.
 * - The idempotency record is inserted inside the command's own transaction, so a record exists
 *   if and only if the command's effects committed. Concurrent duplicates collide on the unique
 *   index; the loser re-reads the winner's committed response.
 */
export async function executeIdempotent<T>(
  ctx: RequestContext,
  operation: string,
  payload: unknown,
  work: (session: TxSession) => Promise<T>,
  opts: { required: boolean } = { required: true },
): Promise<IdempotentResult<T>> {
  const key = ctx.idempotencyKey;
  if (!key) {
    if (opts.required) {
      throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required for this operation');
    }
    return { result: await runInTransaction(work), replayed: false };
  }
  const payloadHash = hashPayload({ operation, payload });
  const filter = { orgId: new Types.ObjectId(ctx.actor.orgId), actorId: ctx.actor.userId, operation, key };

  const replay = (doc: Pick<IdempotencyDoc, 'payloadHash' | 'response'>): IdempotentResult<T> => {
    if (doc.payloadHash !== payloadHash) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used with a different request payload',
      );
    }
    metrics.increment('idempotent_replays', { operation });
    return { result: doc.response as T, replayed: true };
  };

  const prior = await IdempotencyRecord.findOne(filter).lean();
  if (prior) return replay(prior);

  try {
    const outcome = await runInTransaction(async (session) => {
      const existing = await IdempotencyRecord.findOne(filter).session(session).lean();
      if (existing) return { kind: 'replay' as const, doc: existing };
      const result = await work(session);
      const now = new Date();
      await IdempotencyRecord.create(
        [
          {
            ...filter,
            payloadHash,
            response: JSON.parse(JSON.stringify(result ?? null)) as unknown,
            createdAt: now,
            expiresAt: new Date(now.getTime() + RETENTION_MS),
          },
        ],
        { session },
      );
      return { kind: 'fresh' as const, result };
    });
    return outcome.kind === 'replay' ? replay(outcome.doc) : { result: outcome.result, replayed: false };
  } catch (err) {
    if (isDuplicateKeyError(err) && err.keyPattern && 'key' in err.keyPattern) {
      const winner = await IdempotencyRecord.findOne(filter).lean();
      if (winner) return replay(winner);
    }
    throw err;
  }
}

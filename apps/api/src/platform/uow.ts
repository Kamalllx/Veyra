import mongoose, { type ClientSession } from 'mongoose';
import { metrics } from './metrics.js';

export type TxSession = ClientSession;

/** Concurrent creation of the same inventory position: the loser retries and finds the winner's row. */
function isPositionCreationRace(err: unknown): boolean {
  const e = err as { code?: number; keyPattern?: Record<string, unknown> };
  return e?.code === 11000 && !!e.keyPattern && 'lotKey' in e.keyPattern && 'warehouseId' in e.keyPattern;
}

const MAX_POSITION_RACE_RETRIES = 3;

/**
 * Unit of Work: runs `work` inside a single MongoDB multi-document transaction with snapshot
 * reads and majority writes. The driver retries the callback on TransientTransactionError
 * (e.g. write conflicts from concurrent reservations) and on unknown commit results, so `work`
 * MUST be side-effect free outside the database: no network calls, no SQS publishes, no emails.
 * External effects are expressed as outbox events written inside the same transaction.
 *
 * Operations within one session run sequentially — never Promise.all on a transaction session.
 */
export async function runInTransaction<T>(work: (session: TxSession) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const session = await mongoose.startSession();
    let callbacks = 0;
    try {
      let result: T | undefined;
      await session.withTransaction(
        async () => {
          callbacks += 1;
          if (callbacks > 1) metrics.increment('transaction_retries');
          result = await work(session);
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
          maxCommitTimeMS: 10_000,
        },
      );
      return result as T;
    } catch (err) {
      if (isPositionCreationRace(err) && attempt < MAX_POSITION_RACE_RETRIES) {
        metrics.increment('transaction_retries', { reason: 'position_race' });
        continue;
      }
      metrics.increment('transaction_aborts');
      throw err;
    } finally {
      await session.endSession();
    }
  }
}

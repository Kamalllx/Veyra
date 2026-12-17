import mongoose from 'mongoose';
import { logger } from './logger.js';

mongoose.set('strictQuery', true);
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
// Query-operator injection is prevented at the boundary: every input is parsed by a Zod schema
// into primitives, and a middleware rejects any body/query key that starts with `$` or has `.`.

export async function connectDatabase(uri: string): Promise<typeof mongoose> {
  const conn = await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 50,
    retryWrites: true,
    w: 'majority',
  });
  logger.info({ db: conn.connection.name }, 'MongoDB connected');
  return conn;
}

/**
 * Collections must exist before multi-document transactions write to them on older servers,
 * and indexes encode business invariants (unique SKU, unique balance per warehouse/material/lot,
 * unique movement key...). Run explicitly at startup and in tests rather than via autoIndex.
 */
export async function ensureSchema(): Promise<void> {
  for (const model of Object.values(mongoose.models)) {
    await model.createCollection().catch((err: unknown) => {
      if ((err as { codeName?: string }).codeName !== 'NamespaceExists') throw err;
    });
    await model.createIndexes();
  }
}

export async function isDatabaseReady(): Promise<boolean> {
  if (mongoose.connection.readyState !== 1) return false;
  try {
    await mongoose.connection.db!.admin().command({ ping: 1 });
    return true;
  } catch {
    return false;
  }
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
}

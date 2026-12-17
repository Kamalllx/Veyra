import mongoose from 'mongoose';
import { loadConfig } from '../config.js';
import { connectDatabase, ensureSchema } from '../platform/db.js';
import { createLogger, setLogger } from '../platform/logger.js';
import { seedDemo } from './seed.js';

/**
 * Seeds the synthetic demo organisation.
 *   pnpm seed            — fails if the demo org already exists
 *   pnpm seed -- --reset — drops the whole database first (refused in production unless SEED_ALLOW_RESET=true)
 * Demo password: SEED_DEMO_PASSWORD (default documented in the README; rotate after any public review).
 */
async function main(): Promise<void> {
  const config = loadConfig();
  setLogger(createLogger('warn'));
  const reset = process.argv.includes('--reset');
  if (reset && config.NODE_ENV === 'production' && process.env.SEED_ALLOW_RESET !== 'true') {
    throw new Error('Refusing to reset a production database. Set SEED_ALLOW_RESET=true to override deliberately.');
  }
  await connectDatabase(config.MONGODB_URI);
  if (reset) {
    await mongoose.connection.dropDatabase();
    console.log('Database dropped.');
  }
  await ensureSchema();
  const started = Date.now();
  const summary = await seedDemo({
    password: process.env.SEED_DEMO_PASSWORD ?? 'Veyra@Demo2026',
    historyTransfers: Number(process.env.SEED_HISTORY_TRANSFERS ?? 140),
    log: (m) => console.log(`  • ${m}`),
  });
  console.log(`\nSeed complete in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log(JSON.stringify(summary, null, 2));
  await mongoose.disconnect();
}

main().catch(async (err: unknown) => {
  console.error((err as Error).message);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});

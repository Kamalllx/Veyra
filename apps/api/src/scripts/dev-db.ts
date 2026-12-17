import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

/**
 * Local MongoDB replica set without Docker (transactions need a replica set).
 * Data persists in ./.dev-mongo between runs. Prefer `docker compose up mongo` when Docker is available.
 */
async function main(): Promise<void> {
  const dbPath = resolve(process.cwd(), '../../.dev-mongo');
  mkdirSync(dbPath, { recursive: true });
  const port = Number(process.env.DEV_MONGO_PORT ?? 27018);
  const rs = await MongoMemoryReplSet.create({
    replSet: { name: 'rs0', count: 1, storageEngine: 'wiredTiger' },
    instanceOpts: [{ port, dbPath, storageEngine: 'wiredTiger' }],
  });
  await rs.waitUntilRunning();
  console.log(`MongoDB replica set ready: mongodb://127.0.0.1:${port}/veyra?replicaSet=rs0&directConnection=true`);
  console.log(`Data directory: ${dbPath}  (Ctrl+C to stop)`);
  const stop = async () => {
    await rs.stop({ doCleanup: false });
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
}

void main();

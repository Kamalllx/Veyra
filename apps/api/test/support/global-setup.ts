import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    mongoUri: string;
  }
}

/**
 * Integration tests run against a real single-node MongoDB replica set (transactions require one).
 * Set TEST_MONGODB_URI to reuse an external replica set (e.g. the docker-compose one) instead.
 */
export default async function setup(project: TestProject) {
  if (process.env.TEST_MONGODB_URI) {
    project.provide('mongoUri', process.env.TEST_MONGODB_URI);
    return;
  }
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  await replSet.waitUntilRunning();
  project.provide('mongoUri', replSet.getUri());
  return async () => {
    await replSet.stop();
  };
}

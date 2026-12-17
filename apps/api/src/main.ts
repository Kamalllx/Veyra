import type { Server } from 'node:http';
import { loadConfig } from './config.js';
import { createLogger, logger, setLogger } from './platform/logger.js';
import { connectDatabase, disconnectDatabase, ensureSchema } from './platform/db.js';
import { metrics } from './platform/metrics.js';
import { buildRuntime } from './runtime.js';

async function main(): Promise<void> {
  const config = loadConfig();
  setLogger(createLogger(config.LOG_LEVEL, config.NODE_ENV === 'development' && process.stdout.isTTY));
  await connectDatabase(config.MONGODB_URI);
  await ensureSchema();

  const runtime = await buildRuntime(config);
  const servers: Server[] = [];
  servers.push(
    runtime.publicApp.listen(config.PORT, () => logger.info({ port: config.PORT }, 'Veyra API listening')),
  );
  servers.push(
    runtime.internalApp.listen(config.INTERNAL_PORT, () =>
      logger.info({ port: config.INTERNAL_PORT }, 'Internal service API listening (not routed publicly)'),
    ),
  );

  const metricsTimer = setInterval(() => {
    logger.info({ metrics: metrics.snapshot() }, 'metrics');
  }, 60_000);
  metricsTimer.unref();

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');
    await runtime.stop();
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    await disconnectDatabase();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'API failed to start');
  process.exit(1);
});

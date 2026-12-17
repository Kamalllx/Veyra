import { createServer } from 'node:http';
import pino from 'pino';
import { SQSClient } from '@aws-sdk/client-sqs';
import { loadWorkerConfig } from './config.js';
import { HttpInternalApi } from './internal-client.js';
import { newStats, runLocalDeliveryOnce, runSqsConsumeOnce, runSqsPublishOnce } from './delivery.js';

const config = loadWorkerConfig();
const log = pino({ level: config.LOG_LEVEL, base: { service: 'veyra-worker', workerId: config.WORKER_ID }, timestamp: pino.stdTimeFunctions.isoTime });
const api = new HttpInternalApi(config.API_INTERNAL_URL, config.INTERNAL_SERVICE_TOKEN);
const stats = newStats();
const scheduled = { radarScans: 0, maintenanceRuns: 0, lastRadarAt: null as string | null, lastMaintenanceAt: null as string | null };
const controller = new AbortController();
let stopping = false;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    controller.signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

/** Runs `fn` repeatedly; backs off exponentially (max 30 s) while the API is unreachable. */
async function loop(name: string, fn: () => Promise<number>, idleMs: number): Promise<void> {
  let failures = 0;
  while (!stopping) {
    try {
      const n = await fn();
      failures = 0;
      if (n === 0) await sleep(idleMs);
    } catch (err) {
      failures += 1;
      stats.lastError = (err as Error).message;
      const wait = Math.min(30_000, 500 * 2 ** failures);
      log.warn({ loop: name, failures, waitMs: wait, err: (err as Error).message }, 'Worker loop error; backing off');
      await sleep(wait);
    }
  }
}

async function every(name: string, intervalMs: number, fn: () => Promise<void>): Promise<void> {
  await sleep(Math.floor(Math.random() * 5_000)); // jitter so replicas do not align
  while (!stopping) {
    const started = Date.now();
    try {
      await fn();
    } catch (err) {
      log.warn({ job: name, err: (err as Error).message }, 'Scheduled job failed');
    }
    await sleep(Math.max(1_000, intervalMs - (Date.now() - started)));
  }
}

const health = createServer((req, res) => {
  if (req.url === '/health') {
    const lastLoop = stats.lastLoopAt ? Date.now() - Date.parse(stats.lastLoopAt) : null;
    const healthy = !stopping && (lastLoop === null || lastLoop < 120_000);
    res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: healthy ? 'ok' : 'stale', mode: config.EVENT_DELIVERY, stats, scheduled }));
    return;
  }
  res.writeHead(404).end();
});

async function main(): Promise<void> {
  health.listen(config.HEALTH_PORT, () => log.info({ port: config.HEALTH_PORT }, 'Worker health endpoint listening'));
  log.info({ mode: config.EVENT_DELIVERY, api: config.API_INTERNAL_URL }, 'Veyra worker starting');
  const loops: Promise<void>[] = [];
  if (config.EVENT_DELIVERY === 'sqs') {
    const sqs = new SQSClient({ region: config.AWS_REGION });
    loops.push(loop('publish', () => runSqsPublishOnce(api, sqs, config.SQS_QUEUE_URL!, config.WORKER_ID, config.BATCH_SIZE, config.LEASE_SECONDS, stats, log), config.POLL_INTERVAL_MS));
    loops.push(loop('consume', () => runSqsConsumeOnce(api, sqs, config.SQS_QUEUE_URL!, stats, log, controller.signal), 0));
  } else {
    loops.push(loop('deliver', () => runLocalDeliveryOnce(api, config.WORKER_ID, config.BATCH_SIZE, config.LEASE_SECONDS, stats, log), config.POLL_INTERVAL_MS));
  }
  loops.push(
    every('radar-scan', config.RADAR_SCAN_INTERVAL_MS, async () => {
      await api.radarScan();
      scheduled.radarScans += 1;
      scheduled.lastRadarAt = new Date().toISOString();
    }),
  );
  loops.push(
    every('maintenance', config.MAINTENANCE_INTERVAL_MS, async () => {
      const r = await api.maintenance();
      scheduled.maintenanceRuns += 1;
      scheduled.lastMaintenanceAt = new Date().toISOString();
      if (Object.values(r).some((n) => n > 0)) log.info({ maintenance: r }, 'Maintenance applied');
    }),
  );
  const metricsTimer = setInterval(() => log.info({ stats, scheduled }, 'worker metrics'), 60_000);
  metricsTimer.unref();
  await Promise.all(loops);
}

const shutdown = (signal: string) => {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, 'Worker shutting down; finishing in-flight work');
  controller.abort();
  health.close();
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    log.fatal({ err }, 'Worker crashed');
    process.exit(1);
  });

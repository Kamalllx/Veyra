import { hostname } from 'node:os';
import { z } from 'zod';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    API_INTERNAL_URL: z.url().default('http://127.0.0.1:4001'),
    INTERNAL_SERVICE_TOKEN: z.string().min(24).default('dev-internal-token-change-me-please'),
    EVENT_DELIVERY: z.enum(['local', 'sqs']).default('local'),
    AWS_REGION: z.string().default('ap-south-1'),
    SQS_QUEUE_URL: z.string().optional(),
    SQS_DLQ_URL: z.string().optional(),
    WORKER_ID: z.string().default(`${hostname()}-${process.pid}`),
    POLL_INTERVAL_MS: z.coerce.number().int().min(100).default(1000),
    BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
    LEASE_SECONDS: z.coerce.number().int().min(5).max(600).default(60),
    RADAR_SCAN_INTERVAL_MS: z.coerce.number().int().min(10_000).default(5 * 60_000),
    MAINTENANCE_INTERVAL_MS: z.coerce.number().int().min(5_000).default(60_000),
    HEALTH_PORT: z.coerce.number().int().default(4002),
  })
  .superRefine((v, ctx) => {
    if (v.EVENT_DELIVERY === 'sqs' && !v.SQS_QUEUE_URL) ctx.addIssue({ code: 'custom', path: ['SQS_QUEUE_URL'], message: 'Required when EVENT_DELIVERY=sqs' });
    if (v.NODE_ENV === 'production' && v.INTERNAL_SERVICE_TOKEN.startsWith('dev-')) {
      ctx.addIssue({ code: 'custom', path: ['INTERNAL_SERVICE_TOKEN'], message: 'Set a strong token in production' });
    }
  });

export type WorkerConfig = z.infer<typeof schema>;

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid worker configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return parsed.data;
}

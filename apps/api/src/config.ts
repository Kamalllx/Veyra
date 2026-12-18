import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  /** Private listener for worker → API calls. Never routed by the public load balancer. */
  INTERNAL_PORT: z.coerce.number().int().default(4001),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27018/veyra?replicaSet=rs0&directConnection=true'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  COOKIE_SECURE: bool.default(false),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(72).default(12),
  /** Comma-separated origins permitted for state-changing requests (same-origin deployments need one). */
  ALLOWED_ORIGINS: z.string().default('http://localhost:3000'),
  INTERNAL_SERVICE_TOKEN: z.string().min(24).default('dev-internal-token-change-me-please'),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(10).default(600),

  /** bedrock, groq (OpenAI-compatible API), ollama (local development inference) or disabled. */
  AI_PROVIDER: z.enum(['bedrock', 'groq', 'ollama', 'disabled']).default('bedrock'),
  AWS_REGION: z.string().default('ap-south-1'),
  BEDROCK_REGION: z.string().optional(),
  BEDROCK_MODEL_ID: z.string().default('global.anthropic.claude-haiku-4-5-20251001-v1:0'),
  BEDROCK_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(25_000),
  AI_RUNS_PER_MINUTE: z.coerce.number().int().min(1).default(10),
  /**
   * Demo deployments only: lets the sign-in page offer one-click evaluator access by publishing the
   * seeded demo accounts and their shared password. Never enable for real data.
   */
  PUBLIC_DEMO_ACCESS: bool.default(false),
  SEED_DEMO_PASSWORD: z.string().min(8).default('Veyra@Demo2026'),
  GROQ_API_KEY: z.string().optional(),
  GROQ_BASE_URL: z.url().default('https://api.groq.com/openai/v1'),
  GROQ_MODEL: z.string().default('openai/gpt-oss-120b'),
  /** Free-tier limits are per model: route with a small model, fall back across models when throttled. */
  GROQ_ROUTING_MODEL: z.string().default('openai/gpt-oss-20b'),
  GROQ_FALLBACK_MODELS: z.string().default('openai/gpt-oss-20b,qwen/qwen3.8-27b'),
  /** Free-tier per-request input cap is ~7–8k tokens per model; plan below it. */
  GROQ_MAX_INPUT_TOKENS: z.coerce.number().int().min(2000).max(1_000_000).default(5600),
  GROQ_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120_000).default(45_000),
  OLLAMA_BASE_URL: z.url().default('http://127.0.0.1:11434'),
  OLLAMA_MODEL: z.string().default('qwen3.5:9b'),
  OLLAMA_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600_000).default(120_000),
  OLLAMA_NUM_CTX: z.coerce.number().int().min(2048).max(131_072).default(16_384),

  EVENT_DELIVERY: z.enum(['local', 'sqs']).default('local'),
  LIVE_EVENTS: z.enum(['change-stream', 'poll']).default('change-stream'),
});

export type AppConfig = z.infer<typeof envSchema> & { allowedOrigins: string[] };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  const cfg = parsed.data;
  if (cfg.NODE_ENV === 'production') {
    if (cfg.INTERNAL_SERVICE_TOKEN.startsWith('dev-')) {
      throw new Error('INTERNAL_SERVICE_TOKEN must be set to a strong secret in production');
    }
  }
  return {
    ...cfg,
    allowedOrigins: cfg.ALLOWED_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
  };
}

import type { Express } from 'express';
import type { ModelProvider } from '@veyra/ai-orchestration';
import type { AppConfig } from './config.js';
import { createApp } from './app.js';
import { intelligenceRoutes } from './modules/intelligence/intelligence.routes.js';
import { analyticsRoutes, dashboard } from './modules/analytics/analytics.module.js';
import { createInternalApp, eventRoutes } from './modules/events/events.routes.js';
import { LiveEventHub } from './modules/events/live-hub.js';
import { OllamaProvider, OpenAICompatibleProvider } from '@veyra/ai-orchestration';
import { AiService, createBedrockProvider } from './modules/ai/ai.module.js';

export interface Runtime {
  publicApp: Express;
  internalApp: Express;
  ai: AiService;
  hub: LiveEventHub | null;
  stop: () => Promise<void>;
}

export interface RuntimeOverrides {
  /** Inject a provider (tests use the deterministic ScriptedProvider); null disables AI. */
  provider?: ModelProvider | null;
  inlineAi?: boolean;
  liveEvents?: boolean;
}

function createProvider(config: AppConfig): ModelProvider | null {
  switch (config.AI_PROVIDER) {
    case 'bedrock':
      return createBedrockProvider({ region: config.BEDROCK_REGION ?? config.AWS_REGION, modelId: config.BEDROCK_MODEL_ID, timeoutMs: config.BEDROCK_TIMEOUT_MS });
    case 'groq':
      if (!config.GROQ_API_KEY) return null; // reported as "not configured"; deterministic features keep working
      return new OpenAICompatibleProvider({
        name: 'groq',
        baseUrl: config.GROQ_BASE_URL,
        apiKey: config.GROQ_API_KEY,
        model: config.GROQ_MODEL,
        routingModel: config.GROQ_ROUTING_MODEL || undefined,
        fallbackModels: config.GROQ_FALLBACK_MODELS.split(',').map((m) => m.trim()).filter(Boolean),
        timeoutMs: config.GROQ_TIMEOUT_MS,
        reasoningEffort: 'low',
        maxInputTokens: config.GROQ_MAX_INPUT_TOKENS,
      });
    case 'ollama':
      return new OllamaProvider({ baseUrl: config.OLLAMA_BASE_URL, model: config.OLLAMA_MODEL, timeoutMs: config.OLLAMA_TIMEOUT_MS, numCtx: config.OLLAMA_NUM_CTX });
    case 'disabled':
      return null;
  }
}

/** Composition root: builds every bounded context and its adapters from configuration. */
export async function buildRuntime(config: AppConfig, overrides: RuntimeOverrides = {}): Promise<Runtime> {
  const provider: ModelProvider | null = overrides.provider !== undefined ? overrides.provider : createProvider(config);
  const ai = new AiService({
    provider,
    providerName: provider ? (provider.name === 'scripted' ? 'bedrock' : provider.name) : 'disabled',
    region:
      provider?.name === 'ollama'
        ? `local (${config.OLLAMA_BASE_URL})`
        : provider?.name === 'groq'
          ? `api (${new URL(config.GROQ_BASE_URL).host})`
          : provider
            ? (config.BEDROCK_REGION ?? config.AWS_REGION)
            : null,
    runsPerMinute: config.AI_RUNS_PER_MINUTE,
    dashboard: (ctx) => dashboard(ctx, 30),
    inline: overrides.inlineAi ?? false,
    // Local models are slow; free-tier hosted models may wait on rate limits between calls.
    minRunTimeoutSeconds: provider?.name === 'ollama' ? 240 : provider?.name === 'groq' ? 150 : 0,
  });
  // Load the local model into memory now so the first copilot run is not spent on a cold start.
  if (provider?.name === 'ollama') void ai.checkProvider();
  const hub = overrides.liveEvents === false ? null : new LiveEventHub(config.LIVE_EVENTS);
  hub?.start();

  const { app } = createApp({
    config,
    features: (orgId) => ai.features(config.EVENT_DELIVERY, orgId),
    modules: [intelligenceRoutes, analyticsRoutes, (api) => eventRoutes(api, hub), (api) => ai.routes(api)],
  });
  const internalApp = createInternalApp(config.INTERNAL_SERVICE_TOKEN, {
    maintenance: async () => ({ abandonedAgentRuns: await ai.sweepStuckRuns(), expiredActionDrafts: await ai.expireActionDrafts() }),
  });
  return {
    publicApp: app,
    internalApp,
    ai,
    hub,
    stop: async () => {
      await hub?.stop();
      await ai.drain();
    },
  };
}

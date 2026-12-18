import type { Express } from 'express';
import type { ModelProvider } from '@veyra/ai-orchestration';
import type { AppConfig } from './config.js';
import { createApp } from './app.js';
import { intelligenceRoutes } from './modules/intelligence/intelligence.routes.js';
import { analyticsRoutes, dashboard } from './modules/analytics/analytics.module.js';
import { createInternalApp, eventRoutes } from './modules/events/events.routes.js';
import { LiveEventHub } from './modules/events/live-hub.js';
import { OllamaProvider } from '@veyra/ai-orchestration';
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

/** Composition root: builds every bounded context and its adapters from configuration. */
export async function buildRuntime(config: AppConfig, overrides: RuntimeOverrides = {}): Promise<Runtime> {
  const provider =
    overrides.provider !== undefined
      ? overrides.provider
      : config.AI_PROVIDER === 'bedrock'
        ? createBedrockProvider({ region: config.BEDROCK_REGION ?? config.AWS_REGION, modelId: config.BEDROCK_MODEL_ID, timeoutMs: config.BEDROCK_TIMEOUT_MS })
        : config.AI_PROVIDER === 'ollama'
          ? new OllamaProvider({ baseUrl: config.OLLAMA_BASE_URL, model: config.OLLAMA_MODEL, timeoutMs: config.OLLAMA_TIMEOUT_MS, numCtx: config.OLLAMA_NUM_CTX })
          : null;
  const ai = new AiService({
    provider,
    providerName: provider ? (provider.name === 'ollama' ? 'ollama' : 'bedrock') : 'disabled',
    region: provider?.name === 'ollama' ? `local (${config.OLLAMA_BASE_URL})` : provider ? (config.BEDROCK_REGION ?? config.AWS_REGION) : null,
    runsPerMinute: config.AI_RUNS_PER_MINUTE,
    dashboard: (ctx) => dashboard(ctx, 30),
    inline: overrides.inlineAi ?? false,
    minRunTimeoutSeconds: provider?.name === 'ollama' ? 240 : 0,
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

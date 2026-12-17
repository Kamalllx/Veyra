import express, { type Express } from 'express';
import type { FeatureFlags } from '@veyra/contracts';
import type { AppConfig } from './config.js';
import { createApp } from './app.js';

export interface Runtime {
  publicApp: Express;
  internalApp: Express;
  stop: () => Promise<void>;
}

export async function buildRuntime(config: AppConfig): Promise<Runtime> {
  const features = async (): Promise<FeatureFlags> => ({
    aiEnabled: false,
    aiProvider: 'disabled',
    aiConfigured: false,
    aiModelId: null,
    eventDelivery: config.EVENT_DELIVERY,
  });
  const { app } = createApp({ config, features });
  const internalApp = express();
  return { publicApp: app, internalApp, stop: async () => {} };
}

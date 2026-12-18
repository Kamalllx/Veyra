import { z } from 'zod';
import type { Role } from './common';

export const loginInputSchema = z.object({
  email: z
    .email()
    .max(254)
    .transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginInputSchema>;

export interface SessionUser {
  id: string;
  orgId: string;
  email: string;
  name: string;
  role: Role;
  warehouseIds: string[];
}

export interface FeatureFlags {
  aiEnabled: boolean;
  aiProvider: 'bedrock' | 'groq' | 'ollama' | 'scripted' | 'disabled';
  aiConfigured: boolean;
  aiModelId: string | null;
  eventDelivery: 'local' | 'sqs';
}

export interface MeResponse {
  user: SessionUser;
  csrfToken: string;
  features: FeatureFlags;
}

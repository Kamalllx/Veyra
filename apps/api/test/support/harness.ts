import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import type { Express } from 'express';
import { inject } from 'vitest';
import type { HandlingCapability, Role, Uom } from '@veyra/contracts';
import { loadConfig } from '../../src/config.js';
import { createApp } from '../../src/app.js';
import { buildRuntime, type Runtime, type RuntimeOverrides } from '../../src/runtime.js';
import { ensureSchema } from '../../src/platform/db.js';
import { Org, User } from '../../src/modules/identity/identity.models.js';
import { Warehouse, RouteLane } from '../../src/modules/warehouse/warehouse.models.js';
import { Material } from '../../src/modules/catalog/material.models.js';
import { hashPassword } from '../../src/modules/identity/identity.module.js';
import { invalidatePolicyCache } from '../../src/modules/policy/policy.module.js';

export const PASSWORD = 'Test-Passw0rd-123';

export interface Fixture {
  orgId: string;
  warehouses: { blr: string; pnq: string; maa: string; del: string };
  materials: { bearing: string; steel: string; solvent: string };
  users: Record<'admin' | 'blrManager' | 'pnqManager' | 'pnqOperator' | 'maaManager' | 'auditor', { id: string; email: string }>;
}

export function dbUri(base: string, dbName: string): string {
  const url = new URL(base);
  url.pathname = `/${dbName}`;
  return url.toString();
}

export async function connectTestDb(): Promise<string> {
  const dbName = `veyra_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  await mongoose.connect(dbUri(inject('mongoUri'), dbName));
  await ensureSchema();
  invalidatePolicyCache();
  return dbName;
}

export async function seedFixture(): Promise<Fixture> {
  const org = await Org.create({ name: 'Test Org', slug: `test-${randomUUID().slice(0, 6)}` });
  const orgId = org._id;
  const wh = async (code: string, name: string, city: string, capabilities: HandlingCapability[] = []) =>
    (
      await Warehouse.create({
        orgId,
        code,
        name,
        type: 'REGIONAL',
        address: { line1: '', city, state: 'KA', country: 'India' },
        capabilities,
        status: 'ACTIVE',
        version: 0,
      })
    )._id.toString();
  const blr = await wh('BLR-01', 'Bengaluru Central', 'Bengaluru', ['HAZMAT']);
  const pnq = await wh('PNQ-01', 'Pune Plant Store', 'Pune');
  const maa = await wh('MAA-01', 'Chennai Hub', 'Chennai', ['HAZMAT']);
  const del = await wh('DEL-01', 'Delhi Depot', 'Delhi');
  const mat = async (sku: string, uom: Uom, scale: number, extra: Record<string, unknown> = {}) =>
    (
      await Material.create({
        orgId,
        sku,
        name: `${sku} material`,
        category: 'Bearings',
        uom,
        scale,
        trackingMode: 'NONE',
        defaultSafetyStock: 0,
        defaultTargetStock: 0,
        freightFactorBp: 10_000,
        active: true,
        version: 0,
        ...extra,
      })
    )._id.toString();
  const bearing = await mat('BRG-6205', 'PCS', 0);
  const steel = await mat('STL-COIL-2MM', 'KG', 3, { trackingMode: 'LOT', category: 'Raw Steel' });
  const solvent = await mat('CHM-SOLV-01', 'L', 3, { handlingRequirements: ['HAZMAT'], category: 'Chemicals' });
  for (const [s, d, cost, hours] of [
    [blr, pnq, 800, 48],
    [maa, pnq, 1200, 72],
    [blr, maa, 600, 24],
    [maa, blr, 600, 24],
  ] as const) {
    await RouteLane.create({ orgId, sourceWarehouseId: s, destinationWarehouseId: d, costPerUnitPaise: cost, leadTimeHours: hours, capabilities: ['HAZMAT'], active: true, version: 0 });
  }
  const passwordHash = await hashPassword(PASSWORD);
  const user = async (key: string, role: Role, warehouseIds: string[]) => {
    const email = `${key.toLowerCase()}@test.veyra`;
    const u = await User.create({ orgId, email, name: key, role, warehouseIds: warehouseIds.map((w) => new Types.ObjectId(w)), passwordHash, active: true, version: 0 });
    return { id: u._id.toString(), email };
  };
  return {
    orgId: orgId.toString(),
    warehouses: { blr, pnq, maa, del },
    materials: { bearing, steel, solvent },
    users: {
      admin: await user('Admin', 'ADMIN', []),
      blrManager: await user('BlrManager', 'WAREHOUSE_MANAGER', [blr]),
      pnqManager: await user('PnqManager', 'WAREHOUSE_MANAGER', [pnq]),
      pnqOperator: await user('PnqOperator', 'OPERATOR', [pnq]),
      maaManager: await user('MaaManager', 'WAREHOUSE_MANAGER', [maa]),
      auditor: await user('Auditor', 'AUDITOR', []),
    },
  };
}

export const testConfig = () =>
  loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    RATE_LIMIT_PER_MINUTE: '100000',
    AI_RUNS_PER_MINUTE: '1000',
    ALLOWED_ORIGINS: 'http://localhost:3000',
    AI_PROVIDER: 'disabled',
  } as NodeJS.ProcessEnv);

/** Full application (all bounded contexts) with AI disabled unless a provider is injected. */
export async function buildTestRuntime(overrides: RuntimeOverrides = {}): Promise<Runtime> {
  return buildRuntime(testConfig(), { provider: null, inlineAi: true, liveEvents: false, ...overrides });
}

export function buildTestApp(): Express {
  const { app } = createApp({
    config: testConfig(),
    features: async () => ({ aiEnabled: false, aiProvider: 'disabled', aiConfigured: false, aiModelId: null, eventDelivery: 'local' }),
  });
  return app;
}

export interface Client {
  get: (url: string) => request.Test;
  post: (url: string, body?: unknown, opts?: { idempotencyKey?: string | null }) => request.Test;
  put: (url: string, body?: unknown) => request.Test;
  patch: (url: string, body?: unknown) => request.Test;
  csrf: string;
  agent: ReturnType<typeof request.agent>;
}

export async function login(app: Express, email: string): Promise<Client> {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  const csrf = res.body.csrfToken as string;
  return {
    csrf,
    agent,
    get: (url) => agent.get(url),
    post: (url, body, opts) => {
      const r = agent.post(url).set('X-CSRF-Token', csrf);
      const key = opts?.idempotencyKey === undefined ? randomUUID() : opts.idempotencyKey;
      if (key) r.set('Idempotency-Key', key);
      return r.send((body ?? {}) as object);
    },
    put: (url, body) => agent.put(url).set('X-CSRF-Token', csrf).send((body ?? {}) as object),
    patch: (url, body) => agent.patch(url).set('X-CSRF-Token', csrf).send((body ?? {}) as object),
  };
}

export async function closeTestDb(): Promise<void> {
  await mongoose.connection.dropDatabase().catch(() => undefined);
  await mongoose.disconnect();
}

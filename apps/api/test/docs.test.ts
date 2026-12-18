import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { Types } from 'mongoose';
import { buildTestRuntime, closeTestDb, connectTestDb, seedFixture, testConfig } from './support/harness.js';
import { buildRuntime } from '../src/runtime.js';
import { User } from '../src/modules/identity/identity.models.js';
import { hashPassword } from '../src/modules/identity/identity.module.js';

let app: Express;

beforeAll(async () => {
  await connectTestDb();
  app = (await buildTestRuntime({ provider: null })).publicApp;
});

afterAll(async () => {
  await closeTestDb();
});

describe('API reference', () => {
  it('serves Swagger UI at /api/docs without a trailing-slash redirect (it loops behind the web proxy)', async () => {
    const page = await request(app).get('/api/docs');
    expect(page.status).toBe(200);
    expect(page.headers['content-type']).toMatch(/html/);
    expect(page.text).toContain('src="/api/docs/swagger-ui-bundle.js"');
    expect(page.text).not.toContain('src="./');
  });

  it('serves the assets and the generated init script from absolute paths', async () => {
    expect((await request(app).get('/api/docs/swagger-ui.css')).status).toBe(200);
    const init = await request(app).get('/api/docs/swagger-ui-init.js');
    expect(init.status).toBe(200);
    expect(init.text).toContain('/api/v1/transfers');
  });
});

describe('evaluator demo access', () => {
  it('is off unless PUBLIC_DEMO_ACCESS is enabled', async () => {
    const res = await request(app).get('/api/v1/auth/demo-access');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false, accounts: [] });
    expect(JSON.stringify(res.body)).not.toContain('password');
  });

  it('publishes the seeded demo accounts and shared password when enabled, and those credentials sign in', async () => {
    const fx = await seedFixture();
    const orgId = new Types.ObjectId(fx.orgId);
    await User.create({ orgId, email: 'auditor@veyra.demo', name: 'Demo Auditor', role: 'AUDITOR', warehouseIds: [], passwordHash: await hashPassword('Demo-Passw0rd-1'), active: true, version: 0 });
    await User.create({ orgId, email: 'pune.manager@veyra.demo', name: 'Demo Pune', role: 'WAREHOUSE_MANAGER', warehouseIds: [new Types.ObjectId(fx.warehouses.pnq)], passwordHash: await hashPassword('Demo-Passw0rd-1'), active: true, version: 0 });
    const cfg = { ...testConfig(), PUBLIC_DEMO_ACCESS: true, SEED_DEMO_PASSWORD: 'Demo-Passw0rd-1' };
    const demoApp = (await buildRuntime(cfg, { provider: null, inlineAi: true, liveEvents: false })).publicApp;
    const res = await request(demoApp).get('/api/v1/auth/demo-access');
    expect(res.body.enabled).toBe(true);
    expect(res.body.password).toBe('Demo-Passw0rd-1');
    expect(res.body.accounts.map((a: { email: string }) => a.email)).toEqual(['pune.manager@veyra.demo', 'auditor@veyra.demo']);
    expect(res.body.accounts[0]).toMatchObject({ role: 'WAREHOUSE_MANAGER', scope: 'PNQ-01' });
    const login = await request(demoApp).post('/api/v1/auth/login').set('Origin', 'http://localhost:3000').send({ email: 'pune.manager@veyra.demo', password: res.body.password });
    expect(login.status).toBe(200);
  });
});

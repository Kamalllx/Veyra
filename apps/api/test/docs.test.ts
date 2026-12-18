import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import { buildTestRuntime, closeTestDb, connectTestDb } from './support/harness.js';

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

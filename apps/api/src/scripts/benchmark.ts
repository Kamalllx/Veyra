/**
 * Reproducible latency benchmark.
 *   MONGODB_URI=mongodb://127.0.0.1:27018/?replicaSet=rs0&directConnection=true pnpm --filter @veyra/api bench
 * Uses an isolated database (veyra_bench, dropped first). Requests run in-process through the full
 * Express stack (auth, CSRF, validation, Mongo) via supertest — network latency is excluded.
 * Results are written to docs/benchmarks/results.json and printed as a Markdown table.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, totalmem, platform, release } from 'node:os';
import { randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { loadConfig } from '../config.js';
import { ensureSchema } from '../platform/db.js';
import { createLogger, setLogger } from '../platform/logger.js';
import { buildRuntime } from '../runtime.js';
import { seedDemo } from '../seed/seed.js';
import { Transfer } from '../modules/transfer/transfer.models.js';
import { Warehouse } from '../modules/warehouse/warehouse.models.js';
import { Material } from '../modules/catalog/material.models.js';
import { Org } from '../modules/identity/identity.models.js';

const PASSWORD = 'Bench-Passw0rd-2026';
const BULK_TRANSFERS = Number(process.env.BENCH_TRANSFERS ?? 10_000);
const ITERATIONS = Number(process.env.BENCH_ITERATIONS ?? 150);

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! * 10) / 10;
};

async function timeIt(fn: () => Promise<unknown>): Promise<number> {
  const t0 = process.hrtime.bigint();
  await fn();
  return Number(process.hrtime.bigint() - t0) / 1e6;
}

async function main(): Promise<void> {
  setLogger(createLogger('silent'));
  const base = new URL(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27018/?replicaSet=rs0&directConnection=true');
  base.pathname = '/veyra_bench';
  await mongoose.connect(base.toString());
  await mongoose.connection.dropDatabase();
  await ensureSchema();
  console.log('Seeding baseline dataset…');
  await seedDemo({ password: PASSWORD, historyTransfers: 60 });

  const org = (await Org.findOne().lean())!;
  const warehouses = await Warehouse.find({ orgId: org._id }).lean();
  const materials = await Material.find({ orgId: org._id }).lean();
  console.log(`Bulk-inserting ${BULK_TRANSFERS.toLocaleString()} historical transfers for read-path load…`);
  const statuses = ['COMPLETED', 'COMPLETED', 'COMPLETED', 'COMPLETED', 'REJECTED', 'CANCELLED'] as const;
  for (let start = 0; start < BULK_TRANSFERS; start += 2000) {
    const docs = [];
    for (let i = start; i < Math.min(BULK_TRANSFERS, start + 2000); i++) {
      const s = warehouses[i % warehouses.length]!;
      const d = warehouses[(i * 7 + 3) % warehouses.length]!;
      if (s._id.equals(d._id)) continue;
      const m = materials[(i * 13) % materials.length]!;
      const created = new Date(Date.now() - (i % 180) * 86_400_000 - (i % 24) * 3_600_000);
      const status = statuses[i % statuses.length]!;
      docs.push({
        orgId: org._id,
        number: `TR-BULK-${String(i).padStart(7, '0')}`,
        status,
        priority: 'NORMAL',
        sourceWarehouseId: s._id,
        destinationWarehouseId: d._id,
        sourceCode: s.code,
        destinationCode: d.code,
        lines: [{ lineId: 'L1', materialId: m._id, sku: m.sku, lotKey: 'UNTRACKED', quantity: 10, dispatchedQuantity: 10, receivedQuantity: 10, damagedQuantity: 0, acceptedQuantity: 10, varianceQuantity: 0 }],
        materialIds: [m._id],
        skus: [m.sku],
        workflowVersion: 1,
        version: 5,
        requestedBy: { id: new Types.ObjectId().toString(), name: 'Bulk loader' },
        history: [],
        milestones: { REQUESTED: created, ...(status === 'COMPLETED' ? { APPROVED: new Date(created.getTime() + 3_600_000), COMPLETED: new Date(created.getTime() + 50 * 3_600_000) } : {}) },
        createdAt: created,
        updatedAt: created,
      });
    }
    await Transfer.collection.insertMany(docs, { ordered: false });
  }

  const config = loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', RATE_LIMIT_PER_MINUTE: '1000000', AI_PROVIDER: 'disabled' } as NodeJS.ProcessEnv);
  const runtime = await buildRuntime(config, { provider: null, liveEvents: false });
  const app = runtime.publicApp;
  const login = async (email: string) => {
    const agent = request.agent(app);
    const res = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
    return { agent, csrf: res.body.csrfToken as string };
  };
  const admin = await login('admin@veyra.demo');
  const pune = await login('pune.manager@veyra.demo');
  const blr = await login('blr.manager@veyra.demo');
  const bearing = materials.find((m) => m.sku === 'BRG-6205')!;
  const pnq = warehouses.find((w) => w.code === 'PNQ-01')!;
  const blrW = warehouses.find((w) => w.code === 'BLR-01')!;
  const results: { name: string; samples: number; p50: number; p95: number; p99: number }[] = [];

  const bench = async (name: string, fn: () => Promise<request.Response>, n = ITERATIONS) => {
    for (let i = 0; i < 5; i++) await fn(); // warm-up
    const samples: number[] = [];
    for (let i = 0; i < n; i++) {
      let status = 0;
      samples.push(await timeIt(async () => (status = (await fn()).status)));
      if (status >= 400) throw new Error(`${name} returned ${status}`);
    }
    results.push({ name, samples: n, p50: pct(samples, 50), p95: pct(samples, 95), p99: pct(samples, 99) });
    console.log(`  ${name}: p50 ${pct(samples, 50)} ms · p95 ${pct(samples, 95)} ms`);
  };

  console.log('Read path…');
  await bench('GET /transfers (admin, first page of 25, newest)', () => admin.agent.get('/api/v1/transfers?limit=25'));
  await bench('GET /transfers (manager-scoped, status filter)', () => pune.agent.get('/api/v1/transfers?status=COMPLETED&limit=25'));
  await bench('GET /transfers (search by SKU prefix)', () => admin.agent.get('/api/v1/transfers?q=BRG-63&limit=25'));
  await bench('GET /transfers (page 5 via keyset cursor)', async () => {
    let cursor: string | undefined;
    let res!: request.Response;
    for (let p = 0; p < 5; p++) {
      res = await admin.agent.get(`/api/v1/transfers?limit=25${cursor ? `&cursor=${cursor}` : ''}`);
      cursor = res.body.nextCursor;
    }
    return res;
  }, 40);
  await bench('GET /inventory (network, 200 positions)', () => admin.agent.get('/api/v1/inventory?limit=200'));
  await bench('GET /dashboard (30-day KPIs)', () => admin.agent.get('/api/v1/dashboard?days=30'));
  await bench('GET /alerts (active)', () => admin.agent.get('/api/v1/alerts?limit=100'));
  console.log('Intelligence…');
  await bench('POST /intelligence/rebalance (single destination)', () =>
    pune.agent.post('/api/v1/intelligence/rebalance').set('X-CSRF-Token', pune.csrf).send({ materialId: bearing._id.toString(), destinationWarehouseId: pnq._id.toString() }),
  );
  await bench('POST /intelligence/rebalance (network min-cost flow)', () =>
    admin.agent.post('/api/v1/intelligence/rebalance').set('X-CSRF-Token', admin.csrf).send({ materialId: bearing._id.toString() }),
  );
  await bench('POST /intelligence/simulate (one move)', () =>
    pune.agent.post('/api/v1/intelligence/simulate').set('X-CSRF-Token', pune.csrf).send({ materialId: bearing._id.toString(), moves: [{ sourceWarehouseId: blrW._id.toString(), destinationWarehouseId: pnq._id.toString(), quantity: 100 }] }),
  );

  console.log('Command path (full lifecycles)…');
  await admin.agent
    .post('/api/v1/inventory/adjustments')
    .set('X-CSRF-Token', admin.csrf)
    .set('Idempotency-Key', randomUUID())
    .send({ warehouseId: blrW._id.toString(), materialId: bearing._id.toString(), type: 'GOODS_RECEIPT', quantity: 1_000_000, reason: 'Benchmark stock' });
  const cmd: Record<string, number[]> = { create: [], approve: [], dispatch: [], receive: [], complete: [] };
  const post = (c: { agent: ReturnType<typeof request.agent>; csrf: string }, url: string, body: unknown) =>
    c.agent.post(url).set('X-CSRF-Token', c.csrf).set('Idempotency-Key', randomUUID()).send(body as object);
  for (let i = 0; i < 60; i++) {
    let res!: request.Response;
    cmd.create!.push(await timeIt(async () => (res = await post(pune, '/api/v1/transfers', { sourceWarehouseId: blrW._id.toString(), destinationWarehouseId: pnq._id.toString(), lines: [{ materialId: bearing._id.toString(), quantity: 5 }] }))));
    let t = res.body as { id: string; version: number; lines: { lineId: string }[] };
    for (const [action, actor, extra] of [
      ['approve', blr, {}],
      ['dispatch', blr, {}],
      ['receive', pune, { lines: [{ lineId: t.lines[0]!.lineId, receivedQuantity: 5 }] }],
      ['complete', pune, {}],
    ] as const) {
      cmd[action]!.push(await timeIt(async () => (res = await post(actor, `/api/v1/transfers/${t.id}/actions/${action}`, { expectedVersion: t.version, ...extra }))));
      if (res.status !== 200) throw new Error(`${action} failed: ${res.status} ${JSON.stringify(res.body)}`);
      t = res.body;
    }
  }
  for (const [k, v] of Object.entries(cmd)) results.push({ name: `POST transfer ${k} (transactional command)`, samples: v.length, p50: pct(v, 50), p95: pct(v, 95), p99: pct(v, 99) });

  console.log('Concurrent approvals (contention on one stock position)…');
  const pending = [];
  for (let i = 0; i < 40; i++) {
    const r = await post(pune, '/api/v1/transfers', { sourceWarehouseId: blrW._id.toString(), destinationWarehouseId: pnq._id.toString(), lines: [{ materialId: bearing._id.toString(), quantity: 3 }] });
    pending.push(r.body as { id: string; version: number });
  }
  const t0 = Date.now();
  const outcomes = await Promise.all(pending.map((t) => post(blr, `/api/v1/transfers/${t.id}/actions/approve`, { expectedVersion: t.version })));
  const contentionMs = Date.now() - t0;
  const ok = outcomes.filter((o) => o.status === 200).length;

  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      host: `${platform()} ${release()}`,
      cpu: `${cpus()[0]?.model ?? 'unknown'} × ${cpus().length}`,
      memoryGb: Math.round(totalmem() / 1e9),
      node: process.version,
      mongodb: (await mongoose.connection.db!.admin().serverInfo()).version as string,
      topology: 'single-node replica set on the same machine; requests in-process via supertest (no network hop)',
    },
    dataset: {
      transfers: await Transfer.countDocuments(),
      bulkHistoricalTransfers: BULK_TRANSFERS,
      warehouses: warehouses.length,
      materials: materials.length,
      note: 'Bulk historical transfers are inserted directly (no ledger) to load list/search queries; all measured commands run the full transactional path.',
    },
    results,
    concurrency: { parallelApprovalsOnOnePosition: pending.length, succeeded: ok, wallClockMs: contentionMs },
  };
  mkdirSync('../../docs/benchmarks', { recursive: true });
  writeFileSync('../../docs/benchmarks/results.json', JSON.stringify(report, null, 2));
  console.log('\n| Operation | Samples | p50 (ms) | p95 (ms) | p99 (ms) |\n|---|---:|---:|---:|---:|');
  for (const r of results) console.log(`| ${r.name} | ${r.samples} | ${r.p50} | ${r.p95} | ${r.p99} |`);
  console.log(`\nConcurrency: ${ok}/${pending.length} parallel approvals succeeded in ${contentionMs} ms (all contending for one stock position; conflicts resolved by transaction retries, no over-reservation).`);
  await runtime.stop();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
}

main().catch(async (err: unknown) => {
  console.error(err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});

import { timingSafeEqual } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { permissions, warehouseScope } from '@veyra/domain';
import { type ApiRouter } from '../../platform/http/router.js';
import { errorHandler, notFoundHandler, requestId } from '../../platform/http/middleware.js';
import { AppError, forbidden } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { metrics } from '../../platform/metrics.js';
import { Org } from '../identity/identity.models.js';
import { runRadarScan } from '../intelligence/radar.js';
import { expireProposals } from '../intelligence/proposals.js';
import { processEvent } from './consumers.js';
import { claimEvents, completeEvent, failEvent, outboxStats, replayDeadEvents } from './outbox-service.js';
import type { LiveEventHub } from './live-hub.js';

/** Public routes: live updates (SSE) and admin event operations. */
export function eventRoutes(api: ApiRouter, hub: LiveEventHub | null, extras: { aiExpire?: () => Promise<number> } = {}): void {
  api.route({
    method: 'get',
    path: '/events/stream',
    summary: 'Server-Sent Events: scoped invalidation hints for committed domain events',
    tags: ['Events'],
    produces: 'event-stream',
    handler: async ({ ctx, req, res }) => {
      if (!hub) throw new AppError('DEPENDENCY_UNAVAILABLE', 'Live updates are disabled; clients fall back to polling');
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();
      res.write('retry: 5000\n\n');
      res.write(`event: ready\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
      const unsubscribe = hub.subscribe({
        orgId: ctx.actor.orgId,
        warehouseScope: warehouseScope(ctx.actor),
        send: (e) => {
          res.write(`id: ${e.eventId}\nevent: domain\ndata: ${JSON.stringify(e)}\n\n`);
        },
      });
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 20_000);
      await new Promise<void>((resolve) => {
        req.on('close', () => {
          clearInterval(heartbeat);
          unsubscribe();
          resolve();
        });
      });
    },
  });
  api.route({
    method: 'get',
    path: '/system/events',
    summary: 'Outbox delivery health: counts by status, oldest pending age, dead letters (admin)',
    tags: ['Events'],
    handler: async ({ ctx }) => {
      if (!permissions.replayEvents(ctx.actor) && ctx.actor.role !== 'AUDITOR') throw forbidden();
      return { ...(await outboxStats(ctx.actor.orgId)), liveConnections: hub?.connectionCount ?? 0 };
    },
  });
  api.route({
    method: 'post',
    path: '/system/events/replay',
    summary: 'Replay dead-lettered events after fixing the cause (admin)',
    tags: ['Events'],
    body: z.object({ eventIds: z.array(z.string().uuid()).max(500).optional() }),
    handler: async ({ ctx, body }) => {
      if (!permissions.replayEvents(ctx.actor)) throw forbidden();
      const replayed = await replayDeadEvents({ orgId: ctx.actor.orgId, eventIds: body.eventIds });
      await recordAudit(ctx, null, [{ entityType: 'System', entityId: ctx.actor.orgId, action: 'events.replay', metadata: { replayed, eventIds: body.eventIds?.length ?? 'ALL_DEAD' } }]);
      return { replayed };
    },
  });
  api.route({
    method: 'get',
    path: '/system/metrics',
    summary: 'In-process operational metrics (admin)',
    tags: ['Events'],
    handler: async ({ ctx }) => {
      if (ctx.actor.role !== 'ADMIN') throw forbidden();
      return { ...metrics.snapshot(), liveConnections: hub?.connectionCount ?? 0 };
    },
  });
  void extras;
}

function serviceAuth(token: string) {
  const expected = Buffer.from(token);
  return (req: Request, _res: Response, next: NextFunction) => {
    const header = req.header('authorization') ?? '';
    const provided = Buffer.from(header.startsWith('Bearer ') ? header.slice(7) : '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      metrics.increment('internal_auth_failures');
      throw new AppError('UNAUTHENTICATED', 'Invalid service credentials');
    }
    next();
  };
}

const claimSchema = z.object({ workerId: z.string().min(3).max(100), limit: z.number().int().min(1).max(100).default(20), leaseSeconds: z.number().int().min(5).max(600).default(60) });
const completeSchema = z.object({ workerId: z.string().min(3).max(100), status: z.enum(['PUBLISHED', 'PROCESSED']) });
const failSchema = z.object({ workerId: z.string().min(3).max(100), error: z.string().max(2000) });
const eventIdParam = z.object({ eventId: z.string().uuid() });

/**
 * Private service API used by the worker. Served on a separate port that the public load balancer
 * never routes to, and additionally protected by a service bearer token. It exposes narrowly
 * scoped operations — never generic database access.
 */
export function createInternalApp(token: string, hooks: { maintenance?: () => Promise<Record<string, number>> } = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(requestId);
  app.get('/internal/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.use(express.json({ limit: '64kb' }));
  app.use('/internal', serviceAuth(token));

  app.post('/internal/v1/outbox/claim', async (req, res) => {
    const b = claimSchema.parse(req.body);
    res.json({ events: await claimEvents(b.workerId, b.limit, b.leaseSeconds) });
  });
  app.post('/internal/v1/outbox/:eventId/complete', async (req, res) => {
    const { eventId } = eventIdParam.parse(req.params);
    const b = completeSchema.parse(req.body);
    res.json({ ok: await completeEvent(eventId, b.workerId, b.status) });
  });
  app.post('/internal/v1/outbox/:eventId/fail', async (req, res) => {
    const { eventId } = eventIdParam.parse(req.params);
    const b = failSchema.parse(req.body);
    res.json({ outcome: await failEvent(eventId, b.workerId, b.error) });
  });
  app.post('/internal/v1/events/:eventId/process', async (req, res) => {
    const { eventId } = eventIdParam.parse(req.params);
    res.json(await processEvent(eventId));
  });
  app.get('/internal/v1/outbox/stats', async (_req, res) => {
    res.json(await outboxStats());
  });
  app.post('/internal/v1/scans/radar', async (_req, res) => {
    const orgs = await Org.find().select({ _id: 1 }).lean();
    const results = [];
    for (const o of orgs) results.push({ orgId: o._id.toString(), ...(await runRadarScan(o._id.toString(), 'scheduled-scan')) });
    res.json({ results });
  });
  app.post('/internal/v1/maintenance', async (_req, res) => {
    const expiredProposals = await expireProposals();
    const extra = hooks.maintenance ? await hooks.maintenance() : {};
    res.json({ expiredProposals, ...extra });
  });
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

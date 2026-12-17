import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import type { RequestContext } from '../request-context.js';
import { AppError } from '../errors.js';
import { requireSession, requireCsrf } from './auth-middleware.js';

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

export interface HandlerArgs<B, Q, P> {
  ctx: RequestContext;
  body: B;
  query: Q;
  params: P;
  req: Request;
  res: Response;
}

export interface RouteSpec<B extends z.ZodType | undefined, Q extends z.ZodType | undefined, P extends z.ZodType | undefined> {
  method: Method;
  path: string;
  summary: string;
  description?: string;
  tags: string[];
  /** 'public' routes skip session auth (login, health). Defaults to 'session'. */
  auth?: 'session' | 'public';
  body?: B;
  query?: Q;
  params?: P;
  idempotency?: 'required' | 'optional';
  successStatus?: number;
  /** Additional middleware such as rate limiters, run after authentication. */
  middleware?: RequestHandler[];
  produces?: 'json' | 'csv' | 'event-stream';
  handler: (
    args: HandlerArgs<
      B extends z.ZodType ? z.output<B> : undefined,
      Q extends z.ZodType ? z.output<Q> : undefined,
      P extends z.ZodType ? z.output<P> : undefined
    >,
  ) => Promise<unknown>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyRouteSpec = RouteSpec<any, any, any>;

export const idParams = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid identifier') });

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;

export function getContext(req: Request): RequestContext {
  const ctx = (req as Request & { ctx?: RequestContext }).ctx;
  if (!ctx) throw new AppError('UNAUTHENTICATED', 'Authentication required');
  return ctx;
}

/** Collects route specs so the same definitions drive Express routing and the OpenAPI document. */
export class ApiRouter {
  readonly router = Router();
  readonly specs: { prefix: string; spec: AnyRouteSpec }[] = [];

  constructor(readonly prefix: string) {}

  route<B extends z.ZodType | undefined, Q extends z.ZodType | undefined, P extends z.ZodType | undefined>(
    spec: RouteSpec<B, Q, P>,
  ): this {
    this.specs.push({ prefix: this.prefix, spec: spec as AnyRouteSpec });
    const chain: RequestHandler[] = [];
    if ((spec.auth ?? 'session') === 'session') {
      chain.push(requireSession);
      if (spec.method !== 'get') chain.push(requireCsrf);
    }
    chain.push(...(spec.middleware ?? []));
    chain.push(async (req, res) => {
      const body = spec.body ? spec.body.parse(req.body ?? {}) : undefined;
      const query = spec.query ? spec.query.parse(req.query ?? {}) : undefined;
      const params = spec.params ? spec.params.parse(req.params ?? {}) : undefined;
      const ctx = (req as Request & { ctx?: RequestContext }).ctx as RequestContext;
      if (ctx && spec.idempotency) {
        const key = req.header('idempotency-key');
        if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
          throw new AppError('VALIDATION_FAILED', 'Idempotency-Key must be 8–128 URL-safe characters');
        }
        if (!key && spec.idempotency === 'required') {
          throw new AppError('IDEMPOTENCY_KEY_REQUIRED', 'An Idempotency-Key header is required for this operation');
        }
        ctx.idempotencyKey = key;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = await spec.handler({ ctx, body, query, params, req, res } as any);
      if (res.headersSent || res.writableEnded) return;
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(spec.successStatus ?? 200).json(result ?? { ok: true });
    });
    this.router[spec.method](spec.path, ...chain);
    return this;
  }
}

export function markReplay(res: Response, replayed: boolean): void {
  if (replayed) res.setHeader('Idempotent-Replayed', 'true');
}

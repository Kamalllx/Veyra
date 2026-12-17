import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { ErrorEnvelope } from '@veyra/contracts';
import { InvariantViolation } from '@veyra/domain';
import { AppError, isDuplicateKeyError } from '../errors.js';
import { logger } from '../logger.js';
import { metrics } from '../metrics.js';
import type { AuthedRequest } from './auth-middleware.js';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function requestId(req: AuthedRequest, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id');
  const id = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID();
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const route = (req.route as { path?: string } | undefined)?.path ?? 'unmatched';
    const labels = { method: req.method, route: `${req.baseUrl}${route}`, status: String(Math.floor(res.statusCode / 100)) + 'xx' };
    metrics.observe('http_request_ms', ms, { method: req.method, route: labels.route });
    metrics.increment('http_requests', labels);
  });
  next();
}

/**
 * Rejects request bodies containing MongoDB operator keys (`$where`, `$gt`...) or dotted paths.
 * Zod schemas already coerce inputs to primitives; this is defence in depth against operator injection.
 */
export function rejectOperatorKeys(req: Request, _res: Response, next: NextFunction): void {
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 20) return true;
    if (Array.isArray(value)) return value.some((v) => visit(v, depth + 1));
    if (value && typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>).some(
        ([k, v]) => k.startsWith('$') || k.includes('.') || k === '__proto__' || k === 'constructor' || visit(v, depth + 1),
      );
    }
    return false;
  };
  if (visit(req.body, 0) || visit(req.query, 0)) {
    throw new AppError('VALIDATION_FAILED', 'Request contains disallowed keys');
  }
  next();
}

/** Origin allowlist for state-changing requests (defence in depth alongside CSRF tokens). */
export function originGuard(allowedOrigins: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.header('origin');
    if (!origin) return next(); // non-browser clients; CSRF token + session still required
    const host = req.header('x-forwarded-host') ?? req.header('host');
    let sameHost: boolean;
    try {
      sameHost = new URL(origin).host === host;
    } catch {
      sameHost = false;
    }
    if (sameHost || allowedOrigins.includes(origin)) return next();
    throw new AppError('FORBIDDEN', 'Cross-origin request rejected');
  };
}

export function notFoundHandler(_req: Request, _res: Response, next: NextFunction): void {
  next(new AppError('NOT_FOUND', 'Route not found'));
}

export function errorHandler(err: unknown, req: AuthedRequest, res: Response, _next: NextFunction): void {
  const requestId = req.requestId ?? 'unknown';
  let status = 500;
  let body: ErrorEnvelope['error'] = { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred', requestId };

  if (err instanceof AppError) {
    status = err.status;
    body = { code: err.code, message: err.message, requestId, ...(err.details !== undefined ? { details: err.details } : {}) };
  } else if (err instanceof ZodError) {
    status = 400;
    body = {
      code: 'VALIDATION_FAILED',
      message: err.issues[0] ? `${err.issues[0].path.join('.') || 'input'}: ${err.issues[0].message}` : 'Invalid input',
      requestId,
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  } else if (err instanceof SyntaxError && 'body' in err) {
    status = 400;
    body = { code: 'VALIDATION_FAILED', message: 'Malformed JSON body', requestId };
  } else if ((err as { type?: string }).type === 'entity.too.large') {
    status = 413;
    body = { code: 'VALIDATION_FAILED', message: 'Request body too large', requestId };
  } else if (isDuplicateKeyError(err)) {
    status = 409;
    body = { code: 'CONFLICT', message: 'A record with the same unique value already exists', requestId };
  } else if (err instanceof InvariantViolation) {
    status = 409;
    body = { code: 'CONFLICT', message: err.message, requestId };
    logger.error({ err, requestId }, 'Invariant violation blocked');
  } else if (
    err instanceof Error &&
    ['MongoServerSelectionError', 'MongoNetworkError', 'MongoNotConnectedError'].includes(err.name)
  ) {
    status = 503;
    body = { code: 'DEPENDENCY_UNAVAILABLE', message: 'Database temporarily unavailable', requestId };
  }

  if (status >= 500) {
    metrics.increment('http_errors', { code: body.code });
    logger.error({ err, requestId, path: req.path }, 'Request failed');
  } else if (status === 409) {
    metrics.increment('conflicts', { code: body.code });
  }
  if (!res.headersSent) res.status(status).json({ error: body } satisfies ErrorEnvelope);
}

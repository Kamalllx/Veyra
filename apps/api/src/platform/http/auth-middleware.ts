import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { Session, User } from '../../modules/identity/identity.models.js';
import { AppError } from '../errors.js';
import type { RequestContext } from '../request-context.js';

export const SESSION_COOKIE = 'veyra_session';
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface AuthedRequest extends Request {
  ctx?: RequestContext;
  sessionId?: string;
  csrfToken?: string;
  requestId?: string;
}

const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Resolves the HttpOnly session cookie to an active user and builds the request's Actor.
 * Role and warehouse scope always come from the database — never from the request.
 */
export async function requireSession(req: AuthedRequest, _res: Response, next: NextFunction): Promise<void> {
  const token = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
  if (!token || token.length > 200) throw new AppError('UNAUTHENTICATED', 'Please sign in');
  const session = await Session.findOne({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } }).lean();
  if (!session) throw new AppError('UNAUTHENTICATED', 'Your session has expired. Please sign in again.');
  const user = await User.findOne({ _id: session.userId, active: true }).lean();
  if (!user) throw new AppError('UNAUTHENTICATED', 'Your account is not active');
  if (Date.now() - session.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await Session.updateOne({ _id: session._id }, { $set: { lastSeenAt: new Date() } });
  }
  const requestId = req.requestId ?? 'unknown';
  req.ctx = {
    actor: {
      userId: user._id.toString(),
      orgId: user.orgId.toString(),
      role: user.role,
      name: user.name,
      warehouseIds: user.warehouseIds.map((w) => w.toString()),
      channel: 'USER',
    },
    requestId,
    correlationId: (req.header('x-correlation-id') ?? requestId).slice(0, 64),
  };
  req.sessionId = session._id.toString();
  req.csrfToken = session.csrfToken;
  next();
}

/**
 * Synchronizer-token CSRF defence for state-changing requests: the token is bound to the
 * server-side session and must be echoed in the X-CSRF-Token header. Combined with SameSite=Lax
 * cookies and the Origin allowlist check in the security middleware.
 */
export function requireCsrf(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const provided = req.header('x-csrf-token') ?? '';
  const expected = req.csrfToken ?? '';
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new AppError('CSRF_FAILED', 'Missing or invalid CSRF token. Refresh the page and try again.');
  }
  next();
}

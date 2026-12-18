import { randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import type { Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  createUserInputSchema,
  loginInputSchema,
  passwordSchema,
  updateUserAccessSchema,
  type FeatureFlags,
  type MeResponse,
  type UserDto,
} from '@veyra/contracts';
import { permissions } from '@veyra/domain';
import { type ApiRouter, idParams } from '../../platform/http/router.js';
import { SESSION_COOKIE, hashToken, type AuthedRequest } from '../../platform/http/auth-middleware.js';
import { AppError, conflict, forbidden, isDuplicateKeyError, notFound, versionConflict } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { oid } from '../../platform/pagination.js';
import { runInTransaction } from '../../platform/uow.js';
import { systemContext, type RequestContext } from '../../platform/request-context.js';
import { logger } from '../../platform/logger.js';
import { Session, User, type UserDoc } from './identity.models.js';
import { Warehouse } from '../warehouse/warehouse.models.js';

const ARGON_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const; // OWASP Argon2id baseline
const MAX_FAILED_LOGINS = 8;
const LOCKOUT_MS = 15 * 60 * 1000;

export const hashPassword = (password: string) => hash(password, ARGON_OPTIONS);

let dummyHash: Promise<string> | null = null;
const getDummyHash = () => (dummyHash ??= hashPassword('timing-equaliser-not-a-real-password'));

export interface IdentityOptions {
  sessionTtlHours: number;
  cookieSecure: boolean;
  /** Demo deployments: publish seeded demo accounts + password for one-click evaluator sign-in. */
  demoAccess?: { password: string } | undefined;
  features: (orgId?: string) => Promise<FeatureFlags>;
}

function toUserDto(u: UserDoc): UserDto {
  return {
    id: u._id.toString(),
    email: u.email,
    name: u.name,
    role: u.role,
    warehouseIds: u.warehouseIds.map((w) => w.toString()),
    active: u.active,
    lastLoginAt: u.lastLoginAt?.toISOString(),
    version: u.version,
    createdAt: u.createdAt.toISOString(),
  };
}

function setSessionCookie(res: Response, token: string, opts: IdentityOptions): void {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: opts.cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: opts.sessionTtlHours * 3_600_000,
  });
}

async function login(req: AuthedRequest, res: Response, input: z.infer<typeof loginInputSchema>, opts: IdentityOptions): Promise<MeResponse> {
  const user = await User.findOne({ email: input.email }).select('+passwordHash').lean<UserDoc>();
  const invalid = new AppError('UNAUTHENTICATED', 'Email or password is incorrect');
  if (!user) {
    await verify(await getDummyHash(), input.password).catch(() => false);
    throw invalid;
  }
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    throw new AppError('RATE_LIMITED', 'Too many failed attempts. Try again in a few minutes.');
  }
  const ok = await verify(user.passwordHash, input.password).catch(() => false);
  if (!ok || !user.active) {
    const failed = (user.failedLogins ?? 0) + 1;
    await User.updateOne(
      { _id: user._id },
      { $set: { failedLogins: failed, ...(failed >= MAX_FAILED_LOGINS ? { lockedUntil: new Date(Date.now() + LOCKOUT_MS), failedLogins: 0 } : {}) } },
    );
    logger.warn({ userId: user._id.toString(), failed }, 'Failed login');
    throw invalid;
  }
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const now = new Date();
  await Session.create({
    orgId: user.orgId,
    userId: user._id,
    tokenHash: hashToken(token),
    csrfToken,
    expiresAt: new Date(now.getTime() + opts.sessionTtlHours * 3_600_000),
    lastSeenAt: now,
    ip: req.ip,
    userAgent: req.header('user-agent')?.slice(0, 300),
  });
  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: now, failedLogins: 0 }, $unset: { lockedUntil: 1 } });
  const ctx = systemContext(user.orgId.toString(), req.requestId ?? 'login');
  ctx.actor = { ...ctx.actor, userId: user._id.toString(), name: user.name, role: user.role, channel: 'USER' };
  await recordAudit(ctx, null, [{ entityType: 'User', entityId: user._id, entityLabel: user.email, action: 'auth.login', metadata: { ip: req.ip } }]);
  setSessionCookie(res, token, opts);
  return {
    user: {
      id: user._id.toString(),
      orgId: user.orgId.toString(),
      email: user.email,
      name: user.name,
      role: user.role,
      warehouseIds: user.warehouseIds.map((w) => w.toString()),
    },
    csrfToken,
    features: await opts.features(user.orgId.toString()),
  };
}

async function createUser(ctx: RequestContext, input: z.infer<typeof createUserInputSchema>): Promise<UserDto> {
  if (!permissions.manageUsers(ctx.actor)) throw forbidden();
  await assertWarehouses(ctx, input.warehouseIds);
  const passwordHash = await hashPassword(input.password);
  try {
    return await runInTransaction(async (session) => {
      const [doc] = await User.create(
        [{ orgId: oid(ctx.actor.orgId), email: input.email, name: input.name, role: input.role, warehouseIds: input.warehouseIds.map(oid), passwordHash, active: true, version: 0 }],
        { session },
      );
      const u = doc!.toObject() as UserDoc;
      await recordAudit(ctx, session, [
        { entityType: 'User', entityId: u._id, entityLabel: u.email, action: 'user.create', metadata: { role: u.role, warehouseIds: input.warehouseIds } },
      ]);
      return toUserDto(u);
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict(`A user with email ${input.email} already exists`);
    throw err;
  }
}

async function assertWarehouses(ctx: RequestContext, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const count = await Warehouse.countDocuments({ orgId: oid(ctx.actor.orgId), _id: { $in: ids.map(oid) } });
  if (count !== new Set(ids).size) throw new AppError('VALIDATION_FAILED', 'One or more warehouses do not exist');
}

async function updateAccess(ctx: RequestContext, id: string, input: z.infer<typeof updateUserAccessSchema>): Promise<UserDto> {
  if (!permissions.manageUsers(ctx.actor)) throw forbidden();
  if (id === ctx.actor.userId && (input.role !== 'ADMIN' || !input.active)) {
    throw conflict('You cannot remove your own admin access');
  }
  await assertWarehouses(ctx, input.warehouseIds);
  return runInTransaction(async (session) => {
    const before = await User.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).session(session).lean<UserDoc>();
    if (!before) throw notFound('User');
    const after = await User.findOneAndUpdate(
      { _id: before._id, version: input.expectedVersion },
      { $set: { role: input.role, warehouseIds: input.warehouseIds.map(oid), active: input.active }, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    ).lean<UserDoc>();
    if (!after) throw versionConflict(`User ${before.email}`);
    if (!input.active) await Session.deleteMany({ userId: before._id }, { session });
    await recordAudit(ctx, session, [
      {
        entityType: 'User',
        entityId: after._id,
        entityLabel: after.email,
        action: 'user.access',
        fromState: before.active ? before.role : 'INACTIVE',
        toState: after.active ? after.role : 'INACTIVE',
        warehouseIds: [...new Set([...before.warehouseIds, ...after.warehouseIds].map((w) => w.toString()))],
        metadata: { warehousesBefore: before.warehouseIds.map(String), warehousesAfter: input.warehouseIds },
      },
    ]);
    return toUserDto(after);
  });
}

export function identityRoutes(api: ApiRouter, opts: IdentityOptions): void {
  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '0.0.0.0')}:${String((req.body as { email?: unknown })?.email ?? '').toLowerCase().slice(0, 254)}`,
    handler: () => {
      throw new AppError('RATE_LIMITED', 'Too many sign-in attempts. Try again later.');
    },
  });

  api.route({
    method: 'post',
    path: '/auth/login',
    summary: 'Sign in with email and password; sets an HttpOnly session cookie and returns a CSRF token',
    tags: ['Auth'],
    auth: 'public',
    body: loginInputSchema,
    middleware: [loginLimiter],
    handler: async ({ req, res, body }) => login(req as AuthedRequest, res, body, opts),
  });
  api.route({
    method: 'get',
    path: '/auth/demo-access',
    summary: 'Demo deployments only: seeded demo accounts and their shared password for one-click evaluator sign-in',
    tags: ['Auth'],
    auth: 'public',
    handler: async () => {
      if (!opts.demoAccess) return { enabled: false, accounts: [] };
      const ORDER: Record<string, number> = { ADMIN: 0, WAREHOUSE_MANAGER: 1, OPERATOR: 2, AUDITOR: 3 };
      const users = await User.find({ email: /@veyra\.demo$/, active: true }).select({ email: 1, name: 1, role: 1, warehouseIds: 1 }).limit(20).lean<UserDoc[]>();
      const codes = new Map((await Warehouse.find({ _id: { $in: users.flatMap((u) => u.warehouseIds) } }).select({ code: 1 }).lean()).map((w) => [w._id.toString(), w.code]));
      const accounts = users
        .sort((a, b) => (ORDER[a.role] ?? 9) - (ORDER[b.role] ?? 9) || a.email.localeCompare(b.email))
        .map((u) => ({
          email: u.email,
          name: u.name,
          role: u.role,
          scope: u.warehouseIds.length ? u.warehouseIds.map((w) => codes.get(w.toString()) ?? '?').join(', ') : u.role === 'AUDITOR' ? 'Read-only, all sites' : 'All sites',
        }));
      return { enabled: true, password: opts.demoAccess.password, accounts };
    },
  });
  api.route({
    method: 'post',
    path: '/auth/logout',
    summary: 'Revoke the current session',
    tags: ['Auth'],
    handler: async ({ req, res }) => {
      const sessionId = (req as AuthedRequest).sessionId;
      if (sessionId) await Session.deleteOne({ _id: oid(sessionId) });
      res.clearCookie(SESSION_COOKIE, { path: '/' });
      return { ok: true };
    },
  });
  api.route({
    method: 'get',
    path: '/auth/me',
    summary: 'Current user, CSRF token and feature flags',
    tags: ['Auth'],
    handler: async ({ ctx, req }): Promise<MeResponse> => {
      const user = await User.findById(oid(ctx.actor.userId)).lean<UserDoc>();
      return {
        user: {
          id: ctx.actor.userId,
          orgId: ctx.actor.orgId,
          email: user!.email,
          name: ctx.actor.name,
          role: ctx.actor.role,
          warehouseIds: [...ctx.actor.warehouseIds],
        },
        csrfToken: (req as AuthedRequest).csrfToken!,
        features: await opts.features(ctx.actor.orgId),
      };
    },
  });
  api.route({
    method: 'post',
    path: '/auth/password',
    summary: 'Change your own password (revokes other sessions)',
    tags: ['Auth'],
    body: z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema }),
    handler: async ({ ctx, req, body }) => {
      const user = await User.findById(oid(ctx.actor.userId)).select('+passwordHash').lean<UserDoc>();
      if (!user || !(await verify(user.passwordHash, body.currentPassword).catch(() => false))) {
        throw new AppError('VALIDATION_FAILED', 'Current password is incorrect');
      }
      await User.updateOne({ _id: user._id }, { $set: { passwordHash: await hashPassword(body.newPassword) }, $inc: { version: 1 } });
      await Session.deleteMany({ userId: user._id, _id: { $ne: oid((req as AuthedRequest).sessionId!) } });
      await recordAudit(ctx, null, [{ entityType: 'User', entityId: user._id, entityLabel: user.email, action: 'auth.password_change' }]);
      return { ok: true };
    },
  });

  api.route({
    method: 'get',
    path: '/users',
    summary: 'List users and their warehouse access (admin)',
    tags: ['Access'],
    handler: async ({ ctx }) => {
      if (!permissions.manageUsers(ctx.actor) && ctx.actor.role !== 'AUDITOR') throw forbidden();
      const rows = await User.find({ orgId: oid(ctx.actor.orgId) }).sort({ name: 1 }).lean<UserDoc[]>();
      return { items: rows.map(toUserDto) };
    },
  });
  api.route({
    method: 'post',
    path: '/users',
    summary: 'Create a user (admin)',
    tags: ['Access'],
    body: createUserInputSchema,
    successStatus: 201,
    handler: async ({ ctx, body }) => createUser(ctx, body),
  });
  api.route({
    method: 'put',
    path: '/users/:id/access',
    summary: 'Change role, warehouse scope or active status (admin)',
    tags: ['Access'],
    params: idParams,
    body: updateUserAccessSchema,
    handler: async ({ ctx, params, body }) => updateAccess(ctx, params.id, body),
  });
}

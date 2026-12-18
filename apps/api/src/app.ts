import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { rateLimit } from 'express-rate-limit';
import swaggerUi from 'swagger-ui-express';
import type { FeatureFlags } from '@veyra/contracts';
import type { AppConfig } from './config.js';
import { logger } from './platform/logger.js';
import { isDatabaseReady } from './platform/db.js';
import { AppError } from './platform/errors.js';
import { ApiRouter } from './platform/http/router.js';
import { buildOpenApi } from './platform/http/openapi.js';
import { errorHandler, notFoundHandler, originGuard, rejectOperatorKeys, requestId } from './platform/http/middleware.js';
import type { AuthedRequest } from './platform/http/auth-middleware.js';
import { identityRoutes } from './modules/identity/identity.module.js';
import { warehouseRoutes } from './modules/warehouse/warehouse.module.js';
import { catalogRoutes } from './modules/catalog/catalog.module.js';
import { inventoryRoutes } from './modules/inventory/inventory.module.js';
import { transferRoutes } from './modules/transfer/transfer.routes.js';
import { auditRoutes } from './modules/audit/audit.module.js';
import { policyRoutes } from './modules/policy/policy.module.js';

export interface AppDeps {
  config: AppConfig;
  features: (orgId?: string) => Promise<FeatureFlags>;
  /** Additional bounded contexts (intelligence, AI, analytics, live events) register here. */
  modules?: ((api: ApiRouter) => void)[];
}

export function createApp(deps: AppDeps): { app: Express; api: ApiRouter } {
  const { config } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.set('query parser', 'simple');

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as AuthedRequest).requestId ?? 'unknown',
      autoLogging: { ignore: (req) => req.url?.includes('/health/') === true || req.url?.includes('/events/stream') === true },
      customProps: (req) => ({ actorId: (req as AuthedRequest).ctx?.actor.userId }),
      serializers: {
        req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  // Health endpoints are served on both bare and /api-prefixed paths so load balancer path routing works.
  const live = (_req: express.Request, res: express.Response) => {
    res.json({ status: 'ok', service: 'veyra-api', time: new Date().toISOString() });
  };
  const ready = async (_req: express.Request, res: express.Response) => {
    const db = await isDatabaseReady();
    res.status(db ? 200 : 503).json({ status: db ? 'ready' : 'degraded', checks: { database: db ? 'ok' : 'unavailable' } });
  };
  app.get(['/health/live', '/api/health/live'], live);
  app.get(['/health/ready', '/api/health/ready'], ready);

  const api = new ApiRouter('/api/v1');
  identityRoutes(api, {
    sessionTtlHours: config.SESSION_TTL_HOURS,
    cookieSecure: config.COOKIE_SECURE,
    features: deps.features,
    demoAccess: config.PUBLIC_DEMO_ACCESS ? { password: config.SEED_DEMO_PASSWORD } : undefined,
  });
  warehouseRoutes(api);
  catalogRoutes(api);
  inventoryRoutes(api);
  transferRoutes(api);
  auditRoutes(api);
  policyRoutes(api);
  for (const register of deps.modules ?? []) register(api);

  const openapi = buildOpenApi(api.specs);
  app.get('/api/openapi.json', (_req, res) => {
    res.json(openapi);
  });
  // Swagger UI is served at the exact path /api/docs (no trailing-slash redirect, which loops behind
  // the Next.js proxy) with absolute asset URLs; the assets and init script come from /api/docs/*.
  const docsOptions = { customSiteTitle: 'Veyra API', swaggerOptions: { withCredentials: true } };
  const docsSecurity = helmet({ contentSecurityPolicy: { directives: { 'script-src': ["'self'", "'unsafe-inline'"], 'img-src': ["'self'", 'data:'] } } });
  const docsHtml = swaggerUi.generateHTML(openapi, docsOptions).replace(/(href|src)="\.\//g, '$1="/api/docs/');
  app.get(['/api/docs', '/api/docs/'], docsSecurity, (_req, res) => {
    res.type('html').send(docsHtml);
  });
  app.use('/api/docs', docsSecurity, swaggerUi.serveFiles(openapi, docsOptions));

  app.use(
    '/api',
    helmet({
      contentSecurityPolicy: { directives: { 'default-src': ["'none'"], 'frame-ancestors': ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());
  app.use(rejectOperatorKeys);
  app.use(originGuard(config.allowedOrigins));
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: config.RATE_LIMIT_PER_MINUTE,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      skip: (req) => req.path.startsWith('/health') || req.path.includes('/events/stream'),
      handler: () => {
        throw new AppError('RATE_LIMITED', 'Too many requests; slow down and retry shortly');
      },
    }),
  );
  app.use(api.prefix, api.router);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return { app, api };
}

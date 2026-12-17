import { z } from 'zod';
import type { AnyRouteSpec } from './router.js';

const toSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' }) as Record<string, unknown>;

const errorEnvelope = {
  type: 'object',
  required: ['error'],
  properties: {
    error: {
      type: 'object',
      required: ['code', 'message', 'requestId'],
      properties: {
        code: { type: 'string', examples: ['VALIDATION_FAILED', 'INSUFFICIENT_STOCK', 'VERSION_CONFLICT'] },
        message: { type: 'string' },
        requestId: { type: 'string' },
        details: {},
      },
    },
  },
};

/** Builds an OpenAPI 3.1 document from the same route specs and Zod schemas that validate requests. */
export function buildOpenApi(routes: { prefix: string; spec: AnyRouteSpec }[]): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { prefix, spec } of routes) {
    const path = `${prefix}${spec.path}`.replace(/:([A-Za-z]+)/g, '{$1}');
    const parameters: Record<string, unknown>[] = [];
    if (spec.params) {
      const js = toSchema(spec.params) as { properties?: Record<string, unknown> };
      for (const [name, schema] of Object.entries(js.properties ?? {})) {
        parameters.push({ name, in: 'path', required: true, schema });
      }
    }
    if (spec.query) {
      const js = toSchema(spec.query) as { properties?: Record<string, unknown>; required?: string[] };
      for (const [name, schema] of Object.entries(js.properties ?? {})) {
        parameters.push({ name, in: 'query', required: js.required?.includes(name) ?? false, schema });
      }
    }
    if (spec.idempotency) {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: spec.idempotency === 'required',
        description: 'Client-generated key (8–128 URL-safe chars). Retries with the same key and payload return the original result.',
        schema: { type: 'string' },
      });
    }
    const isSession = (spec.auth ?? 'session') === 'session';
    if (isSession && spec.method !== 'get') {
      parameters.push({ name: 'X-CSRF-Token', in: 'header', required: true, schema: { type: 'string' } });
    }
    const status = String(spec.successStatus ?? 200);
    const contentType =
      spec.produces === 'csv' ? 'text/csv' : spec.produces === 'event-stream' ? 'text/event-stream' : 'application/json';
    const errorResponse = (description: string) => ({
      description,
      content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
    });
    paths[path] ??= {};
    paths[path]![spec.method] = {
      summary: spec.summary,
      ...(spec.description ? { description: spec.description } : {}),
      tags: spec.tags,
      ...(isSession ? { security: [{ sessionCookie: [] }] } : { security: [] }),
      parameters,
      ...(spec.body
        ? { requestBody: { required: true, content: { 'application/json': { schema: toSchema(spec.body) } } } }
        : {}),
      responses: {
        [status]: { description: 'Success', content: { [contentType]: {} } },
        400: errorResponse('Validation failed'),
        ...(isSession ? { 401: errorResponse('Not signed in'), 403: errorResponse('Not authorized or CSRF failure') } : {}),
        404: errorResponse('Not found or not visible to the caller'),
        409: errorResponse('Business rule, version or idempotency conflict'),
        429: errorResponse('Rate limited'),
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Veyra API',
      version: '1.0.0',
      description:
        'Veyra — Intelligent Material Operations Platform. All quantities are integers in the material’s base unit (10^-scale of its UOM). Money is integer paise.',
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: 'veyra_session' } },
      schemas: { ErrorEnvelope: errorEnvelope },
    },
    paths,
  };
}

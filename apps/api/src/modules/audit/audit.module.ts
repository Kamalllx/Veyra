import { auditListQuerySchema, type AuditEventDto } from '@veyra/contracts';
import { permissions, warehouseScope } from '@veyra/domain';
import { type ApiRouter } from '../../platform/http/router.js';
import { AuditEvent, type AuditDoc } from '../../platform/audit.js';
import { forbidden } from '../../platform/errors.js';
import { cursorFrom, decodeCursor, keysetFilter, oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import type { z } from 'zod';

function toDto(a: AuditDoc): AuditEventDto {
  return {
    id: a._id.toString(),
    entityType: a.entityType,
    entityId: a.entityId.toString(),
    entityLabel: a.entityLabel,
    action: a.action,
    fromState: a.fromState,
    toState: a.toState,
    actor: { id: a.actorId, name: a.actorName, role: a.actorRole },
    requestId: a.requestId,
    metadata: a.metadata,
    at: a.at.toISOString(),
  };
}

function filterFor(ctx: RequestContext, q: z.infer<typeof auditListQuerySchema>): Record<string, unknown> {
  if (!permissions.readAudit(ctx.actor)) throw forbidden('Audit logs are available to managers, auditors and admins');
  const and: Record<string, unknown>[] = [{ orgId: oid(ctx.actor.orgId) }];
  const scope = warehouseScope(ctx.actor);
  if (scope) and.push({ warehouseIds: { $in: [...scope] } });
  if (q.entityType) and.push({ entityType: q.entityType });
  if (q.entityId) and.push({ entityId: oid(q.entityId) });
  if (q.actorId) and.push({ actorId: q.actorId });
  if (q.action) and.push({ action: q.action });
  if (q.from || q.to) and.push({ at: { ...(q.from ? { $gte: new Date(q.from) } : {}), ...(q.to ? { $lte: new Date(q.to) } : {}) } });
  return { $and: and };
}

export function auditRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/audit',
    summary: 'Audit log (managers see entries for their warehouses)',
    tags: ['Audit'],
    query: auditListQuerySchema,
    handler: async ({ ctx, query }) => {
      const filter = filterFor(ctx, query);
      const keyset = keysetFilter('at', 'desc', decodeCursor(query.cursor), 'date');
      const rows = await AuditEvent.find(Object.keys(keyset).length ? { $and: [filter, keyset] } : filter)
        .sort({ at: -1, _id: -1 })
        .limit(query.limit + 1)
        .lean<AuditDoc[]>();
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      return {
        items: page.map(toDto),
        nextCursor: hasMore ? cursorFrom(page[page.length - 1]! as unknown as Record<string, unknown> & { _id: AuditDoc['_id'] }, 'at') : null,
      };
    },
  });
  api.route({
    method: 'get',
    path: '/audit/actions',
    summary: 'Distinct audit action names for filtering',
    tags: ['Audit'],
    handler: async ({ ctx }) => {
      if (!permissions.readAudit(ctx.actor)) throw forbidden();
      return { items: (await AuditEvent.distinct('action', { orgId: oid(ctx.actor.orgId) })).sort() };
    },
  });
  api.route({
    method: 'get',
    path: '/audit/export.csv',
    summary: 'Export audit entries as CSV (max 10,000 rows)',
    tags: ['Audit'],
    query: auditListQuerySchema,
    produces: 'csv',
    handler: async ({ ctx, query, res }) => {
      const rows = await AuditEvent.find(filterFor(ctx, query)).sort({ at: -1, _id: -1 }).limit(10_000).lean<AuditDoc[]>();
      const cell = (v: unknown) => {
        const s = v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
        return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
      };
      const lines = [['At', 'Action', 'Entity', 'Entity label', 'From', 'To', 'Actor', 'Role', 'Request ID', 'Details'].map(cell).join(',')];
      for (const r of rows) {
        lines.push([r.at.toISOString(), r.action, r.entityType, r.entityLabel, r.fromState, r.toState, r.actorName, r.actorRole, r.requestId, r.metadata].map(cell).join(','));
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="veyra-audit-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send(`\uFEFF${lines.join('\r\n')}`);
    },
  });
}

import { type PipelineStage, type Types } from 'mongoose';
import { z } from 'zod';
import {
  ACTIVE_TRANSFER_STATUSES,
  ADJUSTMENT_TYPES,
  ALERT_SEVERITIES,
  ALERT_TYPES,
  MOVEMENT_TYPES,
  PRIORITIES,
  TRANSFER_STATUSES,
  UNTRACKED_LOT,
  formatQuantity,
} from '@veyra/contracts';
import { permissions, warehouseScope } from '@veyra/domain';
import { AppError, forbidden } from '../../platform/errors.js';
import { AuditEvent } from '../../platform/audit.js';
import { render } from '../../platform/data-access.js';
import { escapeRegex, oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { Material, type MaterialDoc } from '../catalog/material.models.js';
import { Warehouse, type WarehouseDoc } from '../warehouse/warehouse.models.js';
import { Inventory, Movement } from '../inventory/inventory.models.js';
import { Transfer } from '../transfer/transfer.models.js';
import { Alert } from '../intelligence/intelligence.models.js';
import { getPolicy } from '../policy/policy.module.js';

/**
 * Natural language → database query, safely.
 *
 * The model never writes MongoDB syntax. It fills this small, typed query language (entity,
 * allowlisted filters, optional grouping); the server resolves codes/SKUs to ids, compiles the
 * filter, ALWAYS adds the organisation and the caller's warehouse scope, caps the result size and
 * returns the compiled query alongside the rows so the user can see exactly what ran.
 */
export const QUERY_ENTITIES = ['transfers', 'movements', 'inventory', 'alerts', 'audit'] as const;
const GROUPS = ['warehouse', 'material', 'status', 'type', 'day', 'actor', 'lane', 'priority'] as const;

export const queryRecordsInput = z.object({
  entity: z.enum(QUERY_ENTITIES).describe('transfers: transfer requests; movements: the immutable stock ledger; inventory: current stock positions; alerts: radar alerts; audit: who did what'),
  filters: z
    .object({
      warehouseCodes: z.array(z.string().trim().min(2).max(20)).max(6).optional(),
      direction: z.enum(['ANY', 'OUTBOUND', 'INBOUND']).default('ANY').describe('transfers only: relative to warehouseCodes'),
      skus: z.array(z.string().trim().min(2).max(40)).max(6).optional(),
      lotNumber: z.string().trim().max(40).optional(),
      statuses: z.array(z.string().max(30)).max(8).optional().describe('transfers: REQUESTED…COMPLETED or ACTIVE; alerts: OPEN, ACKNOWLEDGED, RESOLVED'),
      types: z.array(z.string().max(40)).max(8).optional().describe('movements: ADJUSTMENT, TRANSFER_OUT, TRANSFER_IN, RESERVATION, RESERVATION_RELEASE or an adjustment type such as DAMAGE_WRITE_OFF; alerts: alert type; audit: action prefix such as transfer.approve'),
      priority: z.enum(PRIORITIES).optional(),
      severity: z.enum(ALERT_SEVERITIES).optional(),
      actorName: z.string().trim().min(2).max(60).optional(),
      transferNumber: z.string().regex(/^TR-\d{4}-\d{6}$/).optional(),
      lastDays: z.number().int().min(1).max(730).optional().describe('Shortcut for "in the last N days" (sets from = now − N days)'),
      from: z.iso.datetime({ offset: true }).optional(),
      to: z.iso.datetime({ offset: true }).optional(),
      overdueOnly: z.boolean().optional().describe('transfers only'),
      belowSafetyOnly: z.boolean().optional().describe('inventory only'),
    })
    .default({ direction: 'ANY' }),
  groupBy: z.enum(GROUPS).optional().describe('Return counts (and quantity totals) per group instead of rows'),
  metric: z.enum(['count', 'quantity']).default('count').describe('quantity sums stock deltas (movements) or on-hand (inventory); group by material or filter one SKU so units are not mixed'),
  sort: z.enum(['newest', 'oldest', 'largest']).default('newest'),
  limit: z.number().int().min(1).max(50).default(20),
});
export type QueryRecordsInput = z.infer<typeof queryRecordsInput>;

interface Compiled {
  collection: string;
  filter: Record<string, unknown>;
  resolved: string[];
}

const upper = (xs: string[] | undefined) => xs?.map((x) => x.toUpperCase());

async function resolveRefs(ctx: RequestContext, f: QueryRecordsInput['filters'], resolved: string[]) {
  const orgId = oid(ctx.actor.orgId);
  let warehouses: WarehouseDoc[] | null = null;
  let materials: MaterialDoc[] | null = null;
  if (f.warehouseCodes?.length) {
    warehouses = await Warehouse.find({ orgId, code: { $in: upper(f.warehouseCodes) } }).lean<WarehouseDoc[]>();
    const missing = upper(f.warehouseCodes)!.filter((c) => !warehouses!.some((w) => w.code === c));
    if (missing.length) throw new AppError('VALIDATION_FAILED', `Unknown warehouse code(s): ${missing.join(', ')}. Use list_warehouses.`);
    resolved.push(`warehouses ${warehouses.map((w) => `${w.code}→${w._id.toString()}`).join(', ')}`);
  }
  if (f.skus?.length) {
    materials = await Material.find({ orgId, sku: { $in: upper(f.skus) } }).lean<MaterialDoc[]>();
    const missing = upper(f.skus)!.filter((s) => !materials!.some((m) => m.sku === s));
    if (missing.length) throw new AppError('VALIDATION_FAILED', `Unknown SKU(s): ${missing.join(', ')}. Use find_materials.`);
    resolved.push(`materials ${materials.map((m) => `${m.sku}→${m._id.toString()}`).join(', ')}`);
  }
  return { warehouseIds: warehouses?.map((w) => w._id), materialIds: materials?.map((m) => m._id) };
}

function dateRange(f: QueryRecordsInput['filters']): Record<string, Date> | undefined {
  const from = f.lastDays ? new Date(Date.now() - f.lastDays * 86_400_000) : f.from ? new Date(f.from) : undefined;
  if (!from && !f.to) return undefined;
  return { ...(from ? { $gte: from } : {}), ...(f.to ? { $lte: new Date(f.to) } : {}) };
}

function allowlisted<T extends string>(values: string[] | undefined, allowed: readonly T[], what: string): T[] | undefined {
  if (!values?.length) return undefined;
  const up = values.map((v) => v.toUpperCase());
  const bad = up.filter((v) => !allowed.includes(v as T));
  if (bad.length) throw new AppError('VALIDATION_FAILED', `Unknown ${what}: ${bad.join(', ')}. Allowed: ${allowed.join(', ')}`);
  return up as T[];
}

async function compile(ctx: RequestContext, q: QueryRecordsInput): Promise<Compiled> {
  const f = q.filters;
  const resolved: string[] = [];
  const { warehouseIds, materialIds } = await resolveRefs(ctx, f, resolved);
  const scope = warehouseScope(ctx.actor)?.map(oid) ?? null;
  const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
  const and: Record<string, unknown>[] = [];
  const range = dateRange(f);
  switch (q.entity) {
    case 'transfers': {
      if (scope) and.push({ $or: [{ sourceWarehouseId: { $in: scope } }, { destinationWarehouseId: { $in: scope } }] });
      if (warehouseIds) {
        if (f.direction === 'OUTBOUND') filter.sourceWarehouseId = { $in: warehouseIds };
        else if (f.direction === 'INBOUND') filter.destinationWarehouseId = { $in: warehouseIds };
        else and.push({ $or: [{ sourceWarehouseId: { $in: warehouseIds } }, { destinationWarehouseId: { $in: warehouseIds } }] });
      }
      if (materialIds) filter.materialIds = { $in: materialIds };
      if (f.lotNumber) filter['lines.lotKey'] = f.lotNumber;
      const st = f.statuses?.map((s) => s.toUpperCase());
      if (st?.length) filter.status = { $in: st.includes('ACTIVE') ? [...ACTIVE_TRANSFER_STATUSES] : allowlisted(st, TRANSFER_STATUSES, 'transfer status') };
      if (f.priority) filter.priority = f.priority;
      if (f.transferNumber) filter.number = f.transferNumber;
      if (f.actorName) filter['history.actorName'] = new RegExp(escapeRegex(f.actorName), 'i');
      if (range) filter.createdAt = range;
      if (f.overdueOnly) {
        const { policy } = await getPolicy(ctx.actor.orgId);
        filter.neededBy = { $lt: new Date(Date.now() - policy.overdueGraceHours * 3_600_000) };
        filter.status = { $in: [...ACTIVE_TRANSFER_STATUSES] };
      }
      return { collection: 'transfers', filter: and.length ? { ...filter, $and: and } : filter, resolved };
    }
    case 'movements': {
      if (scope) and.push({ warehouseId: { $in: scope } });
      if (warehouseIds) filter.warehouseId = { $in: warehouseIds };
      if (materialIds) filter.materialId = { $in: materialIds };
      if (f.lotNumber) filter.lotKey = f.lotNumber;
      if (f.types?.length) {
        const up = f.types.map((t) => t.toUpperCase());
        const movementTypes = up.filter((t) => (MOVEMENT_TYPES as readonly string[]).includes(t));
        const adjTypes = up.filter((t) => (ADJUSTMENT_TYPES as readonly string[]).includes(t));
        allowlisted(up, [...MOVEMENT_TYPES, ...ADJUSTMENT_TYPES], 'movement type');
        and.push({ $or: [...(movementTypes.length ? [{ type: { $in: movementTypes } }] : []), ...(adjTypes.length ? [{ adjustmentType: { $in: adjTypes } }] : [])] });
      }
      if (f.transferNumber) filter.transferNumber = f.transferNumber;
      if (f.actorName) filter.actorName = new RegExp(escapeRegex(f.actorName), 'i');
      if (range) filter.createdAt = range;
      return { collection: 'movements', filter: and.length ? { ...filter, $and: and } : filter, resolved };
    }
    case 'inventory': {
      if (scope) and.push({ warehouseId: { $in: scope } });
      if (warehouseIds) filter.warehouseId = { $in: warehouseIds };
      if (materialIds) filter.materialId = { $in: materialIds };
      if (f.lotNumber) filter.lotKey = f.lotNumber;
      if (f.belowSafetyOnly) filter.$expr = { $lt: [{ $subtract: ['$onHand', '$reserved'] }, '$safetyStock'] };
      return { collection: 'inventory', filter: and.length ? { ...filter, $and: and } : filter, resolved };
    }
    case 'alerts': {
      if (scope) and.push({ $or: [{ warehouseId: { $in: scope } }, { warehouseId: { $exists: false } }] });
      if (warehouseIds) filter.warehouseId = { $in: warehouseIds };
      if (materialIds) filter.materialId = { $in: materialIds };
      const states = allowlisted(f.statuses, ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'] as const, 'alert state');
      if (states) filter.state = { $in: states };
      else filter.active = true;
      const types = allowlisted(f.types, ALERT_TYPES, 'alert type');
      if (types) filter.type = { $in: types };
      if (f.severity) filter.severity = f.severity;
      if (f.transferNumber) filter.transferNumber = f.transferNumber;
      if (range) filter.lastDetectedAt = range;
      return { collection: 'alerts', filter: and.length ? { ...filter, $and: and } : filter, resolved };
    }
    case 'audit': {
      if (!permissions.readAudit(ctx.actor)) throw forbidden('Your role cannot read the audit log');
      if (scope) filter.warehouseIds = { $in: scope.map(String) };
      if (warehouseIds) and.push({ warehouseIds: { $in: warehouseIds.map(String) } });
      if (f.types?.length) and.push({ $or: f.types.map((t) => ({ action: new RegExp(`^${escapeRegex(t.toLowerCase())}`) })) });
      if (f.actorName) filter.actorName = new RegExp(escapeRegex(f.actorName), 'i');
      if (f.transferNumber) filter.entityLabel = f.transferNumber;
      if (range) filter.at = range;
      return { collection: 'audit_events', filter: and.length ? { ...filter, $and: and } : filter, resolved };
    }
  }
}

const DATE_FIELD: Record<(typeof QUERY_ENTITIES)[number], string> = { transfers: 'createdAt', movements: 'createdAt', inventory: 'updatedAt', alerts: 'lastDetectedAt', audit: 'at' };

function groupKey(entity: (typeof QUERY_ENTITIES)[number], g: (typeof GROUPS)[number]): unknown {
  const day = { $dateToString: { format: '%Y-%m-%d', date: `$${DATE_FIELD[entity]}` } };
  const table: Record<string, Partial<Record<(typeof GROUPS)[number], unknown>>> = {
    transfers: { warehouse: '$sourceCode', lane: { $concat: ['$sourceCode', ' → ', '$destinationCode'] }, status: '$status', priority: '$priority', day, actor: '$requestedBy.name', material: '$skus' },
    movements: { warehouse: '$warehouseId', material: '$materialId', type: { $ifNull: ['$adjustmentType', '$type'] }, day, actor: '$actorName' },
    inventory: { warehouse: '$warehouseId', material: '$materialId' },
    alerts: { warehouse: '$warehouseId', material: '$materialId', type: '$type', status: '$state', priority: '$severity', day },
    audit: { type: '$action', actor: '$actorName', day },
  };
  const key = table[entity]?.[g];
  if (key === undefined) throw new AppError('VALIDATION_FAILED', `Cannot group ${entity} by ${g}`);
  return key;
}

const MODELS = { transfers: Transfer, movements: Movement, inventory: Inventory, alerts: Alert, audit: AuditEvent } as const;

export async function runRecordQuery(ctx: RequestContext, q: QueryRecordsInput) {
  const compiled = await compile(ctx, q);
  const model = MODELS[q.entity] as unknown as { find: typeof Movement.find; aggregate: typeof Movement.aggregate };
  const orgId = ctx.actor.orgId;
  const [ws, ms] = await Promise.all([
    Warehouse.find({ orgId: oid(orgId) }).select({ code: 1 }).lean<Pick<WarehouseDoc, '_id' | 'code'>[]>(),
    Material.find({ orgId: oid(orgId) }).select({ sku: 1, uom: 1, scale: 1 }).lean<Pick<MaterialDoc, '_id' | 'sku' | 'uom' | 'scale'>[]>(),
  ]);
  const wCode = new Map(ws.map((w) => [w._id.toString(), w.code]));
  const mat = new Map(ms.map((m) => [m._id.toString(), m]));
  const label = (v: unknown) => {
    const s = v === null || v === undefined ? '(none)' : String(v);
    return wCode.get(s) ?? mat.get(s)?.sku ?? s;
  };
  const qty = (n: number, materialId?: string) => {
    const m = materialId ? mat.get(materialId) : undefined;
    return m ? `${formatQuantity(n, m.scale)} ${m.uom}` : String(n);
  };
  const dateField = DATE_FIELD[q.entity];

  if (q.groupBy) {
    const singleMaterial = q.filters.skus?.length === 1;
    if (q.metric === 'quantity' && !(q.entity === 'movements' || q.entity === 'inventory')) throw new AppError('VALIDATION_FAILED', 'Quantity totals are available for movements and inventory');
    if (q.metric === 'quantity' && q.groupBy !== 'material' && !singleMaterial) throw new AppError('VALIDATION_FAILED', 'Group by material or filter one SKU so quantities in different units are not added together');
    const sumField = q.entity === 'movements' ? '$delta' : '$onHand';
    const pipeline: PipelineStage[] = [
      { $match: compiled.filter },
      ...(q.entity === 'transfers' && q.groupBy === 'material' ? [{ $unwind: '$skus' } as PipelineStage] : []),
      { $group: { _id: groupKey(q.entity, q.groupBy), count: { $sum: 1 }, quantity: { $sum: q.entity === 'movements' || q.entity === 'inventory' ? sumField : 0 }, materialId: { $first: q.entity === 'movements' || q.entity === 'inventory' ? '$materialId' : null } } },
      { $sort: q.sort === 'largest' ? { [q.metric === 'quantity' ? 'quantity' : 'count']: -1 } : { _id: q.sort === 'oldest' ? 1 : -1 } },
      { $limit: q.limit },
    ];
    const groups = await model.aggregate<{ _id: unknown; count: number; quantity: number; materialId: Types.ObjectId | null }>(pipeline);
    const rows = groups.map((g) => ({
      group: label(g._id),
      count: g.count,
      ...(q.metric === 'quantity' ? { quantity: g.quantity, display: qty(g.quantity, g.materialId?.toString()) } : {}),
    }));
    return { compiled: { collection: compiled.collection, operation: 'aggregate', query: render(pipeline), resolved: compiled.resolved, scopeApplied: warehouseScope(ctx.actor) ? 'Restricted to your warehouses' : 'All warehouses (global read)' }, kind: 'groups' as const, rows };
  }

  const sort: Record<string, 1 | -1> = q.sort === 'oldest' ? { [dateField]: 1, _id: 1 } : q.sort === 'largest' && q.entity === 'inventory' ? { onHand: -1 } : q.sort === 'largest' && q.entity === 'movements' ? { delta: 1 } : { [dateField]: -1, _id: -1 };
  const docs = (await model.find(compiled.filter).sort(sort).limit(q.limit).lean()) as unknown as Record<string, unknown>[];
  const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : undefined);
  const id = (v: unknown) => (v ? String(v) : undefined);
  const rows = docs.map((d) => {
    switch (q.entity) {
      case 'transfers':
        return { number: d.number, status: d.status, priority: d.priority, lane: `${String(d.sourceCode)} → ${String(d.destinationCode)}`, skus: d.skus, requestedBy: (d.requestedBy as { name: string }).name, createdAt: iso(d.createdAt), neededBy: iso(d.neededBy), id: id(d._id) };
      case 'movements':
        return { at: iso(d.createdAt), type: d.adjustmentType ?? d.type, warehouse: label(d.warehouseId), material: label(d.materialId), lot: d.lotKey === UNTRACKED_LOT ? undefined : d.lotKey, change: qty(d.delta as number, id(d.materialId)), reservedChange: (d.reservedDelta as number) ? qty(d.reservedDelta as number, id(d.materialId)) : undefined, onHandAfter: qty(d.onHandAfter as number, id(d.materialId)), transferNumber: d.transferNumber, actor: d.actorName, untrustedReason: typeof d.reason === 'string' ? d.reason.slice(0, 160) : undefined };
      case 'inventory':
        return { warehouse: label(d.warehouseId), material: label(d.materialId), lot: d.lotKey === UNTRACKED_LOT ? undefined : d.lotKey, onHand: qty(d.onHand as number, id(d.materialId)), reserved: qty(d.reserved as number, id(d.materialId)), available: qty((d.onHand as number) - (d.reserved as number), id(d.materialId)), safetyStock: qty(d.safetyStock as number, id(d.materialId)), targetStock: qty(d.targetStock as number, id(d.materialId)) };
      case 'alerts':
        return { type: d.type, severity: d.severity, state: d.state, title: d.title, warehouse: d.warehouseId ? label(d.warehouseId) : undefined, material: d.materialId ? label(d.materialId) : undefined, transferNumber: d.transferNumber, lastDetectedAt: iso(d.lastDetectedAt) };
      case 'audit':
        return { at: iso(d.at), action: d.action, entity: d.entityLabel ?? d.entityType, actor: d.actorName, role: d.actorRole, channel: d.actorChannel, change: d.fromState || d.toState ? `${String(d.fromState ?? '—')} → ${String(d.toState ?? '—')}` : undefined };
    }
  });
  return {
    compiled: { collection: compiled.collection, operation: 'find', query: render(compiled.filter), options: render({ sort, limit: q.limit }), resolved: compiled.resolved, scopeApplied: warehouseScope(ctx.actor) ? 'Restricted to your warehouses' : 'All warehouses (global read)' },
    kind: 'rows' as const,
    rows,
  };
}

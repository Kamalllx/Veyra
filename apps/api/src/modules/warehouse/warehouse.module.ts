import type { z } from 'zod';
import {
  ACTIVE_TRANSFER_STATUSES,
  routeInputSchema,
  warehouseInputSchema,
  warehouseListQuerySchema,
  warehouseStatusChangeSchema,
  warehouseUpdateSchema,
  type RouteDto,
  type WarehouseDto,
} from '@veyra/contracts';
import { permissions } from '@veyra/domain';
import { type ApiRouter, idParams } from '../../platform/http/router.js';
import { AppError, conflict, forbidden, isDuplicateKeyError, notFound, versionConflict } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { recordEvents } from '../../platform/outbox.js';
import { escapeRegex, oid } from '../../platform/pagination.js';
import { runInTransaction, type TxSession } from '../../platform/uow.js';
import type { RequestContext } from '../../platform/request-context.js';
import { RouteLane, Warehouse, type RouteDoc, type WarehouseDoc } from './warehouse.models.js';
import { Inventory } from '../inventory/inventory.models.js';
import { Transfer } from '../transfer/transfer.models.js';
import { loadWarehouses, warehouseRef } from '../shared/refs.js';

export function toWarehouseDto(w: WarehouseDoc): WarehouseDto {
  return {
    id: w._id.toString(),
    code: w.code,
    name: w.name,
    type: w.type,
    address: { line1: w.address.line1 ?? '', city: w.address.city, state: w.address.state, country: w.address.country, postalCode: w.address.postalCode },
    geo: w.geo?.lat !== undefined ? { lat: w.geo.lat, lng: w.geo.lng } : undefined,
    capabilities: w.capabilities,
    contactName: w.contactName,
    contactEmail: w.contactEmail,
    notes: w.notes,
    status: w.status,
    version: w.version,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
  };
}

/**
 * Loads an ACTIVE warehouse inside a transaction and touches it. Archive also writes this
 * document, so a concurrent archive and stock command conflict and one of them retries —
 * preventing stock or transfers from landing on a warehouse being archived (write-skew guard).
 */
export async function touchActiveWarehouse(orgId: string, warehouseId: string, session: TxSession, label: string): Promise<WarehouseDoc> {
  const w = await Warehouse.findOneAndUpdate(
    { _id: oid(warehouseId), orgId: oid(orgId) },
    { $set: { lastActivityAt: new Date() } },
    { returnDocument: 'after', session },
  ).lean<WarehouseDoc>();
  if (!w) throw notFound(`${label} warehouse`);
  if (w.status !== 'ACTIVE') throw conflict(`${label} warehouse ${w.code} is archived`);
  return w;
}

export async function createWarehouse(ctx: RequestContext, input: z.infer<typeof warehouseInputSchema>): Promise<WarehouseDto> {
  if (!permissions.manageWarehouses(ctx.actor)) throw forbidden();
  try {
    return await runInTransaction(async (session) => {
      const [doc] = await Warehouse.create(
        [{ ...input, contactEmail: input.contactEmail || undefined, orgId: oid(ctx.actor.orgId), status: 'ACTIVE', version: 0 }],
        { session },
      );
      const w = doc!.toObject() as WarehouseDoc;
      await recordAudit(ctx, session, [
        { entityType: 'Warehouse', entityId: w._id, entityLabel: w.code, action: 'warehouse.create', toState: 'ACTIVE', warehouseIds: [w._id.toString()], metadata: { code: w.code, name: w.name, type: w.type } },
      ]);
      await recordEvents(ctx, session, [
        { type: 'WarehouseCreated', aggregateType: 'Warehouse', aggregateId: w._id.toString(), aggregateVersion: 0, warehouseIds: [w._id.toString()], payload: { code: w.code, name: w.name } },
      ]);
      return toWarehouseDto(w);
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict(`Warehouse code ${input.code} is already in use`);
    throw err;
  }
}

async function updateWarehouse(ctx: RequestContext, id: string, input: z.infer<typeof warehouseUpdateSchema>): Promise<WarehouseDto> {
  if (!permissions.manageWarehouses(ctx.actor)) throw forbidden();
  const { expectedVersion, ...changes } = input;
  return runInTransaction(async (session) => {
    const before = await Warehouse.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).session(session).lean();
    if (!before) throw notFound('Warehouse');
    const set: Record<string, unknown> = { ...changes };
    if (changes.contactEmail === '') set.contactEmail = undefined;
    const doc = await Warehouse.findOneAndUpdate(
      { _id: before._id, version: expectedVersion },
      { $set: set, $inc: { version: 1 } },
      { returnDocument: 'after', session, runValidators: true },
    ).lean<WarehouseDoc>();
    if (!doc) throw versionConflict(`Warehouse ${before.code}`);
    const changed = Object.keys(changes).filter((k) => JSON.stringify((before as unknown as Record<string, unknown>)[k]) !== JSON.stringify((changes as Record<string, unknown>)[k]));
    await recordAudit(ctx, session, [
      { entityType: 'Warehouse', entityId: doc._id, entityLabel: doc.code, action: 'warehouse.update', warehouseIds: [id], metadata: { changedFields: changed } },
    ]);
    await recordEvents(ctx, session, [
      { type: 'WarehouseUpdated', aggregateType: 'Warehouse', aggregateId: id, aggregateVersion: doc.version, warehouseIds: [id], payload: { changedFields: changed } },
    ]);
    return toWarehouseDto(doc);
  });
}

async function setWarehouseStatus(
  ctx: RequestContext,
  id: string,
  target: 'ACTIVE' | 'ARCHIVED',
  input: z.infer<typeof warehouseStatusChangeSchema>,
): Promise<WarehouseDto> {
  if (!permissions.manageWarehouses(ctx.actor)) throw forbidden();
  return runInTransaction(async (session) => {
    const w = await Warehouse.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).session(session).lean();
    if (!w) throw notFound('Warehouse');
    if (w.status === target) throw new AppError('INVALID_TRANSITION', `Warehouse is already ${target.toLowerCase()}`);
    if (target === 'ARCHIVED') {
      const activeTransfers = await Transfer.countDocuments({
        orgId: w.orgId,
        status: { $in: ACTIVE_TRANSFER_STATUSES },
        $or: [{ sourceWarehouseId: w._id }, { destinationWarehouseId: w._id }],
      }).session(session);
      if (activeTransfers > 0) throw conflict(`${w.code} has ${activeTransfers} active transfer(s); complete or cancel them before archiving`);
      const stocked = await Inventory.countDocuments({ orgId: w.orgId, warehouseId: w._id, onHand: { $gt: 0 } }).session(session);
      if (stocked > 0) throw conflict(`${w.code} still holds stock in ${stocked} position(s); transfer or adjust it out before archiving`);
    }
    const doc = await Warehouse.findOneAndUpdate(
      { _id: w._id, version: input.expectedVersion, status: w.status },
      { $set: { status: target, lastActivityAt: new Date() }, $inc: { version: 1 } },
      { returnDocument: 'after', session },
    ).lean<WarehouseDoc>();
    if (!doc) throw versionConflict(`Warehouse ${w.code}`);
    await recordAudit(ctx, session, [
      { entityType: 'Warehouse', entityId: doc._id, entityLabel: doc.code, action: target === 'ARCHIVED' ? 'warehouse.archive' : 'warehouse.reactivate', fromState: w.status, toState: target, warehouseIds: [id], metadata: { reason: input.reason } },
    ]);
    await recordEvents(ctx, session, [
      { type: target === 'ARCHIVED' ? 'WarehouseArchived' : 'WarehouseUpdated', aggregateType: 'Warehouse', aggregateId: id, aggregateVersion: doc.version, warehouseIds: [id], payload: { status: target } },
    ]);
    return toWarehouseDto(doc);
  });
}

async function toRouteDtos(orgId: string, routes: RouteDoc[]): Promise<RouteDto[]> {
  const ws = await loadWarehouses(orgId, routes.flatMap((r) => [r.sourceWarehouseId, r.destinationWarehouseId]));
  return routes.map((r) => ({
    id: r._id.toString(),
    source: warehouseRef(ws.get(r.sourceWarehouseId.toString()), r.sourceWarehouseId.toString()),
    destination: warehouseRef(ws.get(r.destinationWarehouseId.toString()), r.destinationWarehouseId.toString()),
    costPerUnitPaise: r.costPerUnitPaise,
    leadTimeHours: r.leadTimeHours,
    capabilities: r.capabilities,
    maxUnitsPerTransfer: r.maxUnitsPerTransfer,
    active: r.active,
    version: r.version,
    updatedAt: r.updatedAt.toISOString(),
  }));
}

export async function upsertRoute(ctx: RequestContext, input: z.infer<typeof routeInputSchema>): Promise<RouteDto> {
  if (!permissions.manageRoutes(ctx.actor)) throw forbidden();
  if (input.sourceWarehouseId === input.destinationWarehouseId) {
    throw new AppError('VALIDATION_FAILED', 'A route needs two different warehouses');
  }
  const doc = await runInTransaction(async (session) => {
    const count = await Warehouse.countDocuments({
      orgId: oid(ctx.actor.orgId),
      _id: { $in: [oid(input.sourceWarehouseId), oid(input.destinationWarehouseId)] },
    }).session(session);
    if (count !== 2) throw notFound('Warehouse');
    const route = await RouteLane.findOneAndUpdate(
      { orgId: oid(ctx.actor.orgId), sourceWarehouseId: oid(input.sourceWarehouseId), destinationWarehouseId: oid(input.destinationWarehouseId) },
      {
        $set: {
          costPerUnitPaise: input.costPerUnitPaise,
          leadTimeHours: input.leadTimeHours,
          capabilities: input.capabilities,
          maxUnitsPerTransfer: input.maxUnitsPerTransfer,
          active: input.active,
        },
        $inc: { version: 1 },
      },
      { upsert: true, returnDocument: 'after', session },
    ).lean<RouteDoc>();
    await recordAudit(ctx, session, [
      { entityType: 'Route', entityId: route!._id, action: 'route.upsert', warehouseIds: [input.sourceWarehouseId, input.destinationWarehouseId], metadata: { ...input } },
    ]);
    return route!;
  });
  return (await toRouteDtos(ctx.actor.orgId, [doc]))[0]!;
}

export function warehouseRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/warehouses',
    summary: 'List warehouses (network directory, visible to all signed-in users)',
    tags: ['Warehouses'],
    query: warehouseListQuerySchema,
    handler: async ({ ctx, query }) => {
      const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
      if (query.status !== 'ALL') filter.status = query.status;
      if (query.type) filter.type = query.type;
      if (query.q) {
        const rx = new RegExp(escapeRegex(query.q), 'i');
        filter.$or = [{ code: rx }, { name: rx }, { 'address.city': rx }];
      }
      const rows = await Warehouse.find(filter).sort({ code: 1 }).limit(500).lean<WarehouseDoc[]>();
      return { items: rows.map(toWarehouseDto) };
    },
  });
  api.route({
    method: 'get',
    path: '/warehouses/:id',
    summary: 'Get warehouse details',
    tags: ['Warehouses'],
    params: idParams,
    handler: async ({ ctx, params }) => {
      const w = await Warehouse.findOne({ _id: oid(params.id), orgId: oid(ctx.actor.orgId) }).lean<WarehouseDoc>();
      if (!w) throw notFound('Warehouse');
      const [positions, activeTransfers] = await Promise.all([
        Inventory.countDocuments({ orgId: w.orgId, warehouseId: w._id, onHand: { $gt: 0 } }),
        Transfer.countDocuments({
          orgId: w.orgId,
          status: { $in: ACTIVE_TRANSFER_STATUSES },
          $or: [{ sourceWarehouseId: w._id }, { destinationWarehouseId: w._id }],
        }),
      ]);
      return { ...toWarehouseDto(w), stats: { stockedPositions: positions, activeTransfers } };
    },
  });
  api.route({
    method: 'post',
    path: '/warehouses',
    summary: 'Create a warehouse (admin)',
    tags: ['Warehouses'],
    body: warehouseInputSchema,
    successStatus: 201,
    handler: async ({ ctx, body }) => createWarehouse(ctx, body),
  });
  api.route({
    method: 'patch',
    path: '/warehouses/:id',
    summary: 'Edit warehouse metadata (admin, optimistic concurrency)',
    tags: ['Warehouses'],
    params: idParams,
    body: warehouseUpdateSchema,
    handler: async ({ ctx, params, body }) => updateWarehouse(ctx, params.id, body),
  });
  api.route({
    method: 'post',
    path: '/warehouses/:id/archive',
    summary: 'Archive a warehouse with no stock and no active transfers',
    tags: ['Warehouses'],
    params: idParams,
    body: warehouseStatusChangeSchema,
    handler: async ({ ctx, params, body }) => setWarehouseStatus(ctx, params.id, 'ARCHIVED', body),
  });
  api.route({
    method: 'post',
    path: '/warehouses/:id/reactivate',
    summary: 'Reactivate an archived warehouse',
    tags: ['Warehouses'],
    params: idParams,
    body: warehouseStatusChangeSchema,
    handler: async ({ ctx, params, body }) => setWarehouseStatus(ctx, params.id, 'ACTIVE', body),
  });
  api.route({
    method: 'get',
    path: '/routes',
    summary: 'List configured route assumptions (cost and lead time per lane)',
    tags: ['Warehouses'],
    handler: async ({ ctx }) => {
      const rows = await RouteLane.find({ orgId: oid(ctx.actor.orgId) }).lean<RouteDoc[]>();
      const dtos = await toRouteDtos(ctx.actor.orgId, rows);
      return { items: dtos.sort((a, b) => a.source.code.localeCompare(b.source.code) || a.destination.code.localeCompare(b.destination.code)) };
    },
  });
  api.route({
    method: 'put',
    path: '/routes',
    summary: 'Create or update a route assumption (admin)',
    tags: ['Warehouses'],
    body: routeInputSchema,
    handler: async ({ ctx, body }) => upsertRoute(ctx, body),
  });
}

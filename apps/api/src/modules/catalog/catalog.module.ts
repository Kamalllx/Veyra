import type { z } from 'zod';
import {
  DEFAULT_SCALE,
  materialInputSchema,
  materialListQuerySchema,
  materialUpdateSchema,
  type MaterialDto,
} from '@veyra/contracts';
import { permissions } from '@veyra/domain';
import { type ApiRouter, idParams } from '../../platform/http/router.js';
import { AppError, conflict, forbidden, isDuplicateKeyError, notFound, versionConflict } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { recordEvents } from '../../platform/outbox.js';
import { cursorFrom, decodeCursor, escapeRegex, keysetFilter, oid } from '../../platform/pagination.js';
import { runInTransaction } from '../../platform/uow.js';
import type { RequestContext } from '../../platform/request-context.js';
import { Lot, Material, type MaterialDoc } from './material.models.js';

export function toMaterialDto(m: MaterialDoc): MaterialDto {
  return {
    id: m._id.toString(),
    sku: m.sku,
    name: m.name,
    category: m.category,
    description: m.description,
    uom: m.uom,
    scale: m.scale,
    trackingMode: m.trackingMode,
    specifications: (m.specifications ?? []).map((s) => ({ key: s.key, value: s.value })),
    handlingRequirements: m.handlingRequirements,
    defaultSafetyStock: m.defaultSafetyStock,
    defaultTargetStock: m.defaultTargetStock,
    freightFactorBp: m.freightFactorBp,
    active: m.active,
    version: m.version,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

export async function createMaterial(ctx: RequestContext, input: z.infer<typeof materialInputSchema>): Promise<MaterialDto> {
  if (!permissions.manageMaterials(ctx.actor)) throw forbidden();
  if (input.defaultTargetStock < input.defaultSafetyStock) {
    throw new AppError('VALIDATION_FAILED', 'Default target stock must be at least the default safety stock');
  }
  const scale = input.scale ?? DEFAULT_SCALE[input.uom];
  try {
    return await runInTransaction(async (session) => {
      const [doc] = await Material.create([{ ...input, scale, orgId: oid(ctx.actor.orgId), active: true, version: 0 }], { session });
      const m = doc!.toObject() as MaterialDoc;
      await recordAudit(ctx, session, [
        { entityType: 'Material', entityId: m._id, entityLabel: m.sku, action: 'material.create', metadata: { sku: m.sku, uom: m.uom, scale } },
      ]);
      await recordEvents(ctx, session, [
        { type: 'MaterialCreated', aggregateType: 'Material', aggregateId: m._id.toString(), aggregateVersion: 0, warehouseIds: [], payload: { sku: m.sku } },
      ]);
      return toMaterialDto(m);
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict(`SKU ${input.sku} already exists`);
    throw err;
  }
}

async function updateMaterial(ctx: RequestContext, id: string, input: z.infer<typeof materialUpdateSchema>): Promise<MaterialDto> {
  if (!permissions.manageMaterials(ctx.actor)) throw forbidden();
  const { expectedVersion, ...changes } = input;
  return runInTransaction(async (session) => {
    const before = await Material.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).session(session).lean<MaterialDoc>();
    if (!before) throw notFound('Material');
    const safety = changes.defaultSafetyStock ?? before.defaultSafetyStock;
    const target = changes.defaultTargetStock ?? before.defaultTargetStock;
    if (target < safety) throw new AppError('VALIDATION_FAILED', 'Default target stock must be at least the default safety stock');
    const doc = await Material.findOneAndUpdate(
      { _id: before._id, version: expectedVersion },
      { $set: changes, $inc: { version: 1 } },
      { returnDocument: 'after', session, runValidators: true },
    ).lean<MaterialDoc>();
    if (!doc) throw versionConflict(`Material ${before.sku}`);
    await recordAudit(ctx, session, [
      { entityType: 'Material', entityId: doc._id, entityLabel: doc.sku, action: changes.active === false ? 'material.deactivate' : 'material.update', metadata: { changedFields: Object.keys(changes) } },
    ]);
    return toMaterialDto(doc);
  });
}

export function catalogRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/materials',
    summary: 'Search the material catalog',
    tags: ['Materials'],
    query: materialListQuerySchema,
    handler: async ({ ctx, query }) => {
      const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
      if (query.active !== 'all') filter.active = query.active === 'true';
      if (query.category) filter.category = query.category;
      if (query.q) {
        const rx = new RegExp(escapeRegex(query.q), 'i');
        filter.$or = [{ sku: new RegExp(`^${escapeRegex(query.q.toUpperCase())}`) }, { name: rx }, { category: rx }];
      }
      const after = keysetFilter('sku', 'asc', decodeCursor(query.cursor), 'string');
      const finalFilter = Object.keys(after).length ? { $and: [filter, after] } : filter;
      const rows = await Material.find(finalFilter).sort({ sku: 1, _id: 1 }).limit(query.limit + 1).lean<MaterialDoc[]>();
      const hasMore = rows.length > query.limit;
      const items = rows.slice(0, query.limit);
      return {
        items: items.map(toMaterialDto),
        nextCursor: hasMore ? cursorFrom(items[items.length - 1]! as unknown as Record<string, unknown> & { _id: MaterialDoc['_id'] }, 'sku') : null,
      };
    },
  });
  api.route({
    method: 'get',
    path: '/materials/categories',
    summary: 'Distinct material categories',
    tags: ['Materials'],
    handler: async ({ ctx }) => ({ items: (await Material.distinct('category', { orgId: oid(ctx.actor.orgId) })).sort() }),
  });
  api.route({
    method: 'get',
    path: '/materials/:id',
    summary: 'Get a material',
    tags: ['Materials'],
    params: idParams,
    handler: async ({ ctx, params }) => {
      const m = await Material.findOne({ _id: oid(params.id), orgId: oid(ctx.actor.orgId) }).lean<MaterialDoc>();
      if (!m) throw notFound('Material');
      const lots = m.trackingMode === 'LOT' ? await Lot.find({ orgId: m.orgId, materialId: m._id }).sort({ createdAt: -1 }).limit(200).lean() : [];
      return { ...toMaterialDto(m), lots: lots.map((l) => ({ lotNumber: l.lotNumber, createdAt: l.createdAt.toISOString() })) };
    },
  });
  api.route({
    method: 'post',
    path: '/materials',
    summary: 'Create a material master record (admin)',
    tags: ['Materials'],
    body: materialInputSchema,
    successStatus: 201,
    handler: async ({ ctx, body }) => createMaterial(ctx, body),
  });
  api.route({
    method: 'patch',
    path: '/materials/:id',
    summary: 'Update a material (admin, optimistic concurrency)',
    tags: ['Materials'],
    params: idParams,
    body: materialUpdateSchema,
    handler: async ({ ctx, params, body }) => updateMaterial(ctx, params.id, body),
  });
}

import { Types } from 'mongoose';
import type { MaterialRef, WarehouseRef } from '@veyra/contracts';
import { Warehouse, type WarehouseDoc } from '../warehouse/warehouse.models.js';
import { Material, type MaterialDoc } from '../catalog/material.models.js';

export type WarehouseRow = Pick<WarehouseDoc, '_id' | 'code' | 'name' | 'status' | 'capabilities' | 'type' | 'address' | 'geo'>;
export type MaterialRow = Pick<
  MaterialDoc,
  '_id' | 'sku' | 'name' | 'uom' | 'scale' | 'category' | 'trackingMode' | 'handlingRequirements' | 'freightFactorBp' | 'active' | 'defaultSafetyStock' | 'defaultTargetStock'
>;

const uniqueIds = (ids: Iterable<Types.ObjectId | string>) =>
  [...new Set([...ids].map((i) => i.toString()))].map((i) => new Types.ObjectId(i));

export async function loadWarehouses(orgId: string, ids?: Iterable<Types.ObjectId | string>): Promise<Map<string, WarehouseRow>> {
  const filter: Record<string, unknown> = { orgId: new Types.ObjectId(orgId) };
  if (ids) filter._id = { $in: uniqueIds(ids) };
  const rows = await Warehouse.find(filter)
    .select({ code: 1, name: 1, status: 1, capabilities: 1, type: 1, address: 1, geo: 1 })
    .lean<WarehouseRow[]>();
  return new Map(rows.map((w) => [w._id.toString(), w]));
}

export async function loadMaterials(orgId: string, ids?: Iterable<Types.ObjectId | string>): Promise<Map<string, MaterialRow>> {
  const filter: Record<string, unknown> = { orgId: new Types.ObjectId(orgId) };
  if (ids) filter._id = { $in: uniqueIds(ids) };
  const rows = await Material.find(filter)
    .select({ sku: 1, name: 1, uom: 1, scale: 1, category: 1, trackingMode: 1, handlingRequirements: 1, freightFactorBp: 1, active: 1, defaultSafetyStock: 1, defaultTargetStock: 1 })
    .lean<MaterialRow[]>();
  return new Map(rows.map((m) => [m._id.toString(), m]));
}

export const warehouseRef = (w: WarehouseRow | undefined, id: string): WarehouseRef =>
  w ? { id: w._id.toString(), code: w.code, name: w.name } : { id, code: '???', name: 'Unknown warehouse' };

export const materialRef = (m: MaterialRow | undefined, id: string): MaterialRef =>
  m
    ? { id: m._id.toString(), sku: m.sku, name: m.name, uom: m.uom, scale: m.scale }
    : { id, sku: '???', name: 'Unknown material', uom: 'PCS', scale: 0 };

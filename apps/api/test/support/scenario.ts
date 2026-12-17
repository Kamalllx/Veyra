import { expect } from 'vitest';
import { Inventory } from '../../src/modules/inventory/inventory.models.js';
import { oid } from '../../src/platform/pagination.js';
import type { Client, Fixture } from './harness.js';

/**
 * Spec §9.4 seeded scenario for BRG-6205 (pieces):
 *   Pune 80 (safety 150, target 300) · Bengaluru 650 (safety 350, target 500) · Chennai 400 (safety 300, target 350)
 */
export async function seedPuneShortage(admin: Client, fx: Fixture): Promise<void> {
  const levels: [string, number, number, number][] = [
    [fx.warehouses.pnq, 80, 150, 300],
    [fx.warehouses.blr, 650, 350, 500],
    [fx.warehouses.maa, 400, 300, 350],
  ];
  for (const [w, qty, safety, target] of levels) {
    const res = await admin.post('/api/v1/inventory/adjustments', { warehouseId: w, materialId: fx.materials.bearing, type: 'OPENING_BALANCE', quantity: qty, reason: 'Seed scenario' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const pos = await Inventory.findOne({ warehouseId: oid(w), materialId: oid(fx.materials.bearing) }).lean();
    const p = await admin.put(`/api/v1/inventory/${pos!._id.toString()}/policy`, { safetyStock: safety, targetStock: target, expectedVersion: pos!.version });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
  }
}

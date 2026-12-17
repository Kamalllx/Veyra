import type { AdjustmentType, Role } from '@veyra/contracts';

/**
 * The authenticated principal performing an operation. Always derived server-side from the
 * session (or the service token for internal workers) — never from request bodies or model text.
 */
export interface Actor {
  userId: string;
  orgId: string;
  role: Role;
  name: string;
  warehouseIds: readonly string[];
  /** 'USER' for interactive sessions, 'AGENT' when an AI run acts on behalf of a user (read-only + proposals). */
  channel: 'USER' | 'AGENT' | 'SYSTEM';
}

export const hasGlobalRead = (actor: Actor): boolean =>
  actor.role === 'ADMIN' || actor.role === 'AUDITOR';

/** Returns null when the actor can see every warehouse, otherwise the explicit scope. */
export function warehouseScope(actor: Actor): readonly string[] | null {
  return hasGlobalRead(actor) ? null : actor.warehouseIds;
}

export function canReadWarehouse(actor: Actor, warehouseId: string): boolean {
  return hasGlobalRead(actor) || actor.warehouseIds.includes(warehouseId);
}

export function canReadTransfer(actor: Actor, sourceId: string, destinationId: string): boolean {
  return canReadWarehouse(actor, sourceId) || canReadWarehouse(actor, destinationId);
}

const isWriter = (actor: Actor) => actor.role !== 'AUDITOR';

export const permissions = {
  manageWarehouses: (actor: Actor) => actor.role === 'ADMIN',
  manageMaterials: (actor: Actor) => actor.role === 'ADMIN',
  manageRoutes: (actor: Actor) => actor.role === 'ADMIN',
  manageUsers: (actor: Actor) => actor.role === 'ADMIN',
  managePolicy: (actor: Actor) => actor.role === 'ADMIN',
  readAudit: (actor: Actor) => actor.role !== 'OPERATOR',
  replayEvents: (actor: Actor) => actor.role === 'ADMIN',

  adjustStock(actor: Actor, warehouseId: string, type: AdjustmentType): boolean {
    if (actor.channel === 'AGENT') return false;
    if (actor.role === 'ADMIN') return true;
    if (actor.role !== 'WAREHOUSE_MANAGER') return false;
    if (type === 'CORRECTION') return false;
    return actor.warehouseIds.includes(warehouseId);
  },

  setStockPolicy(actor: Actor, warehouseId: string): boolean {
    if (actor.channel === 'AGENT') return false;
    if (actor.role === 'ADMIN') return true;
    return actor.role === 'WAREHOUSE_MANAGER' && actor.warehouseIds.includes(warehouseId);
  },

  createTransfer(actor: Actor, sourceId: string, destinationId: string): boolean {
    if (!isWriter(actor) || actor.channel === 'AGENT') return false;
    if (actor.role === 'ADMIN') return true;
    return actor.warehouseIds.includes(sourceId) || actor.warehouseIds.includes(destinationId);
  },

  /** AI runs and proposals: any non-auditor can ask; proposal confirmation re-checks createTransfer. */
  useCopilot: (actor: Actor) => isWriter(actor),
  createProposal: (actor: Actor) => isWriter(actor),
  acknowledgeAlert(actor: Actor, warehouseId: string | undefined): boolean {
    if (!isWriter(actor)) return false;
    if (actor.role === 'ADMIN') return true;
    return warehouseId ? actor.warehouseIds.includes(warehouseId) : false;
  },
};

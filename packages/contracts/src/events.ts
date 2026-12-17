/**
 * Domain events written to the transactional outbox in the same MongoDB transaction as the
 * state change that produced them. Consumers must be idempotent: delivery is at-least-once and
 * may be out of order.
 */
export const EVENT_TYPES = [
  'WarehouseCreated',
  'WarehouseUpdated',
  'WarehouseArchived',
  'MaterialCreated',
  'InventoryAdjusted',
  'StockPolicyChanged',
  'TransferRequested',
  'TransferApproved',
  'StockReserved',
  'TransferRejected',
  'TransferCancelled',
  'ReservationReleased',
  'TransferDispatched',
  'TransferReceived',
  'DiscrepancyDetected',
  'DiscrepancyResolved',
  'TransferCompleted',
  'InventoryShortageDetected',
  'ProposalCreated',
  'ProposalConfirmed',
  'ProposalRejected',
  'PolicyUpdated',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const EVENT_SCHEMA_VERSION = 1;

export interface EventEnvelope<P = Record<string, unknown>> {
  eventId: string;
  type: EventType;
  schemaVersion: number;
  orgId: string;
  aggregateType: 'Warehouse' | 'Material' | 'Inventory' | 'Transfer' | 'Alert' | 'Proposal' | 'Policy';
  aggregateId: string;
  aggregateVersion: number;
  occurredAt: string;
  correlationId: string;
  actorId: string;
  /** Warehouses whose users may observe this event (used for live-update scoping). */
  warehouseIds: string[];
  payload: P;
}

/** Minimal shape pushed to browsers over Server-Sent Events: an invalidation hint, not data. */
export interface LiveEventDto {
  eventId: string;
  type: EventType;
  aggregateType: EventEnvelope['aggregateType'];
  aggregateId: string;
  occurredAt: string;
}

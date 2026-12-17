import type {
  ActionDescriptor,
  EventType,
  TransferAction,
  TransferStatus,
} from '@veyra/contracts';
import type { Actor } from '../actor.js';
import {
  allowedTransitions,
  findTransition,
  validateWorkflow,
  type TransitionDefinition,
  type WorkflowDefinition,
} from './engine.js';

/** How the acting user relates to a particular transfer. Derived server-side for each request. */
export type TransferRelation =
  | 'ADMIN'
  | 'SOURCE_MANAGER'
  | 'DESTINATION_MANAGER'
  | 'SOURCE_OPERATOR'
  | 'DESTINATION_OPERATOR'
  | 'REQUESTER';

export type TransferTransition = TransitionDefinition<
  TransferStatus,
  TransferAction,
  TransferRelation,
  EventType
>;
export type TransferWorkflow = WorkflowDefinition<
  TransferStatus,
  TransferAction,
  TransferRelation,
  EventType
>;

/**
 * Stock transfer workflow, version 1.
 *
 * Book stock semantics (ADR-002): on-hand at the source is debited — and the destination
 * credited — only on COMPLETE. Approval reserves; dispatch and receipt record physical
 * movement without touching book balances; a mismatched receipt holds the transfer in
 * DISCREPANCY with its reservation intact until resolved.
 */
export const transferWorkflowV1: TransferWorkflow = {
  id: 'stock-transfer',
  version: 1,
  initial: 'REQUESTED',
  states: [
    'REQUESTED',
    'APPROVED',
    'DISPATCHED',
    'RECEIVED',
    'DISCREPANCY',
    'COMPLETED',
    'REJECTED',
    'CANCELLED',
  ],
  terminal: ['COMPLETED', 'REJECTED', 'CANCELLED'],
  transitions: [
    {
      action: 'approve',
      from: ['REQUESTED'],
      to: ['APPROVED'],
      actors: ['SOURCE_MANAGER', 'ADMIN'],
      requiredFields: ['expectedVersion'],
      preconditions: [
        'Source and destination warehouses are active',
        'Every line has available stock (on-hand − reserved) at the source',
      ],
      stockEffect: 'RESERVE',
      stockEffectDescription: 'Reserves every line at the source atomically; all or nothing.',
      events: ['TransferApproved', 'StockReserved'],
      label: 'Approve & reserve',
      description: 'Reserve the requested quantities at the source warehouse.',
      tone: 'primary',
      requiresReason: false,
    },
    {
      action: 'reject',
      from: ['REQUESTED'],
      to: ['REJECTED'],
      actors: ['SOURCE_MANAGER', 'ADMIN'],
      requiredFields: ['expectedVersion', 'reason'],
      preconditions: [],
      stockEffect: 'NONE',
      stockEffectDescription: 'No stock effect.',
      events: ['TransferRejected'],
      label: 'Reject',
      description: 'Decline this request. A reason is recorded in the audit trail.',
      tone: 'danger',
      requiresReason: true,
    },
    {
      action: 'cancel',
      from: ['REQUESTED'],
      to: ['CANCELLED'],
      actors: ['REQUESTER', 'SOURCE_MANAGER', 'DESTINATION_MANAGER', 'ADMIN'],
      requiredFields: ['expectedVersion', 'reason'],
      preconditions: [],
      stockEffect: 'NONE',
      stockEffectDescription: 'No stock effect.',
      events: ['TransferCancelled'],
      label: 'Cancel request',
      description: 'Withdraw this request before it is approved.',
      tone: 'danger',
      requiresReason: true,
    },
    {
      action: 'cancel',
      from: ['APPROVED'],
      to: ['CANCELLED'],
      actors: ['SOURCE_MANAGER', 'ADMIN'],
      requiredFields: ['expectedVersion', 'reason'],
      preconditions: ['Goods have not been dispatched'],
      stockEffect: 'RELEASE',
      stockEffectDescription: 'Releases every reservation held by this transfer.',
      events: ['TransferCancelled', 'ReservationReleased'],
      label: 'Cancel & release',
      description: 'Cancel before dispatch and return reserved stock to available.',
      tone: 'danger',
      requiresReason: true,
    },
    {
      action: 'dispatch',
      from: ['APPROVED'],
      to: ['DISPATCHED'],
      actors: ['SOURCE_MANAGER', 'ADMIN'],
      requiredFields: ['expectedVersion'],
      preconditions: ['Active reservations cover every line'],
      stockEffect: 'NONE',
      stockEffectDescription:
        'Book stock unchanged; dispatched quantities are recorded as physically in transit.',
      events: ['TransferDispatched'],
      label: 'Mark dispatched',
      description: 'Record that the full quantity has physically left the source.',
      tone: 'primary',
      requiresReason: false,
    },
    {
      action: 'receive',
      from: ['DISPATCHED'],
      to: ['RECEIVED', 'DISCREPANCY'],
      actors: ['DESTINATION_MANAGER', 'DESTINATION_OPERATOR', 'ADMIN'],
      requiredFields: ['expectedVersion', 'lines[].receivedQuantity'],
      preconditions: ['A receipt count is supplied for every line'],
      stockEffect: 'NONE',
      stockEffectDescription:
        'Book stock unchanged; a count that differs from dispatch, or any damage, opens a discrepancy.',
      events: ['TransferReceived', 'DiscrepancyDetected'],
      label: 'Record receipt',
      description: 'Count what physically arrived at the destination.',
      tone: 'primary',
      requiresReason: false,
    },
    {
      action: 'resolve',
      from: ['DISCREPANCY'],
      to: ['RECEIVED'],
      actors: ['DESTINATION_MANAGER', 'ADMIN'],
      optionActors: { RECOUNT: ['DESTINATION_MANAGER', 'ADMIN'], ACCEPT_VARIANCE: ['ADMIN'] },
      requiredFields: ['expectedVersion', 'resolution', 'reason'],
      preconditions: [
        'RECOUNT: corrected counts equal the dispatched quantities with no damage',
        'ACCEPT_VARIANCE: admin only; accepted quantity cannot exceed dispatched quantity',
      ],
      stockEffect: 'NONE',
      stockEffectDescription:
        'Book stock unchanged until completion; an accepted variance is written off at completion.',
      events: ['DiscrepancyResolved'],
      label: 'Resolve discrepancy',
      description: 'Record a verified recount, or (admin) accept the variance as a transit loss.',
      tone: 'neutral',
      requiresReason: true,
    },
    {
      action: 'complete',
      from: ['RECEIVED'],
      to: ['COMPLETED'],
      actors: ['DESTINATION_MANAGER', 'ADMIN'],
      requiredFields: ['expectedVersion'],
      preconditions: ['Reservations are active and cover dispatched quantities'],
      stockEffect: 'RECONCILE',
      stockEffectDescription:
        'Atomically debits the source, releases its reservation and credits the destination, with balanced ledger entries.',
      events: ['TransferCompleted'],
      label: 'Complete & reconcile',
      description: 'Post the transfer to book stock at both warehouses.',
      tone: 'primary',
      requiresReason: false,
    },
  ],
};

const problems = validateWorkflow(transferWorkflowV1);
if (problems.length > 0) {
  throw new Error(`Invalid transfer workflow definition: ${problems.join('; ')}`);
}

export const CURRENT_TRANSFER_WORKFLOW_VERSION = 1;

const registry = new Map<number, TransferWorkflow>([[1, transferWorkflowV1]]);

/** Transfers snapshot their workflow version so future definitions never break in-flight requests. */
export function getTransferWorkflow(version: number): TransferWorkflow {
  const def = registry.get(version);
  if (!def) throw new Error(`Unknown transfer workflow version ${version}`);
  return def;
}

export interface TransferParties {
  sourceWarehouseId: string;
  destinationWarehouseId: string;
  requestedById: string;
}

export function transferRelations(actor: Actor, t: TransferParties): Set<TransferRelation> {
  const rel = new Set<TransferRelation>();
  if (actor.channel !== 'USER') return rel; // agents and system jobs never drive the workflow
  if (actor.role === 'AUDITOR') return rel;
  if (actor.role === 'ADMIN') rel.add('ADMIN');
  const atSource = actor.warehouseIds.includes(t.sourceWarehouseId);
  const atDestination = actor.warehouseIds.includes(t.destinationWarehouseId);
  if (actor.role === 'WAREHOUSE_MANAGER') {
    if (atSource) rel.add('SOURCE_MANAGER');
    if (atDestination) rel.add('DESTINATION_MANAGER');
  }
  if (actor.role === 'OPERATOR') {
    if (atSource) rel.add('SOURCE_OPERATOR');
    if (atDestination) rel.add('DESTINATION_OPERATOR');
  }
  if (t.requestedById === actor.userId && (actor.role === 'ADMIN' || atSource || atDestination)) {
    rel.add('REQUESTER');
  }
  return rel;
}

export function describeAllowedActions(
  workflowVersion: number,
  status: TransferStatus,
  actor: Actor,
  parties: TransferParties,
): ActionDescriptor[] {
  const def = getTransferWorkflow(workflowVersion);
  const relations = transferRelations(actor, parties);
  return allowedTransitions(def, status, relations).map((t) => ({
    action: t.action,
    label: t.label,
    description: t.description,
    tone: t.tone,
    requiresReason: t.requiresReason,
    stockEffect: t.stockEffectDescription,
  }));
}

export type TransitionCheck =
  | { ok: true; transition: TransferTransition; relations: Set<TransferRelation> }
  | { ok: false; reason: 'INVALID_TRANSITION' | 'FORBIDDEN'; message: string };

export function authorizeTransition(
  workflowVersion: number,
  action: TransferAction,
  status: TransferStatus,
  actor: Actor,
  parties: TransferParties,
  option?: string,
): TransitionCheck {
  const def = getTransferWorkflow(workflowVersion);
  const transition = findTransition(def, action, status);
  if (!transition) {
    return {
      ok: false,
      reason: 'INVALID_TRANSITION',
      message: `Cannot ${action} a transfer that is ${status}`,
    };
  }
  const relations = transferRelations(actor, parties);
  const actors =
    option && transition.optionActors?.[option] ? transition.optionActors[option] : transition.actors;
  if (!actors.some((r) => relations.has(r))) {
    return {
      ok: false,
      reason: 'FORBIDDEN',
      message: `You are not authorized to ${action}${option ? ` (${option})` : ''} this transfer`,
    };
  }
  return { ok: true, transition, relations };
}

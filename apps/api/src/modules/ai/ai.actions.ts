import { Schema, Types, model } from 'mongoose';
import { z } from 'zod';
import {
  ACTION_KINDS,
  ACTION_STATES,
  ADJUSTMENT_LABELS,
  UNTRACKED_LOT,
  createTransferInputSchema,
  decideActionSchema,
  formatQuantity,
  objectIdSchema,
  rejectActionSchema,
  stockAdjustmentInputSchema,
  transferActionInputSchemas,
  type ActionDraftDto,
  type ActionImpactDto,
  type ActionKind,
  type ActionState,
  type AdjustmentType,
  type Priority,
  type TransferAction,
} from '@veyra/contracts';
import { authorizeTransition, canReadTransfer, findTransition, getTransferWorkflow, permissions, type Actor } from '@veyra/domain';
import { AppError, forbidden, notFound } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { hashPayload } from '../../platform/idempotency.js';
import { logger } from '../../platform/logger.js';
import { metrics } from '../../platform/metrics.js';
import { oid } from '../../platform/pagination.js';
import type { ApiRouter } from '../../platform/http/router.js';
import { idParams } from '../../platform/http/router.js';
import type { RequestContext } from '../../platform/request-context.js';
import { User, type UserDoc } from '../identity/identity.models.js';
import { Material, type MaterialDoc } from '../catalog/material.models.js';
import { Warehouse, type WarehouseDoc } from '../warehouse/warehouse.models.js';
import { Inventory, type InventoryDoc } from '../inventory/inventory.models.js';
import { adjustStock, resolveLotKey } from '../inventory/inventory.module.js';
import { Transfer, type TransferDoc } from '../transfer/transfer.models.js';
import { createTransfer, executeTransferAction } from '../transfer/transfer.commands.js';

/**
 * Human-in-the-loop action drafts.
 *
 * The copilot can describe a state change but never perform one: draft_* tools validate the exact
 * command payload, preview its stock impact and route it to the people allowed to perform it. A
 * person then approves (or rejects) it, and the command runs under THAT person's identity through
 * the same use case, permissions, workflow rules, transaction and idempotency as the manual UI.
 */

/** Write-offs or issues above this share of on-hand stock always need an operations admin. */
export const LARGE_REMOVAL_SHARE = 0.2;
const SELF_TTL_MS = 30 * 60_000;
const ESCALATED_TTL_MS = 24 * 60 * 60_000;

interface Approver {
  id: string;
  name: string;
  role: string;
}

export interface ActionDraftDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  runId?: Types.ObjectId;
  kind: ActionKind;
  state: ActionState;
  title: string;
  details: { label: string; value: string }[];
  impacts: ActionImpactDto[];
  warnings: string[];
  /** The exact command input that approval executes. */
  payload: Record<string, unknown>;
  payloadHash: string;
  transferId?: Types.ObjectId;
  warehouseIds: string[];
  approval: { mode: 'SELF' | 'ESCALATED'; rule: string; reason: string; approverIds: string[]; approvers: Approver[] };
  requestedBy: Approver;
  decidedBy?: { id: string; name: string };
  decidedAt?: Date;
  decisionNote?: string;
  result?: { message: string; href?: string; transferNumber?: string };
  failure?: { code: string; message: string };
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const draftSchema = new Schema<ActionDraftDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    runId: Schema.Types.ObjectId,
    kind: { type: String, enum: ACTION_KINDS, required: true },
    state: { type: String, enum: ACTION_STATES, required: true },
    title: { type: String, required: true },
    details: { type: Schema.Types.Mixed, default: [] },
    impacts: { type: Schema.Types.Mixed, default: [] },
    warnings: { type: [String], default: [] },
    payload: { type: Schema.Types.Mixed, required: true },
    payloadHash: { type: String, required: true },
    transferId: Schema.Types.ObjectId,
    warehouseIds: { type: [String], default: [] },
    approval: { type: Schema.Types.Mixed, required: true },
    requestedBy: { type: Schema.Types.Mixed, required: true },
    decidedBy: Schema.Types.Mixed,
    decidedAt: Date,
    decisionNote: String,
    result: Schema.Types.Mixed,
    failure: Schema.Types.Mixed,
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
draftSchema.index({ orgId: 1, 'approval.approverIds': 1, state: 1, createdAt: -1 });
draftSchema.index({ orgId: 1, 'requestedBy.id': 1, createdAt: -1 });
draftSchema.index({ state: 1, expiresAt: 1 });
export const ActionDraft = model<ActionDraftDoc>('ActionDraft', draftSchema, 'ai_action_drafts');

// ------------------------------------------------------------------------------- helpers

const asUser = (actor: Actor): Actor => ({ ...actor, channel: 'USER' });
const actorOf = (u: UserDoc): Actor => ({
  userId: u._id.toString(),
  orgId: u.orgId.toString(),
  role: u.role,
  name: u.name,
  warehouseIds: u.warehouseIds.map(String),
  channel: 'USER',
});
const ROLE_WORDS: Record<string, string> = { ADMIN: 'Operations admin', WAREHOUSE_MANAGER: 'Warehouse manager', OPERATOR: 'Operator', AUDITOR: 'Auditor' };

async function eligibleUsers(orgId: string, test: (a: Actor) => boolean): Promise<Approver[]> {
  const users = await User.find({ orgId: oid(orgId), active: true }).sort({ role: 1, name: 1 }).lean<UserDoc[]>();
  return users.filter((u) => test(actorOf(u))).map((u) => ({ id: u._id.toString(), name: u.name, role: ROLE_WORDS[u.role] ?? u.role }));
}

/** SELF: the requester may do it, so only they confirm. ESCALATED: everyone else who may do it. */
async function route(ctx: RequestContext, test: (a: Actor) => boolean, rule: string, reasons: { self: string; escalated: string }) {
  const requester = asUser(ctx.actor);
  if (test(requester)) {
    return { mode: 'SELF' as const, rule, reason: reasons.self, approverIds: [requester.userId], approvers: [{ id: requester.userId, name: requester.name, role: ROLE_WORDS[requester.role] ?? requester.role }] };
  }
  const approvers = (await eligibleUsers(ctx.actor.orgId, test)).filter((a) => a.id !== requester.userId);
  if (approvers.length === 0) throw new AppError('FORBIDDEN', `Nobody in your organisation is currently allowed to do this (${rule.toLowerCase()})`);
  return { mode: 'ESCALATED' as const, rule, reason: reasons.escalated, approverIds: approvers.map((a) => a.id), approvers };
}

/** Converts a quantity stated in the material's unit of measure into integer base units. */
export function toBaseUnits(quantity: number, m: Pick<MaterialDoc, 'scale' | 'uom' | 'sku'>): number {
  const scaled = quantity * 10 ** m.scale;
  const base = Math.round(scaled);
  if (Math.abs(base - scaled) > 1e-6) throw new AppError('VALIDATION_FAILED', `${m.sku} is counted in ${m.uom} with at most ${m.scale} decimal place(s)`);
  if (!Number.isSafeInteger(base) || base < 0) throw new AppError('VALIDATION_FAILED', 'Quantity is out of range');
  return base;
}

const fmt = (n: number, m: Pick<MaterialDoc, 'scale' | 'uom'>) => `${formatQuantity(n, m.scale)} ${m.uom}`;

function parseOrFail<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new AppError('VALIDATION_FAILED', r.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ').slice(0, 400));
  return r.data;
}

async function loadWarehouse(orgId: string, id: string, label: string): Promise<WarehouseDoc> {
  const w = await Warehouse.findOne({ _id: oid(id), orgId: oid(orgId) }).lean<WarehouseDoc>();
  if (!w) throw notFound(`${label} warehouse`);
  if (w.status !== 'ACTIVE') throw new AppError('CONFLICT', `${w.code} is archived`);
  return w;
}

async function loadMaterial(orgId: string, id: string): Promise<MaterialDoc> {
  const m = await Material.findOne({ _id: oid(id), orgId: oid(orgId) }).lean<MaterialDoc>();
  if (!m) throw notFound('Material');
  if (!m.active) throw new AppError('CONFLICT', `${m.sku} is inactive`);
  return m;
}

const position = (orgId: string, warehouseId: Types.ObjectId | string, materialId: Types.ObjectId | string, lotKey: string) =>
  Inventory.findOne({ orgId: oid(orgId), warehouseId: oid(String(warehouseId)), materialId: oid(String(materialId)), lotKey }).lean<InventoryDoc>();

async function saveDraft(ctx: RequestContext, runId: Types.ObjectId | undefined, d: Omit<ActionDraftDoc, '_id' | 'orgId' | 'runId' | 'state' | 'payloadHash' | 'requestedBy' | 'expiresAt' | 'createdAt' | 'updatedAt'> & { _id?: Types.ObjectId }): Promise<ActionDraftDoc> {
  const now = new Date();
  const doc: ActionDraftDoc = {
    ...d,
    _id: d._id ?? new Types.ObjectId(),
    orgId: oid(ctx.actor.orgId),
    ...(runId ? { runId } : {}),
    state: 'PENDING',
    payloadHash: hashPayload({ kind: d.kind, payload: d.payload }),
    requestedBy: { id: ctx.actor.userId, name: ctx.actor.name, role: ctx.actor.role },
    expiresAt: new Date(now.getTime() + (d.approval.mode === 'SELF' ? SELF_TTL_MS : ESCALATED_TTL_MS)),
    createdAt: now,
    updatedAt: now,
  };
  await ActionDraft.create(doc);
  await recordAudit(ctx, null, [
    { entityType: 'ActionDraft', entityId: doc._id, entityLabel: doc.title.slice(0, 120), action: 'ai.action.drafted', warehouseIds: doc.warehouseIds, metadata: { kind: doc.kind, mode: doc.approval.mode, approvers: doc.approval.approvers.length, runId: runId?.toString() } },
  ]);
  metrics.increment('ai_actions_drafted', { kind: doc.kind, mode: doc.approval.mode });
  return doc;
}

// ------------------------------------------------------------------------------- drafting

export const draftTransferRequestInput = z.object({
  sourceWarehouseId: objectIdSchema,
  destinationWarehouseId: objectIdSchema,
  lines: z
    .array(
      z.object({
        materialId: objectIdSchema,
        quantity: z.number().positive().describe("Quantity in the material's unit of measure, exactly as the user stated it"),
        lotNumber: z.string().trim().max(40).optional(),
      }),
    )
    .min(1)
    .max(10),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'CRITICAL']).default('NORMAL'),
  neededBy: z.iso.datetime({ offset: true }).optional(),
  reason: z.string().trim().min(3).max(300),
});

export async function draftTransferRequest(ctx: RequestContext, runId: Types.ObjectId | undefined, input: z.infer<typeof draftTransferRequestInput>): Promise<ActionDraftDoc> {
  const orgId = ctx.actor.orgId;
  const [src, dst] = await Promise.all([loadWarehouse(orgId, input.sourceWarehouseId, 'Source'), loadWarehouse(orgId, input.destinationWarehouseId, 'Destination')]);
  const impacts: ActionImpactDto[] = [];
  const warnings: string[] = [];
  const lineRows: string[] = [];
  const lines: { materialId: string; quantity: number; lotNumber?: string }[] = [];
  for (const l of input.lines) {
    const m = await loadMaterial(orgId, l.materialId);
    const lotKey = resolveLotKey(m, l.lotNumber);
    const qty = toBaseUnits(l.quantity, m);
    if (qty <= 0) throw new AppError('VALIDATION_FAILED', 'Quantity must be positive');
    lines.push({ materialId: l.materialId, quantity: qty, ...(lotKey !== UNTRACKED_LOT ? { lotNumber: lotKey } : {}) });
    lineRows.push(`${m.sku}${lotKey !== UNTRACKED_LOT ? ` (lot ${lotKey})` : ''} × ${fmt(qty, m)}`);
    const [s, d] = await Promise.all([position(orgId, src._id, m._id, lotKey), position(orgId, dst._id, m._id, lotKey)]);
    const srcAvail = s ? s.onHand - s.reserved : 0;
    const dstAvail = d ? d.onHand - d.reserved : 0;
    impacts.push({ warehouse: src.code, material: m.sku, measure: 'Available after approval', before: fmt(srcAvail, m), after: fmt(srcAvail - qty, m), tone: srcAvail - qty < 0 ? 'danger' : s && srcAvail - qty < s.safetyStock ? 'warning' : undefined });
    impacts.push({ warehouse: dst.code, material: m.sku, measure: 'Available after completion', before: fmt(dstAvail, m), after: fmt(dstAvail + qty, m), tone: 'success' });
    if (qty > srcAvail) warnings.push(`${src.code} has only ${fmt(srcAvail, m)} of ${m.sku} available; the source manager will not be able to approve ${fmt(qty, m)} until stock arrives.`);
    else if (s && srcAvail - qty < s.safetyStock) warnings.push(`Moving ${fmt(qty, m)} leaves ${src.code} at ${fmt(srcAvail - qty, m)}, below its ${fmt(s.safetyStock, m)} safety stock for ${m.sku}.`);
  }
  const payload = parseOrFail(createTransferInputSchema, {
    sourceWarehouseId: input.sourceWarehouseId,
    destinationWarehouseId: input.destinationWarehouseId,
    priority: input.priority satisfies Priority,
    ...(input.neededBy ? { neededBy: input.neededBy } : {}),
    reason: input.reason,
    notes: `Drafted with the Veyra copilot for ${ctx.actor.name}.`,
    lines,
  });
  const approval = await route(ctx, (a) => permissions.createTransfer(a, input.sourceWarehouseId, input.destinationWarehouseId), `Anyone assigned to ${src.code} or ${dst.code}, or an operations admin`, {
    self: `You are allowed to raise transfers between ${src.code} and ${dst.code}.`,
    escalated: `You are not assigned to ${src.code} or ${dst.code}, so someone who is must raise it.`,
  });
  return saveDraft(ctx, runId, {
    kind: 'CREATE_TRANSFER',
    title: `Raise transfer request ${src.code} → ${dst.code}`,
    details: [
      { label: 'From', value: `${src.code} · ${src.name}` },
      { label: 'To', value: `${dst.code} · ${dst.name}` },
      { label: 'Lines', value: lineRows.join('; ') },
      { label: 'Priority', value: input.priority },
      ...(input.neededBy ? [{ label: 'Needed by', value: new Date(input.neededBy).toUTCString() }] : []),
      { label: 'Reason', value: input.reason },
      { label: 'What happens on approval', value: `A REQUESTED transfer is created. Nothing is reserved until the ${src.code} manager approves it.` },
    ],
    impacts,
    warnings,
    payload: payload as unknown as Record<string, unknown>,
    warehouseIds: [input.sourceWarehouseId, input.destinationWarehouseId],
    approval,
  });
}

export const DRAFTABLE_ADJUSTMENTS = ['DAMAGE_WRITE_OFF', 'GOODS_ISSUE', 'GOODS_RECEIPT', 'CYCLE_COUNT'] as const;

export const draftStockAdjustmentInput = z.object({
  warehouseId: objectIdSchema,
  materialId: objectIdSchema,
  lotNumber: z.string().trim().max(40).optional(),
  type: z.enum(DRAFTABLE_ADJUSTMENTS).describe('DAMAGE_WRITE_OFF for damaged/scrapped stock; GOODS_ISSUE for consumption; GOODS_RECEIPT for stock received from outside the network; CYCLE_COUNT to set the counted on-hand quantity'),
  quantity: z.number().min(0).describe("Quantity in the material's unit of measure. For CYCLE_COUNT, the counted on-hand quantity."),
  reason: z.string().trim().min(3).max(300),
});

export async function draftStockAdjustment(ctx: RequestContext, runId: Types.ObjectId | undefined, input: z.infer<typeof draftStockAdjustmentInput>): Promise<ActionDraftDoc> {
  const orgId = ctx.actor.orgId;
  const [w, m] = await Promise.all([loadWarehouse(orgId, input.warehouseId, 'Target'), loadMaterial(orgId, input.materialId)]);
  const lotKey = resolveLotKey(m, input.lotNumber);
  const qty = toBaseUnits(input.quantity, m);
  if (qty === 0 && input.type !== 'CYCLE_COUNT') throw new AppError('VALIDATION_FAILED', 'Quantity must be positive');
  const pos = await position(orgId, w._id, m._id, lotKey);
  const onHand = pos?.onHand ?? 0;
  const reserved = pos?.reserved ?? 0;
  const delta = input.type === 'CYCLE_COUNT' ? qty - onHand : input.type === 'GOODS_RECEIPT' ? qty : -qty;
  const removing = delta < 0 ? -delta : 0;
  const warnings: string[] = [];
  if (onHand + delta < reserved) {
    throw new AppError('INSUFFICIENT_STOCK', `${w.code} holds ${fmt(onHand, m)} of ${m.sku} with ${fmt(reserved, m)} reserved for approved transfers; at most ${fmt(Math.max(0, onHand - reserved), m)} can be removed.`);
  }
  if (pos && onHand + delta - reserved < pos.safetyStock) warnings.push(`Available stock of ${m.sku} at ${w.code} falls to ${fmt(onHand + delta - reserved, m)}, below the ${fmt(pos.safetyStock, m)} safety stock — the shortage radar will raise an alert.`);
  const large = removing > 0 && onHand > 0 && removing / onHand > LARGE_REMOVAL_SHARE;
  const largeRule = `Operations admin (removal is ${Math.round((removing / Math.max(onHand, 1)) * 100)}% of on-hand, above the ${LARGE_REMOVAL_SHARE * 100}% limit for warehouse managers)`;
  const approval = await route(
    ctx,
    (a) => permissions.adjustStock(a, input.warehouseId, input.type) && (!large || a.role === 'ADMIN'),
    large ? largeRule : `Warehouse manager of ${w.code} or an operations admin`,
    {
      self: large ? 'You are an operations admin; large removals are within your authority.' : `You manage ${w.code}, so you can post this adjustment.`,
      escalated: large
        ? `Removing ${fmt(removing, m)} of ${fmt(onHand, m)} on hand is a large write-off, which needs an operations admin.`
        : `Only the ${w.code} warehouse manager or an admin can post stock adjustments; your report is routed to them.`,
    },
  );
  const draftId = new Types.ObjectId();
  const payload = parseOrFail(stockAdjustmentInputSchema, {
    warehouseId: input.warehouseId,
    materialId: input.materialId,
    ...(lotKey !== UNTRACKED_LOT ? { lotNumber: lotKey } : {}),
    type: input.type,
    quantity: qty,
    reason: input.reason,
    reference: `COPILOT-${draftId.toString().slice(-8).toUpperCase()}`,
  });
  const label = ADJUSTMENT_LABELS[input.type as AdjustmentType];
  return saveDraft(ctx, runId, {
    _id: draftId,
    kind: 'STOCK_ADJUSTMENT',
    title: `${label}: ${m.sku} at ${w.code}`,
    details: [
      { label: 'Warehouse', value: `${w.code} · ${w.name}` },
      { label: 'Material', value: `${m.sku} · ${m.name}${lotKey !== UNTRACKED_LOT ? ` · lot ${lotKey}` : ''}` },
      { label: 'Adjustment', value: input.type === 'CYCLE_COUNT' ? `Counted ${fmt(qty, m)} (change ${delta >= 0 ? '+' : ''}${fmt(delta, m)})` : `${label} of ${fmt(qty, m)}` },
      { label: 'Reason', value: input.reason },
      { label: 'Ledger reference', value: String(payload.reference) },
    ],
    impacts: [
      { warehouse: w.code, material: m.sku, measure: 'On hand', before: fmt(onHand, m), after: fmt(onHand + delta, m), tone: delta < 0 ? 'warning' : 'success' },
      { warehouse: w.code, material: m.sku, measure: 'Available', before: fmt(onHand - reserved, m), after: fmt(onHand + delta - reserved, m), tone: pos && onHand + delta - reserved < pos.safetyStock ? 'danger' : undefined },
    ],
    warnings,
    payload: payload as unknown as Record<string, unknown>,
    warehouseIds: [input.warehouseId],
    approval,
  });
}

export const draftTransferActionInput = z.object({
  transferId: objectIdSchema.optional(),
  transferNumber: z.string().regex(/^TR-\d{4}-\d{6}$/).optional(),
  action: z.enum(['approve', 'reject', 'cancel', 'dispatch', 'receive', 'resolve', 'complete']),
  reason: z.string().trim().min(3).max(300).optional().describe('Required for reject, cancel and resolve'),
  comment: z.string().trim().max(300).optional(),
  carrier: z.string().trim().max(80).optional(),
  trackingReference: z.string().trim().max(80).optional(),
  vehicleNumber: z.string().trim().max(20).optional(),
  resolution: z.enum(['RECOUNT', 'ACCEPT_VARIANCE']).optional().describe('For resolve: RECOUNT when the recount matches dispatch, ACCEPT_VARIANCE to write off the difference'),
  receipt: z
    .array(
      z.object({
        sku: z.string().trim().min(1).max(40),
        lotNumber: z.string().trim().max(40).optional(),
        received: z.number().min(0).optional().describe('Units that arrived, in the unit of measure (defaults to the dispatched quantity)'),
        damaged: z.number().min(0).optional().describe('Of the units that arrived, how many are damaged'),
        note: z.string().trim().max(200).optional(),
      }),
    )
    .max(20)
    .optional()
    .describe('For receive: per-line counts. Lines not listed are received in full and undamaged.'),
}).refine((v) => v.transferId || v.transferNumber, 'Provide transferId or transferNumber');

const RELATION_WORDS: Record<string, (t: TransferDoc) => string> = {
  ADMIN: () => 'an operations admin',
  SOURCE_MANAGER: (t) => `the ${t.sourceCode} warehouse manager`,
  DESTINATION_MANAGER: (t) => `the ${t.destinationCode} warehouse manager`,
  SOURCE_OPERATOR: (t) => `a ${t.sourceCode} operator`,
  DESTINATION_OPERATOR: (t) => `a ${t.destinationCode} operator`,
  REQUESTER: () => 'the requester',
};

export async function draftTransferAction(ctx: RequestContext, runId: Types.ObjectId | undefined, input: z.infer<typeof draftTransferActionInput>): Promise<ActionDraftDoc> {
  const orgId = ctx.actor.orgId;
  const t = await Transfer.findOne({ orgId: oid(orgId), ...(input.transferId ? { _id: oid(input.transferId) } : { number: input.transferNumber }) }).lean<TransferDoc>();
  if (!t || !canReadTransfer(ctx.actor, t.sourceWarehouseId.toString(), t.destinationWarehouseId.toString())) throw notFound('Transfer');
  const action: TransferAction = input.action;
  const wf = getTransferWorkflow(t.workflowVersion);
  const transition = findTransition(wf, action, t.status);
  if (!transition) throw new AppError('INVALID_TRANSITION', `Cannot ${action} ${t.number} while it is ${t.status}`);
  const materials = new Map((await Material.find({ orgId: oid(orgId), _id: { $in: t.materialIds } }).lean<MaterialDoc[]>()).map((m) => [m._id.toString(), m]));
  const mat = (id: Types.ObjectId) => materials.get(id.toString())!;
  const impacts: ActionImpactDto[] = [];
  const warnings: string[] = [];
  const details: { label: string; value: string }[] = [
    { label: 'Transfer', value: `${t.number} · ${t.sourceCode} → ${t.destinationCode} · currently ${t.status}` },
    { label: 'Lines', value: t.lines.map((l) => `${l.sku} × ${fmt(l.dispatchedQuantity ?? l.quantity, mat(l.materialId))}`).join('; ') },
  ];
  let body: Record<string, unknown> = { expectedVersion: t.version };
  const needReason = () => {
    if (!input.reason) throw new AppError('VALIDATION_FAILED', `A reason is required to ${action} a transfer`);
    return input.reason;
  };
  const receiptLines = () =>
    t.lines.map((l) => {
      const m = mat(l.materialId);
      const c = input.receipt?.find((r) => r.sku.toUpperCase() === l.sku.toUpperCase() && (!r.lotNumber || r.lotNumber === l.lotKey));
      const dispatched = l.dispatchedQuantity ?? l.quantity;
      const received = c?.received !== undefined ? toBaseUnits(c.received, m) : dispatched;
      const damaged = c?.damaged !== undefined ? toBaseUnits(c.damaged, m) : 0;
      if (damaged > received) throw new AppError('VALIDATION_FAILED', `${l.sku}: damaged (${fmt(damaged, m)}) cannot exceed received (${fmt(received, m)})`);
      impacts.push({ warehouse: t.destinationCode, material: l.sku, measure: 'Received / damaged vs dispatched', before: fmt(dispatched, m), after: `${fmt(received, m)} / ${fmt(damaged, m)} damaged`, tone: received !== dispatched || damaged > 0 ? 'danger' : 'success' });
      if (received !== dispatched || damaged > 0) warnings.push(`${l.sku}: ${received < dispatched ? `${fmt(dispatched - received, m)} short` : received > dispatched ? `${fmt(received - dispatched, m)} over` : ''}${damaged > 0 ? `${received !== dispatched ? ', ' : ''}${fmt(damaged, m)} damaged` : ''} — the transfer will be held as a DISCREPANCY until a manager recounts or an admin accepts the variance.`);
      return { lineId: l.lineId, receivedQuantity: received, damagedQuantity: damaged, ...(c?.note ? { note: c.note } : {}) };
    });
  switch (action) {
    case 'approve': {
      body = { ...body, ...(input.comment ? { comment: input.comment } : {}) };
      for (const l of t.lines) {
        const m = mat(l.materialId);
        const p = await position(orgId, t.sourceWarehouseId, l.materialId, l.lotKey);
        const avail = p ? p.onHand - p.reserved : 0;
        impacts.push({ warehouse: t.sourceCode, material: l.sku, measure: 'Available (reserved on approval)', before: fmt(avail, m), after: fmt(avail - l.quantity, m), tone: avail < l.quantity ? 'danger' : p && avail - l.quantity < p.safetyStock ? 'warning' : undefined });
        if (avail < l.quantity) warnings.push(`${t.sourceCode} has only ${fmt(avail, m)} of ${l.sku} available; approval will fail with insufficient stock.`);
      }
      break;
    }
    case 'reject':
    case 'cancel':
      body = { ...body, reason: needReason() };
      break;
    case 'dispatch':
      body = { ...body, ...(input.carrier ? { carrier: input.carrier } : {}), ...(input.trackingReference ? { trackingReference: input.trackingReference } : {}), ...(input.vehicleNumber ? { vehicleNumber: input.vehicleNumber } : {}), ...(input.comment ? { comment: input.comment } : {}) };
      if (input.carrier) details.push({ label: 'Carrier', value: input.carrier });
      if (input.trackingReference) details.push({ label: 'LR / tracking', value: input.trackingReference });
      break;
    case 'receive':
      body = { ...body, lines: receiptLines(), ...(input.comment ? { comment: input.comment } : {}) };
      break;
    case 'resolve': {
      if (!input.resolution) throw new AppError('VALIDATION_FAILED', 'Choose a resolution: RECOUNT or ACCEPT_VARIANCE');
      body = { ...body, resolution: input.resolution, reason: needReason() };
      if (input.resolution === 'RECOUNT') body.lines = receiptLines();
      details.push({ label: 'Resolution', value: input.resolution === 'RECOUNT' ? 'Recount — counts must now match dispatch' : 'Accept variance — the shortfall/damage is written off at completion' });
      break;
    }
    case 'complete':
      body = { ...body, ...(input.comment ? { comment: input.comment } : {}) };
      for (const l of t.lines) {
        const m = mat(l.materialId);
        const accepted = l.acceptedQuantity ?? l.receivedQuantity ?? l.dispatchedQuantity ?? l.quantity;
        const [s, d] = await Promise.all([position(orgId, t.sourceWarehouseId, l.materialId, l.lotKey), position(orgId, t.destinationWarehouseId, l.materialId, l.lotKey)]);
        const out = l.dispatchedQuantity ?? l.quantity;
        impacts.push({ warehouse: t.sourceCode, material: l.sku, measure: 'On hand', before: fmt(s?.onHand ?? 0, m), after: fmt((s?.onHand ?? 0) - out, m) });
        impacts.push({ warehouse: t.destinationCode, material: l.sku, measure: 'On hand', before: fmt(d?.onHand ?? 0, m), after: fmt((d?.onHand ?? 0) + accepted, m), tone: 'success' });
      }
      break;
  }
  if (input.reason && (action === 'reject' || action === 'cancel' || action === 'resolve')) details.push({ label: 'Reason', value: input.reason });
  details.push({ label: 'Stock effect', value: transition.stockEffectDescription });
  const payload = parseOrFail(transferActionInputSchemas[action], body);
  const parties = { sourceWarehouseId: t.sourceWarehouseId.toString(), destinationWarehouseId: t.destinationWarehouseId.toString(), requestedById: t.requestedBy.id };
  const option = action === 'resolve' ? input.resolution : undefined;
  const actors = option && transition.optionActors?.[option] ? transition.optionActors[option] : transition.actors;
  const rule = [...new Set(actors.map((r) => RELATION_WORDS[r]?.(t) ?? r))].join(' or ');
  const approval = await route(ctx, (a) => authorizeTransition(t.workflowVersion, action, t.status, a, parties, option).ok, rule.charAt(0).toUpperCase() + rule.slice(1), {
    self: `The transfer workflow allows you to ${action} ${t.number}.`,
    escalated: `The transfer workflow only allows ${rule} to ${action}${option ? ` (${option.toLowerCase().replace('_', ' ')})` : ''} ${t.number}.`,
  });
  return saveDraft(ctx, runId, {
    kind: 'TRANSFER_ACTION',
    title: `${transition.label}: ${t.number}`,
    details,
    impacts,
    warnings,
    payload: { transferId: t._id.toString(), action, input: payload },
    transferId: t._id,
    warehouseIds: [t.sourceWarehouseId.toString(), t.destinationWarehouseId.toString()],
    approval,
  });
}

// ------------------------------------------------------------------------------- read model

const effectiveState = (d: Pick<ActionDraftDoc, 'state' | 'expiresAt'>): ActionState => (d.state === 'PENDING' && d.expiresAt.getTime() <= Date.now() ? 'EXPIRED' : d.state);

export function toActionDto(d: ActionDraftDoc, viewer: Actor): ActionDraftDto {
  const state = effectiveState(d);
  const pending = state === 'PENDING';
  return {
    id: d._id.toString(),
    ...(d.runId ? { runId: d.runId.toString() } : {}),
    kind: d.kind,
    state,
    title: d.title,
    details: d.details,
    impacts: d.impacts,
    warnings: d.warnings,
    approval: {
      mode: d.approval.mode,
      rule: d.approval.rule,
      reason: d.approval.reason,
      approvers: d.approval.approvers,
      canApprove: pending && viewer.channel === 'USER' && d.approval.approverIds.includes(viewer.userId),
      canReject: pending && viewer.channel === 'USER' && (d.approval.approverIds.includes(viewer.userId) || d.requestedBy.id === viewer.userId),
    },
    requestedBy: d.requestedBy,
    ...(d.decidedBy ? { decidedBy: d.decidedBy } : {}),
    ...(d.decidedAt ? { decidedAt: d.decidedAt.toISOString() } : {}),
    ...(d.decisionNote ? { decisionNote: d.decisionNote } : {}),
    ...(d.result ? { result: d.result } : {}),
    ...(d.failure ? { failure: d.failure } : {}),
    expiresAt: d.expiresAt.toISOString(),
    createdAt: d.createdAt.toISOString(),
  };
}

const canView = (d: ActionDraftDoc, a: Actor) => a.role === 'ADMIN' || d.requestedBy.id === a.userId || d.approval.approverIds.includes(a.userId);

async function getVisible(ctx: RequestContext, id: string): Promise<ActionDraftDoc> {
  const d = await ActionDraft.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).lean<ActionDraftDoc>();
  if (!d || !canView(d, ctx.actor)) throw notFound('Action');
  return d;
}

// ------------------------------------------------------------------------------- decisions

/** Runs the drafted command as the approving person. The draft id is the idempotency key. */
async function execute(ctx: RequestContext, d: ActionDraftDoc): Promise<NonNullable<ActionDraftDoc['result']>> {
  const exec: RequestContext = { ...ctx, actor: asUser(ctx.actor), idempotencyKey: `action-draft:${d._id.toString()}` };
  if (exec.actor.role === 'AUDITOR') throw forbidden();
  switch (d.kind) {
    case 'CREATE_TRANSFER': {
      const { result } = await createTransfer(exec, d.payload as z.infer<typeof createTransferInputSchema>);
      return { message: `Transfer ${result.number} created as ${result.status}`, href: `/transfers/${result.id}`, transferNumber: result.number };
    }
    case 'STOCK_ADJUSTMENT': {
      const { result } = await adjustStock(exec, d.payload as z.infer<typeof stockAdjustmentInputSchema>);
      return { message: `Posted to the ledger: ${result.inventory.warehouse.code} ${result.inventory.material.sku} now ${formatQuantity(result.inventory.onHand, result.inventory.material.scale)} ${result.inventory.material.uom} on hand`, href: `/inventory?materialId=${result.inventory.material.id}` };
    }
    case 'TRANSFER_ACTION': {
      const p = d.payload as { transferId: string; action: TransferAction; input: never };
      const { result } = await executeTransferAction(exec, p.transferId, p.action, p.input);
      return { message: `${result.number} is now ${result.status}`, href: `/transfers/${result.id}`, transferNumber: result.number };
    }
  }
}

export async function approveAction(ctx: RequestContext, id: string, note?: string): Promise<ActionDraftDto> {
  if (ctx.actor.channel !== 'USER') throw forbidden('Only a person can approve an action');
  const d = await getVisible(ctx, id);
  if (!d.approval.approverIds.includes(ctx.actor.userId)) throw forbidden(`This action needs approval from: ${d.approval.rule}`);
  if (hashPayload({ kind: d.kind, payload: d.payload }) !== d.payloadHash) throw new AppError('CONFLICT', 'The drafted action failed its integrity check');
  const now = new Date();
  const claimed = await ActionDraft.findOneAndUpdate(
    { _id: d._id, state: 'PENDING', expiresAt: { $gt: now } },
    { $set: { state: 'EXECUTING', decidedBy: { id: ctx.actor.userId, name: ctx.actor.name }, decidedAt: now, ...(note ? { decisionNote: note } : {}) } },
    { returnDocument: 'after' },
  ).lean<ActionDraftDoc>();
  if (!claimed) {
    const state = effectiveState(d);
    throw new AppError('CONFLICT', state === 'EXPIRED' ? 'This draft has expired — ask the copilot to prepare it again' : `This action is already ${state.toLowerCase()}`);
  }
  try {
    const result = await execute(ctx, claimed);
    const done = await ActionDraft.findOneAndUpdate({ _id: d._id }, { $set: { state: 'EXECUTED', result } }, { returnDocument: 'after' }).lean<ActionDraftDoc>();
    await recordAudit({ ...ctx, actor: asUser(ctx.actor) }, null, [
      { entityType: 'ActionDraft', entityId: d._id, entityLabel: d.title.slice(0, 120), action: 'ai.action.approved', fromState: 'PENDING', toState: 'EXECUTED', warehouseIds: d.warehouseIds, metadata: { kind: d.kind, requestedBy: d.requestedBy.name, mode: d.approval.mode, result: result.message, note } },
    ]);
    metrics.increment('ai_actions_executed', { kind: d.kind });
    return toActionDto(done!, ctx.actor);
  } catch (err) {
    const failure = err instanceof AppError ? { code: err.code, message: err.message } : { code: 'INTERNAL_ERROR', message: 'The action failed unexpectedly; nothing was changed' };
    if (!(err instanceof AppError)) logger.error({ err, draftId: id }, 'Action draft execution failed');
    await ActionDraft.updateOne({ _id: d._id }, { $set: { state: 'FAILED', failure } });
    await recordAudit({ ...ctx, actor: asUser(ctx.actor) }, null, [
      { entityType: 'ActionDraft', entityId: d._id, entityLabel: d.title.slice(0, 120), action: 'ai.action.failed', fromState: 'PENDING', toState: 'FAILED', warehouseIds: d.warehouseIds, metadata: { kind: d.kind, ...failure } },
    ]);
    throw err;
  }
}

export async function rejectAction(ctx: RequestContext, id: string, reason: string): Promise<ActionDraftDto> {
  if (ctx.actor.channel !== 'USER') throw forbidden();
  const d = await getVisible(ctx, id);
  if (!d.approval.approverIds.includes(ctx.actor.userId) && d.requestedBy.id !== ctx.actor.userId) throw forbidden();
  const updated = await ActionDraft.findOneAndUpdate(
    { _id: d._id, state: 'PENDING' },
    { $set: { state: 'REJECTED', decidedBy: { id: ctx.actor.userId, name: ctx.actor.name }, decidedAt: new Date(), decisionNote: reason } },
    { returnDocument: 'after' },
  ).lean<ActionDraftDoc>();
  if (!updated) throw new AppError('CONFLICT', `This action is already ${effectiveState(d).toLowerCase()}`);
  await recordAudit({ ...ctx, actor: asUser(ctx.actor) }, null, [
    { entityType: 'ActionDraft', entityId: d._id, entityLabel: d.title.slice(0, 120), action: d.requestedBy.id === ctx.actor.userId ? 'ai.action.withdrawn' : 'ai.action.rejected', fromState: 'PENDING', toState: 'REJECTED', warehouseIds: d.warehouseIds, metadata: { kind: d.kind, reason } },
  ]);
  return toActionDto(updated, ctx.actor);
}

export async function expireDrafts(): Promise<number> {
  const res = await ActionDraft.updateMany({ state: 'PENDING', expiresAt: { $lte: new Date() } }, { $set: { state: 'EXPIRED' } });
  return res.modifiedCount;
}

export function actionRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/ai/actions',
    summary: 'Copilot action drafts: awaiting your approval (inbox) or requested by you (mine). state=OPEN is pending only; DECIDED is anything decided in the last 24 hours.',
    tags: ['AI'],
    query: z.object({ box: z.enum(['inbox', 'mine']).default('inbox'), state: z.enum([...ACTION_STATES, 'OPEN', 'DECIDED']).default('OPEN'), limit: z.coerce.number().int().min(1).max(100).default(30) }),
    handler: async ({ ctx, query }) => {
      const filter: Record<string, unknown> = { orgId: oid(ctx.actor.orgId) };
      if (query.box === 'inbox') filter['approval.approverIds'] = ctx.actor.userId;
      else filter['requestedBy.id'] = ctx.actor.userId;
      if (query.state === 'OPEN') {
        filter.state = 'PENDING';
        filter.expiresAt = { $gt: new Date() };
      } else if (query.state === 'DECIDED') {
        filter.state = { $in: ['EXECUTED', 'REJECTED', 'FAILED'] };
        filter.decidedAt = { $gt: new Date(Date.now() - 24 * 3_600_000) };
      } else filter.state = query.state;
      const rows = await ActionDraft.find(filter).sort({ [query.state === 'DECIDED' ? 'decidedAt' : 'createdAt']: -1 }).limit(query.limit).lean<ActionDraftDoc[]>();
      return { items: rows.map((r) => toActionDto(r, ctx.actor)) };
    },
  });
  api.route({
    method: 'get',
    path: '/ai/actions/:id',
    summary: 'One action draft with impact preview and approval routing',
    tags: ['AI'],
    params: idParams,
    handler: async ({ ctx, params }) => toActionDto(await getVisible(ctx, params.id), ctx.actor),
  });
  api.route({
    method: 'post',
    path: '/ai/actions/:id/approve',
    summary: 'Approve and execute a drafted action as yourself (re-validated by the underlying command)',
    tags: ['AI'],
    params: idParams,
    body: decideActionSchema,
    handler: async ({ ctx, params, body }) => approveAction(ctx, params.id, body.note),
  });
  api.route({
    method: 'post',
    path: '/ai/actions/:id/reject',
    summary: 'Reject (approver) or withdraw (requester) a drafted action',
    tags: ['AI'],
    params: idParams,
    body: rejectActionSchema,
    handler: async ({ ctx, params, body }) => rejectAction(ctx, params.id, body.reason),
  });
}

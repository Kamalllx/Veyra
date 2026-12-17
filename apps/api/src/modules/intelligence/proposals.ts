import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import {
  UNTRACKED_LOT,
  formatPaise,
  formatQuantity,
  type CreateTransferInput,
  type ProposalDto,
  type ProposalState,
} from '@veyra/contracts';
import { donorFloor, permissions } from '@veyra/domain';
import { AppError, forbidden, notFound } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { recordEvents } from '../../platform/outbox.js';
import { executeIdempotent, stableStringify, type IdempotentResult } from '../../platform/idempotency.js';
import { oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import type { TxSession } from '../../platform/uow.js';
import { Inventory, type InventoryDoc } from '../inventory/inventory.models.js';
import { Material, type MaterialDoc } from '../catalog/material.models.js';
import { createTransferInTx } from '../transfer/transfer.commands.js';
import { getPolicy } from '../policy/policy.module.js';
import { loadMaterials, loadWarehouses, materialRef, warehouseRef } from '../shared/refs.js';
import { Proposal, type PlanDoc, type ProposalDoc } from './intelligence.models.js';
import { getPlan, planToDto } from './planning.js';

export function computePlanHash(p: Pick<ProposalDoc, 'planId' | 'materialId' | 'legs' | 'policyVersion' | 'inventoryVersions'>): string {
  return createHash('sha256')
    .update(
      stableStringify({
        planId: p.planId.toString(),
        materialId: p.materialId.toString(),
        legs: p.legs.map((l) => ({ s: l.sourceId, d: l.destinationId, q: l.quantity })),
        policyVersion: p.policyVersion,
        inventoryVersions: p.inventoryVersions,
      }),
    )
    .digest('hex');
}

export async function toProposalDtos(ctx: RequestContext, docs: ProposalDoc[]): Promise<ProposalDto[]> {
  const [ws, ms] = await Promise.all([
    loadWarehouses(ctx.actor.orgId, docs.flatMap((d) => d.legs.flatMap((l) => [l.sourceId, l.destinationId]))),
    loadMaterials(ctx.actor.orgId, docs.map((d) => d.materialId)),
  ]);
  return docs.map((d) => ({
    id: d._id.toString(),
    state: d.state,
    planId: d.planId.toString(),
    planHash: d.planHash,
    material: materialRef(ms.get(d.materialId.toString()), d.materialId.toString()),
    legs: d.legs.map((l) => ({
      legIndex: l.legIndex,
      source: warehouseRef(ws.get(l.sourceId), l.sourceId),
      destination: warehouseRef(ws.get(l.destinationId), l.destinationId),
      quantity: l.quantity,
      costPaise: l.costPaise,
      leadTimeHours: l.leadTimeHours,
      estimatedArrival: new Date(d.createdAt.getTime() + l.leadTimeHours * 3_600_000).toISOString(),
      sourceAvailableBefore: l.sourceAvailableBefore,
      sourceAvailableAfter: l.sourceAvailableBefore - d.legs.filter((x) => x.sourceId === l.sourceId).reduce((s, x) => s + x.quantity, 0),
      sourceFloor: l.sourceFloor,
      destinationProjectedBefore: l.destinationProjectedBefore,
      destinationProjectedAfter: l.destinationProjectedBefore + d.legs.filter((x) => x.destinationId === l.destinationId).reduce((s, x) => s + x.quantity, 0),
    })),
    totals: {
      quantity: d.legs.reduce((s, l) => s + l.quantity, 0),
      costPaise: d.legs.reduce((s, l) => s + l.costPaise, 0),
      maxLeadTimeHours: d.legs.reduce((m, l) => Math.max(m, l.leadTimeHours), 0),
    },
    rationale: d.rationale,
    assumptions: d.assumptions,
    policyVersion: d.policyVersion,
    createdBy: d.createdBy,
    agentRunId: d.agentRunId?.toString(),
    transferIds: d.transferIds.map(String),
    transferNumbers: d.transferNumbers,
    note: d.note,
    staleReason: d.staleReason,
    rejectionReason: d.rejectionReason,
    expiresAt: d.expiresAt.toISOString(),
    createdAt: d.createdAt.toISOString(),
    decidedAt: d.decidedAt?.toISOString(),
    decidedBy: d.decidedBy?.id ? d.decidedBy : undefined,
  }));
}

/** Expires overdue proposals (lazily on read and from the worker's maintenance job). */
export async function expireProposals(orgId?: string): Promise<number> {
  const res = await Proposal.updateMany(
    { ...(orgId ? { orgId: oid(orgId) } : {}), state: 'PROPOSED', expiresAt: { $lt: new Date() } },
    { $set: { state: 'EXPIRED', decidedAt: new Date() }, $inc: { version: 1 } },
  );
  return res.modifiedCount;
}

/**
 * Creates a proposal from server-computed plan legs. The model (or user) can only choose which
 * legs; quantities, sources and destinations come from the stored deterministic plan.
 */
export async function createProposal(
  ctx: RequestContext,
  input: { planId: string; legIndexes: number[]; note?: string | undefined },
  opts: { agentRunId?: Types.ObjectId } = {},
): Promise<ProposalDto> {
  if (!permissions.createProposal(ctx.actor)) throw forbidden('Auditors cannot create proposals');
  const plan: PlanDoc = await getPlan(ctx, input.planId);
  if (plan.expiresAt.getTime() < Date.now()) throw new AppError('PROPOSAL_EXPIRED', 'This plan has expired; re-run the analysis');
  const indexes = [...new Set(input.legIndexes)].sort((a, b) => a - b);
  const legs = indexes.map((i) => plan.legs.find((l) => l.legIndex === i));
  if (legs.some((l) => !l)) throw new AppError('VALIDATION_FAILED', 'Unknown plan leg selected');
  const { policy } = await getPolicy(ctx.actor.orgId);
  const planDto = planToDto(plan);
  const material = await Material.findById(plan.materialId).lean<MaterialDoc>();
  const fmt = (q: number) => `${formatQuantity(q, material!.scale)} ${material!.uom}`;
  const chosen = legs.map((l) => l!);
  const rationale = chosen.map((l) => {
    const leg = planDto.legs.find((x) => x.legIndex === l.legIndex)!;
    return `Move ${fmt(l.quantity)} ${material!.sku} ${leg.source.code} → ${leg.destination.code}: est. ${formatPaise(l.costPaise)}, ${l.leadTimeHours}h. ${leg.source.code} keeps ${fmt(leg.sourceAvailableAfter)} available (floor ${fmt(l.sourceFloor)}).`;
  });
  const unmet = planDto.totals.unmet;
  if (unmet > 0) rationale.push(`Plan leaves ${fmt(unmet)} unmet — no other eligible donor had surplus under current policy.`);
  rationale.push(`Computed by ${plan.algorithm === 'MIN_COST_FLOW' ? 'min-cost flow' : plan.algorithm === 'DIRECT' ? 'what-if simulation' : 'greedy allocation'} (${plan.optimality.toLowerCase().replace(/_/g, ' ')}) on a snapshot taken ${plan.createdAt.toISOString()}.`);
  const now = new Date();
  const doc: ProposalDoc = {
    _id: new Types.ObjectId(),
    orgId: oid(ctx.actor.orgId),
    state: 'PROPOSED',
    planId: plan._id,
    planHash: '',
    materialId: plan.materialId,
    legs: chosen,
    rationale,
    assumptions: planDto.assumptions,
    policyVersion: plan.policyVersion,
    inventoryVersions: plan.inventoryVersions,
    createdBy: { id: ctx.actor.userId, name: ctx.actor.name },
    ...(opts.agentRunId ? { agentRunId: opts.agentRunId } : {}),
    transferIds: [],
    transferNumbers: [],
    ...(input.note ? { note: input.note } : {}),
    version: 0,
    expiresAt: new Date(now.getTime() + policy.proposalTtlMinutes * 60_000),
    createdAt: now,
  };
  doc.planHash = computePlanHash(doc);
  // De-duplicate: the same actor re-proposing the same plan legs gets the existing open proposal.
  const existing = await Proposal.findOne({ orgId: doc.orgId, planHash: doc.planHash, 'createdBy.id': ctx.actor.userId, state: 'PROPOSED' }).lean<ProposalDoc>();
  if (existing && existing.expiresAt.getTime() > Date.now()) return (await toProposalDtos(ctx, [existing]))[0]!;
  await Proposal.create(doc);
  await recordAudit(ctx, null, [
    { entityType: 'Proposal', entityId: doc._id, action: 'proposal.create', toState: 'PROPOSED', warehouseIds: [...new Set(chosen.flatMap((l) => [l.sourceId, l.destinationId]))], metadata: { planId: input.planId, legs: chosen.length, agentRunId: opts.agentRunId?.toString() } },
  ]);
  return (await toProposalDtos(ctx, [doc]))[0]!;
}

/** Splits a quantity across lots at the source (largest available first) for lot-tracked materials. */
async function linesForLeg(session: TxSession, orgId: string, material: MaterialDoc, sourceId: string, quantity: number): Promise<CreateTransferInput['lines']> {
  if (material.trackingMode !== 'LOT') return [{ materialId: material._id.toString(), quantity }];
  const lots = await Inventory.find({ orgId: oid(orgId), warehouseId: oid(sourceId), materialId: material._id, lotKey: { $ne: UNTRACKED_LOT } })
    .session(session)
    .lean<InventoryDoc[]>();
  lots.sort((a, b) => b.onHand - b.reserved - (a.onHand - a.reserved) || a.lotKey.localeCompare(b.lotKey));
  const lines: CreateTransferInput['lines'] = [];
  let remaining = quantity;
  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, lot.onHand - lot.reserved);
    if (take > 0) {
      lines.push({ materialId: material._id.toString(), lotNumber: lot.lotKey, quantity: take });
      remaining -= take;
    }
  }
  return remaining > 0 ? [] : lines;
}

class StaleProposal extends Error {}

/**
 * Human confirmation. In one transaction: re-authorize, verify hash, expiry and current
 * feasibility (fresh stock, current policy floor), then create REQUESTED transfers through the
 * normal create command and mark the proposal CONFIRMED. Stock is NOT reserved here — the source
 * manager's approval still applies.
 */
export async function confirmProposal(ctx: RequestContext, id: string, planHash: string): Promise<IdempotentResult<ProposalDto>> {
  if (!permissions.createProposal(ctx.actor) || ctx.actor.channel !== 'USER') throw forbidden('Only a signed-in person can confirm a proposal');
  const current = await Proposal.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).lean<ProposalDoc>();
  if (!current) throw notFound('Proposal');
  if (current.state === 'PROPOSED' && current.expiresAt.getTime() < Date.now()) {
    await expireProposals(ctx.actor.orgId);
    throw new AppError('PROPOSAL_EXPIRED', 'This proposal has expired. Re-run the analysis to get a fresh plan.');
  }
  try {
    return await executeIdempotent(ctx, `proposal.confirm:${id}`, { planHash }, async (session) => {
      const p = await Proposal.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).session(session).lean<ProposalDoc>();
      if (!p) throw notFound('Proposal');
      if (p.state !== 'PROPOSED') throw new AppError('CONFLICT', `Proposal is already ${p.state.toLowerCase()}`);
      if (p.planHash !== planHash || computePlanHash(p) !== planHash) {
        throw new AppError('CONFLICT', 'The proposal you reviewed does not match the stored plan; reload and review again');
      }
      for (const leg of p.legs) {
        if (!permissions.createTransfer(ctx.actor, leg.sourceId, leg.destinationId)) {
          throw forbidden('You can only confirm proposals that move stock into or out of your warehouses');
        }
      }
      const { version: policyVersion, policy } = await getPolicy(ctx.actor.orgId);
      const material = await Material.findById(p.materialId).session(session).lean<MaterialDoc>();
      if (!material?.active) throw new StaleProposal('The material is no longer active');
      // Fresh feasibility on current book stock (per source, aggregated across legs and lots).
      const bySource = new Map<string, number>();
      for (const leg of p.legs) bySource.set(leg.sourceId, (bySource.get(leg.sourceId) ?? 0) + leg.quantity);
      const changedPositions: string[] = [];
      for (const [sourceId, qty] of bySource) {
        const positions = await Inventory.find({ orgId: p.orgId, warehouseId: oid(sourceId), materialId: p.materialId }).session(session).lean<InventoryDoc[]>();
        const available = positions.reduce((s, x) => s + x.onHand - x.reserved, 0);
        const floor = donorFloor(
          { safetyStock: Math.max(0, ...positions.map((x) => x.safetyStock)), targetStock: Math.max(0, ...positions.map((x) => x.targetStock)) },
          policy.donorFloorOfTargetBp,
        );
        for (const pos of positions) {
          const snap = p.inventoryVersions.find((v) => v.inventoryId === pos._id.toString());
          if (!snap || snap.version !== pos.version) changedPositions.push(pos._id.toString());
        }
        if (available - qty < floor) {
          const fmt = (q: number) => formatQuantity(q, material.scale);
          throw new StaleProposal(
            `Source stock changed since the plan: ${fmt(available)} now available, moving ${fmt(qty)} would breach the donor floor of ${fmt(floor)}`,
          );
        }
      }
      const transfers = [];
      for (const leg of p.legs) {
        const lines = await linesForLeg(session, ctx.actor.orgId, material, leg.sourceId, leg.quantity);
        if (lines.length === 0) throw new StaleProposal('Lot availability at the source changed; no lot combination covers the quantity');
        const t = await createTransferInTx(
          ctx,
          session,
          {
            sourceWarehouseId: leg.sourceId,
            destinationWarehouseId: leg.destinationId,
            priority: 'HIGH',
            reason: `Rebalancing proposal ${p._id.toString().slice(-6).toUpperCase()}`,
            notes: p.rationale.join('\n'),
            lines,
          },
          { proposalId: p._id },
        );
        transfers.push(t);
      }
      const updated = await Proposal.findOneAndUpdate(
        { _id: p._id, state: 'PROPOSED', version: p.version },
        {
          $set: {
            state: 'CONFIRMED',
            transferIds: transfers.map((t) => t._id),
            transferNumbers: transfers.map((t) => t.number),
            decidedAt: new Date(),
            decidedBy: { id: ctx.actor.userId, name: ctx.actor.name },
          },
          $inc: { version: 1 },
        },
        { returnDocument: 'after', session },
      ).lean<ProposalDoc>();
      if (!updated) throw new AppError('CONFLICT', 'Proposal was decided concurrently');
      const warehouseIds = [...new Set(p.legs.flatMap((l) => [l.sourceId, l.destinationId]))];
      await recordAudit(ctx, session, [
        {
          entityType: 'Proposal',
          entityId: p._id,
          action: 'proposal.confirm',
          fromState: 'PROPOSED',
          toState: 'CONFIRMED',
          warehouseIds,
          metadata: {
            transfers: transfers.map((t) => t.number),
            policyVersionAtPlan: p.policyVersion,
            policyVersionNow: policyVersion,
            positionsChangedSincePlan: changedPositions.length,
            agentRunId: p.agentRunId?.toString(),
          },
        },
      ]);
      await recordEvents(ctx, session, [
        { type: 'ProposalConfirmed', aggregateType: 'Proposal', aggregateId: p._id.toString(), aggregateVersion: updated.version, warehouseIds, payload: { transferIds: transfers.map((t) => t._id.toString()), agentRunId: p.agentRunId?.toString() } },
      ]);
      return (await toProposalDtos(ctx, [updated]))[0]!;
    });
  } catch (err) {
    if (err instanceof StaleProposal) {
      await Proposal.updateOne({ _id: oid(id), state: 'PROPOSED' }, { $set: { state: 'STALE', staleReason: err.message, decidedAt: new Date() }, $inc: { version: 1 } });
      throw new AppError('PROPOSAL_STALE', `${err.message}. Re-run the analysis for a fresh proposal.`);
    }
    throw err;
  }
}

export async function rejectProposal(ctx: RequestContext, id: string, reason: string): Promise<ProposalDto> {
  if (!permissions.createProposal(ctx.actor)) throw forbidden();
  const updated = await Proposal.findOneAndUpdate(
    { _id: oid(id), orgId: oid(ctx.actor.orgId), state: 'PROPOSED' },
    { $set: { state: 'REJECTED', rejectionReason: reason, decidedAt: new Date(), decidedBy: { id: ctx.actor.userId, name: ctx.actor.name } }, $inc: { version: 1 } },
    { returnDocument: 'after' },
  ).lean<ProposalDoc>();
  if (!updated) throw new AppError('CONFLICT', 'Only open proposals can be rejected');
  await recordAudit(ctx, null, [{ entityType: 'Proposal', entityId: updated._id, action: 'proposal.reject', fromState: 'PROPOSED', toState: 'REJECTED', metadata: { reason } }]);
  return (await toProposalDtos(ctx, [updated]))[0]!;
}

export async function listProposals(ctx: RequestContext, state: ProposalState | 'ALL', limit: number): Promise<ProposalDto[]> {
  await expireProposals(ctx.actor.orgId);
  const rows = await Proposal.find({ orgId: oid(ctx.actor.orgId), ...(state !== 'ALL' ? { state } : {}) })
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean<ProposalDoc[]>();
  return toProposalDtos(ctx, rows);
}

export async function getProposal(ctx: RequestContext, id: string): Promise<ProposalDto> {
  await expireProposals(ctx.actor.orgId);
  const p = await Proposal.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).lean<ProposalDoc>();
  if (!p) throw notFound('Proposal');
  return (await toProposalDtos(ctx, [p]))[0]!;
}


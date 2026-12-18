import { type Types } from 'mongoose';
import { z } from 'zod';
import {
  OBJECTIVES,
  UNTRACKED_LOT,
  formatPaise,
  formatQuantity,
  objectIdSchema,
  positiveQuantitySchema,
  transferStatusSchema,
} from '@veyra/contracts';
import { canReadTransfer, classifyHealth, donorFloor, getTransferWorkflow, CURRENT_TRANSFER_WORKFLOW_VERSION } from '@veyra/domain';
import { inboundWithin } from '@veyra/optimization';
import { ToolRegistry, type ToolDefinition, type ToolOutcome } from '@veyra/ai-orchestration';
import { AppError } from '../../platform/errors.js';
import { escapeRegex, oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { Material, type MaterialDoc } from '../catalog/material.models.js';
import { Warehouse, type WarehouseDoc } from '../warehouse/warehouse.models.js';
import { Transfer, type TransferDoc } from '../transfer/transfer.models.js';
import { buildTransferFilter, toTransferSummaries, transferTimeline } from '../transfer/transfer.queries.js';
import { Alert, type AlertDoc } from '../intelligence/intelligence.models.js';
import { toAlertDtos } from '../intelligence/radar.js';
import { buildMaterialSnapshot, comparePlans, createRebalancePlan, runSimulation } from '../intelligence/planning.js';
import { createProposal } from '../intelligence/proposals.js';
import { getPolicy } from '../policy/policy.module.js';
import { traceability } from '../analytics/analytics.module.js';
import { captureDataAccess } from '../../platform/data-access.js';
import { AgentRun, type AgentRunDoc } from './ai.models.js';
import {
  draftStockAdjustment,
  draftStockAdjustmentInput,
  draftTransferAction,
  draftTransferActionInput,
  draftTransferRequest,
  draftTransferRequestInput,
  type ActionDraftDoc,
} from './ai.actions.js';
import { queryRecordsInput, runRecordQuery } from './ai.query.js';

/** Execution context for tools: the human's authority, narrowed to the AGENT channel. */
export interface AgentToolContext {
  request: RequestContext;
  runId: Types.ObjectId;
  dashboard: (ctx: RequestContext) => Promise<unknown>;
}

const qty = (n: number, m: Pick<MaterialDoc, 'scale' | 'uom'>) => `${formatQuantity(n, m.scale)} ${m.uom}`;

/** Free text from operational records is untrusted: bounded, de-controlled and labelled as such. */
const untrusted = (s: string | undefined) => (s ? s.replace(/\p{Cc}+/gu, ' ').slice(0, 200) : undefined);

/** Binds tool definitions to the agent context type so inputs and ctx are fully typed. */
const tool = <S extends z.ZodType>(def: ToolDefinition<AgentToolContext, S>) => def as unknown as ToolDefinition<AgentToolContext>;

const fail = (code: string, message: string): ToolOutcome => ({ ok: false, code, message });

async function guard(fn: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AppError) return fail(err.code, err.message);
    throw err;
  }
}

/** Every tool runs inside a data-access scope so the user sees the exact database operations. */
function instrumented(def: ToolDefinition<AgentToolContext>): ToolDefinition<AgentToolContext> {
  return {
    ...def,
    run: async (ctx, input) => {
      const { value, dataAccess } = await captureDataAccess(() => def.run(ctx, input));
      return { ...value, dataAccess };
    },
  };
}

/** Evidence + model result for a drafted action. Never claims execution. */
function draftOutcome(d: ActionDraftDoc): ToolOutcome {
  const data = {
    id: d._id.toString(),
    kind: d.kind,
    state: d.state,
    title: d.title,
    details: d.details,
    impacts: d.impacts,
    warnings: d.warnings,
    approval: { mode: d.approval.mode, rule: d.approval.rule, reason: d.approval.reason, approvers: d.approval.approvers.map((a) => `${a.name} (${a.role})`) },
    expiresAt: d.expiresAt.toISOString(),
    executed: false,
  };
  return {
    ok: true,
    result: {
      ...data,
      note:
        d.approval.mode === 'SELF'
          ? 'Draft shown to the user as an approval card. The user who asked is allowed to do this and approves it themselves in the card — do not say anyone else must approve. Nothing has changed yet.'
          : `Draft routed for approval to: ${data.approval.approvers.join(', ')}. Nothing has changed yet.`,
    },
    evidence: [{ kind: 'ACTION' as const, label: d.title, data }],
    summary: `Drafted "${d.title}" — awaiting ${d.approval.mode === 'SELF' ? 'your approval' : `approval by ${d.approval.rule.toLowerCase()}`}`,
    actionIds: [d._id.toString()],
  };
}


export function buildToolRegistry(): ToolRegistry<AgentToolContext> {
  const registry = new ToolRegistry<AgentToolContext>();
  const defs: ToolDefinition<AgentToolContext>[] = [
    tool({
      name: 'find_materials',
      description: 'Search the material catalog by SKU, name or category. Returns up to maxResults candidates; ask the user to choose if several match.',
      input: z.object({ phrase: z.string().trim().min(2).max(80), maxResults: z.number().int().min(1).max(10).default(5) }),
      run: (ctx, input) =>
        guard(async () => {
          const rx = new RegExp(escapeRegex(input.phrase), 'i');
          const words = input.phrase.split(/\s+/).filter((w) => w.length > 2).map((w) => new RegExp(escapeRegex(w.replace(/s$/i, '')), 'i'));
          const rows = await Material.find({
            orgId: oid(ctx.request.actor.orgId),
            active: true,
            $or: [{ sku: rx }, { name: rx }, { category: rx }, ...words.flatMap((w) => [{ name: w }, { category: w }])],
          })
            .sort({ sku: 1 })
            .limit(input.maxResults)
            .lean<MaterialDoc[]>();
          const matches = rows.map((m) => ({ id: m._id.toString(), sku: m.sku, name: m.name, category: m.category, uom: m.uom, lotTracked: m.trackingMode === 'LOT' }));
          return {
            ok: true,
            result: { matches, note: matches.length > 1 ? 'Several materials match. If the user asked about a category or family, cover all of them; ask which one only when they clearly meant a single item.' : undefined },
            evidence: matches.map((m) => ({ kind: 'MATERIAL' as const, label: `${m.sku} — ${m.name}`, data: m })),
            summary: matches.length ? `${matches.length} material(s) match "${input.phrase}"` : `No material matches "${input.phrase}"`,
          };
        }),
    }),
    tool({
      name: 'list_warehouses',
      description: 'List warehouses (code, name, city, status, handling capabilities). Optional search by code, name or city.',
      input: z.object({ search: z.string().trim().max(60).optional() }),
      run: (ctx, input) =>
        guard(async () => {
          const filter: Record<string, unknown> = { orgId: oid(ctx.request.actor.orgId) };
          if (input.search) {
            const rx = new RegExp(escapeRegex(input.search), 'i');
            filter.$or = [{ code: rx }, { name: rx }, { 'address.city': rx }];
          }
          const rows = await Warehouse.find(filter).sort({ code: 1 }).limit(50).lean<WarehouseDoc[]>();
          const warehouses = rows.map((w) => ({ id: w._id.toString(), code: w.code, name: w.name, city: w.address.city, status: w.status, capabilities: w.capabilities }));
          return {
            ok: true,
            result: { warehouses },
            evidence: [{ kind: 'WAREHOUSE' as const, label: `${warehouses.length} warehouse(s)`, href: '/warehouses', data: { warehouses } }],
            summary: `${warehouses.length} warehouse(s) found`,
          };
        }),
    }),
    tool({
      name: 'get_inventory_snapshot',
      description: 'Network stock position for one material: on-hand, reserved, available, confirmed inbound, projection, safety/target, donor floor and surplus per warehouse. Optionally filter to one warehouse.',
      input: z.object({ materialId: objectIdSchema, warehouseId: objectIdSchema.optional() }),
      run: (ctx, input) =>
        guard(async () => {
          const snap = await buildMaterialSnapshot(ctx.request.actor.orgId, input.materialId);
          const m = snap.material;
          const rows = snap.nodes
            .filter((n) => (!input.warehouseId || n.ref.id === input.warehouseId) && (n.onHand > 0 || n.safetyStock > 0 || n.targetStock > 0 || n.inbound.length > 0))
            .map((n) => {
              const available = n.onHand - n.reserved;
              const inbound = inboundWithin(n, snap.policy.projectionHorizonHours);
              const floor = donorFloor(n, snap.policy.donorFloorOfTargetBp);
              return {
                warehouseId: n.ref.id,
                warehouse: n.ref.code,
                active: n.active,
                onHand: n.onHand,
                reserved: n.reserved,
                available,
                inboundWithinHorizon: inbound,
                projected: available + inbound,
                safetyStock: n.safetyStock,
                targetStock: n.targetStock,
                donorFloor: floor,
                surplus: Math.max(0, available - floor),
                health: classifyHealth(available, n, snap.policy.excessMultiplierBp),
                display: {
                  onHand: qty(n.onHand, m),
                  reserved: qty(n.reserved, m),
                  available: qty(available, m),
                  inbound: qty(inbound, m),
                  safetyStock: qty(n.safetyStock, m),
                  targetStock: qty(n.targetStock, m),
                },
              };
            });
          const data = { id: m._id.toString(), sku: m.sku, name: m.name, uom: m.uom, scale: m.scale, takenAt: snap.takenAt.toISOString(), policyVersion: snap.policyVersion, horizonHours: snap.policy.projectionHorizonHours, rows };
          return {
            ok: true,
            result: data,
            evidence: [{ kind: 'INVENTORY' as const, label: `${m.sku} stock across ${rows.length} warehouse(s)`, href: `/inventory?materialId=${m._id.toString()}`, data }],
            summary: `${m.sku}: ${rows.filter((r) => r.health === 'LOW' || r.health === 'CRITICAL' || r.health === 'OUT').length} position(s) below safety stock`,
          };
        }),
    }),
    tool({
      name: 'list_active_transfers',
      description: 'Active transfers visible to the user, optionally filtered by material, warehouse, status or overdue.',
      input: z.object({
        materialId: objectIdSchema.optional(),
        warehouseId: objectIdSchema.optional(),
        status: transferStatusSchema.optional(),
        overdueOnly: z.boolean().default(false),
        limit: z.number().int().min(1).max(20).default(10),
      }),
      run: (ctx, input) =>
        guard(async () => {
          const { policy } = await getPolicy(ctx.request.actor.orgId);
          const filter = buildTransferFilter(
            ctx.request,
            { status: input.status ?? 'ACTIVE', warehouseId: input.warehouseId, materialId: input.materialId, overdue: input.overdueOnly ? 'true' : undefined, direction: 'ANY', sort: 'createdAt', order: 'desc', limit: input.limit },
            policy.overdueGraceHours,
          );
          const docs = await Transfer.find(filter).sort({ createdAt: -1 }).limit(input.limit).lean<TransferDoc[]>();
          const items = await toTransferSummaries(ctx.request, docs);
          const transfers = items.map((t, i) => ({
            id: t.id,
            number: t.number,
            status: t.status,
            priority: t.priority,
            source: t.source.code,
            destination: t.destination.code,
            lines: t.lines.map((l) => ({ sku: l.material.sku, quantity: `${formatQuantity(l.quantity, l.material.scale)} ${l.material.uom}` })),
            neededBy: t.neededBy,
            overdue: t.overdue,
            createdAt: t.createdAt,
            untrustedReason: untrusted(docs[i]!.reason),
          }));
          return {
            ok: true,
            result: { transfers },
            evidence: transfers.map((t) => ({ kind: 'TRANSFER' as const, label: t.number, data: t })),
            summary: `${transfers.length} transfer(s)`,
          };
        }),
    }),
    tool({
      name: 'get_transfer_timeline',
      description: 'Full status and stock-movement timeline for one transfer (by id or number like TR-2026-000123), including dispatch and discrepancy details.',
      input: z.object({ transferId: objectIdSchema.optional(), transferNumber: z.string().regex(/^TR-\d{4}-\d{6}$/).optional() }).refine((v) => v.transferId || v.transferNumber, 'Provide transferId or transferNumber'),
      run: (ctx, input) =>
        guard(async () => {
          const t = await Transfer.findOne({
            orgId: oid(ctx.request.actor.orgId),
            ...(input.transferId ? { _id: oid(input.transferId) } : { number: input.transferNumber }),
          }).lean<TransferDoc>();
          if (!t || !canReadTransfer(ctx.request.actor, t.sourceWarehouseId.toString(), t.destinationWarehouseId.toString())) {
            return fail('NOT_FOUND', 'Transfer not found or not visible to this user');
          }
          const tl = await transferTimeline(ctx.request, t._id.toString());
          const { policy } = await getPolicy(ctx.request.actor.orgId);
          const [summary] = await toTransferSummaries(ctx.request, [t]);
          const data = {
            id: t._id.toString(),
            number: t.number,
            status: t.status,
            priority: t.priority,
            source: t.sourceCode,
            destination: t.destinationCode,
            neededBy: t.neededBy?.toISOString(),
            overdue: summary!.overdue,
            overdueGraceHours: policy.overdueGraceHours,
            dispatch: t.dispatch ? { at: new Date(t.dispatch.at).toISOString(), carrier: untrusted(t.dispatch.carrier), trackingReference: untrusted(t.dispatch.trackingReference) } : null,
            discrepancy: t.discrepancy ? { openedAt: new Date(t.discrepancy.openedAt).toISOString(), lines: t.discrepancy.lines, resolvedAt: t.discrepancy.resolvedAt ? new Date(t.discrepancy.resolvedAt).toISOString() : null, resolution: t.discrepancy.resolution ?? null } : null,
            entries: tl.entries.map((e) => ({ at: e.at, kind: e.kind, action: e.action, to: e.toStatus, actor: e.actor.name, untrustedNote: untrusted(e.summary) })),
            untrustedNotes: untrusted(t.notes),
          };
          return { ok: true, result: data, evidence: [{ kind: 'TIMELINE' as const, label: `${t.number} timeline`, data }], summary: `${t.number} is ${t.status} with ${tl.entries.length} timeline entries` };
        }),
    }),
    tool({
      name: 'get_shortage_alerts',
      description: 'Active radar alerts (stock-outs, below safety, projected shortages, excess, rebalance opportunities, overdue/delayed transfers, stale discrepancies).',
      input: z.object({
        severity: z.enum(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW']).optional(),
        warehouseId: objectIdSchema.optional(),
        materialId: objectIdSchema.optional(),
        limit: z.number().int().min(1).max(20).default(10),
      }),
      run: (ctx, input) =>
        guard(async () => {
          const filter: Record<string, unknown> = { orgId: oid(ctx.request.actor.orgId), active: true };
          if (input.severity) filter.severity = input.severity;
          if (input.warehouseId) filter.warehouseId = oid(input.warehouseId);
          if (input.materialId) filter.materialId = oid(input.materialId);
          const docs = await Alert.find(filter).sort({ lastDetectedAt: -1 }).limit(100).lean<AlertDoc[]>();
          const rank = { CRITICAL: 3, HIGH: 2, MEDIUM: 1, LOW: 0 } as const;
          docs.sort((a, b) => rank[b.severity] - rank[a.severity]);
          const alerts = (await toAlertDtos(ctx.request.actor.orgId, docs.slice(0, input.limit))).map((a) => ({
            id: a.id,
            type: a.type,
            severity: a.severity,
            title: a.title,
            message: a.message,
            warehouse: a.warehouse?.code,
            material: a.material?.sku,
            transferNumber: a.transferNumber,
            evidence: a.evidence,
            lastDetectedAt: a.lastDetectedAt,
          }));
          return {
            ok: true,
            result: { alerts, totalActive: docs.length },
            evidence: alerts.map((a) => ({ kind: 'ALERT' as const, label: a.title, href: '/intelligence', data: a })),
            summary: `${alerts.length} of ${docs.length} active alert(s)`,
          };
        }),
    }),
    tool({
      name: 'simulate_rebalance',
      description: 'Run the deterministic optimizer for a material. With destinationWarehouseId it finds the best donors for that site (quantity defaults to the deficit to target stock); without it, it plans network-wide min-cost flow. Returns a planId and legs that can be turned into a proposal.',
      input: z.object({
        materialId: objectIdSchema,
        destinationWarehouseId: objectIdSchema.optional(),
        quantity: positiveQuantitySchema.optional(),
        objective: z.enum(OBJECTIVES).default('COST'),
        deadlineHours: z.number().int().min(1).max(1440).optional(),
      }),
      run: (ctx, input) =>
        guard(async () => {
          const plan = await createRebalancePlan(ctx.request, { ...input, excludeWarehouseIds: [] }, { agentRunId: ctx.runId });
          const m = plan.material;
          const fmt = (n: number) => `${formatQuantity(n, m.scale)} ${m.uom}`;
          const data = {
            id: plan.id,
            planId: plan.id,
            material: m.sku,
            algorithm: plan.algorithm,
            optimality: plan.optimality,
            objective: plan.objective,
            legs: plan.legs.map((l) => ({
              legIndex: l.legIndex,
              source: l.source.code,
              destination: l.destination.code,
              quantity: l.quantity,
              display: fmt(l.quantity),
              costPaise: l.costPaise,
              cost: formatPaise(l.costPaise),
              leadTimeHours: l.leadTimeHours,
              sourceAvailableAfter: fmt(l.sourceAvailableAfter),
              destinationProjectedAfter: fmt(l.destinationProjectedAfter),
            })),
            totals: { ...plan.totals, display: { requested: fmt(plan.totals.requested), allocated: fmt(plan.totals.allocated), unmet: fmt(plan.totals.unmet), cost: formatPaise(plan.totals.costPaise) } },
            destinations: plan.destinations.map((d) => ({
              warehouse: d.warehouse.code,
              projected: d.projected,
              safetyStock: d.safetyStock,
              targetStock: d.targetStock,
              display: { projected: fmt(d.projected), safetyStock: fmt(d.safetyStock), targetStock: fmt(d.targetStock), requested: fmt(d.requested), unmet: fmt(d.unmet) },
            })),
            candidates: plan.candidates.slice(0, 8).map((c) => ({ warehouse: c.warehouse.code, eligible: c.eligible, surplus: fmt(c.surplus), allocated: fmt(c.allocated), rejectionReasons: c.rejectionReasons })),
            assumptions: plan.assumptions,
            expiresAt: plan.expiresAt,
          };
          return {
            ok: true,
            result: data,
            evidence: [{ kind: 'PLAN' as const, label: `${plan.algorithm === 'MIN_COST_FLOW' ? 'Network' : 'Rebalance'} plan for ${m.sku} (${plan.objective.toLowerCase()})`, href: `/intelligence/rebalance?planId=${plan.id}`, data }],
            summary: plan.legs.length ? `Plan ${plan.id}: ${plan.legs.length} leg(s), ${fmt(plan.totals.allocated)} allocated, ${fmt(plan.totals.unmet)} unmet` : `No feasible donor; ${fmt(plan.totals.unmet)} unmet`,
            planIds: [plan.id],
          };
        }),
    }),
    tool({
      name: 'simulate_transfer',
      description: 'What-if: simulate moving a specific quantity from a source to a destination. Returns before/after balances, policy violations, cost and a planId when the move is feasible.',
      input: z.object({ materialId: objectIdSchema, sourceWarehouseId: objectIdSchema, destinationWarehouseId: objectIdSchema, quantity: positiveQuantitySchema }),
      run: (ctx, input) =>
        guard(async () => {
          const req = { materialId: input.materialId, moves: [{ sourceWarehouseId: input.sourceWarehouseId, destinationWarehouseId: input.destinationWarehouseId, quantity: input.quantity }], safetyStockMultiplierBp: 10_000, delayedTransfers: [], horizonHours: 72 };
          let sim = await runSimulation(ctx.request, { ...req, saveAsPlan: false }, { agentRunId: ctx.runId });
          if (sim.feasible) sim = await runSimulation(ctx.request, { ...req, saveAsPlan: true }, { agentRunId: ctx.runId });
          const m = sim.material;
          const fmt = (n: number) => `${formatQuantity(n, m.scale)} ${m.uom}`;
          const touched = new Set([input.sourceWarehouseId, input.destinationWarehouseId]);
          const data = {
            id: sim.planId,
            planId: sim.planId ?? null,
            feasible: sim.feasible,
            material: m.sku,
            rows: sim.rows
              .filter((r) => touched.has(r.warehouse.id))
              .map((r) => ({ warehouse: r.warehouse.code, before: { available: fmt(r.before.available), projected: fmt(r.before.projected), health: r.before.health }, after: { available: fmt(r.after.available), projected: fmt(r.after.projected), health: r.after.health }, safetyStock: fmt(r.safetyStock) })),
            violations: sim.violations,
            costPaise: sim.totalCostPaise,
            cost: formatPaise(sim.totalCostPaise),
            leadTimeHours: sim.moves[0]?.leadTimeHours ?? null,
            legIndexes: sim.planId ? [0] : [],
          };
          return {
            ok: true,
            result: data,
            evidence: [{ kind: 'PLAN' as const, label: `What-if: ${fmt(input.quantity)} ${m.sku}`, href: '/intelligence/simulate', data }],
            summary: sim.feasible ? `Feasible; plan ${sim.planId} with ${sim.violations.length} warning(s)` : `Infeasible: ${sim.violations.filter((v) => v.severity === 'ERROR').map((v) => v.code).join(', ')}`,
            planIds: sim.planId ? [sim.planId] : [],
          };
        }),
    }),
    tool({
      name: 'compare_transfer_options',
      description: 'Compare cheapest (COST), fastest (SPEED) and BALANCED replenishment plans for one destination.',
      input: z.object({ materialId: objectIdSchema, destinationWarehouseId: objectIdSchema, quantity: positiveQuantitySchema.optional(), deadlineHours: z.number().int().min(1).max(1440).optional() }),
      run: (ctx, input) =>
        guard(async () => {
          const cmp = await comparePlans(ctx.request, input, { agentRunId: ctx.runId });
          const m = cmp.material;
          const fmt = (n: number) => `${formatQuantity(n, m.scale)} ${m.uom}`;
          const data = {
            material: m.sku,
            destination: cmp.destination?.code,
            options: cmp.options.map((o) => ({ objective: o.objective, planId: o.planId, allocated: fmt(o.totals.allocated), unmet: fmt(o.totals.unmet), cost: formatPaise(o.totals.costPaise), costPaise: o.totals.costPaise, maxLeadTimeHours: o.totals.maxLeadTimeHours, legs: o.legs.map((l) => ({ ...l, display: fmt(l.quantity), cost: formatPaise(l.costPaise) })) })),
            recommendation: cmp.recommendation,
          };
          return {
            ok: true,
            result: data,
            evidence: [{ kind: 'COMPARISON' as const, label: `Options for ${m.sku} → ${cmp.destination?.code ?? ''}`, href: '/intelligence/rebalance', data }],
            summary: `Compared ${cmp.options.length} objectives`,
            planIds: cmp.options.map((o) => o.planId),
          };
        }),
    }),
    tool({
      name: 'get_transfer_policy',
      description: 'Current operational policy (thresholds, proposal expiry, donor floor) and the transfer workflow rules (who may approve, dispatch, receive, complete).',
      input: z.object({}),
      run: (ctx) =>
        guard(async () => {
          const { policy, version } = await getPolicy(ctx.request.actor.orgId);
          const wf = getTransferWorkflow(CURRENT_TRANSFER_WORKFLOW_VERSION);
          const data = {
            policyVersion: version,
            projectionHorizonHours: policy.projectionHorizonHours,
            excessMultiplier: policy.excessMultiplierBp / 10_000,
            donorFloorOfTargetPercent: policy.donorFloorOfTargetBp / 100,
            proposalTtlMinutes: policy.proposalTtlMinutes,
            overdueGraceHours: policy.overdueGraceHours,
            workflow: wf.transitions.map((t) => ({ action: t.action, from: t.from, to: t.to, actors: t.actors, stockEffect: t.stockEffectDescription })),
            aiAuthority: 'The copilot can read scoped data, run simulations, prepare proposals and draft actions. Nothing changes until an authorized person approves the draft or proposal; the command then runs as that person under the normal workflow rules.',
          };
          return { ok: true, result: data, evidence: [{ kind: 'POLICY' as const, label: `Policy v${version} and transfer workflow v${wf.version}`, href: '/settings', data }], summary: `Policy v${version}` };
        }),
    }),
    tool({
      name: 'prepare_transfer_proposal',
      description: 'Create a reviewable proposal from legs of a plan returned by simulate_rebalance, simulate_transfer or compare_transfer_options. Quantities come from the stored plan. Does NOT create or approve a transfer; a human must confirm.',
      input: z.object({ planId: objectIdSchema, legIndexes: z.array(z.number().int().min(0).max(50)).min(1).max(10), note: z.string().max(300).optional() }),
      run: (ctx, input) =>
        guard(async () => {
          const p = await createProposal(ctx.request, input, { agentRunId: ctx.runId });
          const fmt = (n: number) => `${formatQuantity(n, p.material.scale)} ${p.material.uom}`;
          const data = {
            id: p.id,
            state: p.state,
            material: p.material.sku,
            legs: p.legs.map((l) => ({ source: l.source.code, destination: l.destination.code, quantity: fmt(l.quantity), cost: formatPaise(l.costPaise), leadTimeHours: l.leadTimeHours })),
            totalCost: formatPaise(p.totals.costPaise),
            expiresAt: p.expiresAt,
            requiresHumanConfirmation: true,
          };
          return { ok: true, result: data, evidence: [{ kind: 'PROPOSAL' as const, label: `Proposal for ${p.material.sku}`, data }], summary: `Proposal ${p.id} ready for human review (expires ${p.expiresAt})`, proposalIds: [p.id] };
        }),
    }),
    tool({
      name: 'list_discrepancies',
      description: 'Transfers with receipt discrepancies (short, over or damaged), open or including resolved.',
      input: z.object({ state: z.enum(['OPEN', 'ALL']).default('OPEN'), limit: z.number().int().min(1).max(20).default(10) }),
      run: (ctx, input) =>
        guard(async () => {
          const { policy } = await getPolicy(ctx.request.actor.orgId);
          const filter = buildTransferFilter(ctx.request, { status: input.state === 'OPEN' ? 'DISCREPANCY' : undefined, direction: 'ANY', sort: 'createdAt', order: 'desc', limit: input.limit }, policy.overdueGraceHours);
          const docs = await Transfer.find({ $and: [filter, { discrepancy: { $exists: true } }] }).sort({ updatedAt: -1 }).limit(input.limit).lean<TransferDoc[]>();
          const items = docs.map((t) => ({
            id: t._id.toString(),
            number: t.number,
            status: t.status,
            lane: `${t.sourceCode} → ${t.destinationCode}`,
            openedAt: new Date(t.discrepancy!.openedAt).toISOString(),
            ageHours: Math.floor((Date.now() - new Date(t.discrepancy!.openedAt).getTime()) / 3_600_000),
            lines: t.discrepancy!.lines.map((l) => ({ ...l, sku: t.lines.find((x) => x.lineId === l.lineId)?.sku })),
            resolution: t.discrepancy!.resolution ?? null,
          }));
          return {
            ok: true,
            result: { discrepancies: items },
            evidence: items.map((d) => ({ kind: 'DISCREPANCY' as const, label: `${d.number} discrepancy`, href: `/transfers/${d.id}`, data: d })),
            summary: `${items.length} discrepancy record(s)`,
          };
        }),
    }),
    tool({
      name: 'get_operations_overview',
      description: 'Control-tower KPIs: pending approvals, active and in-transit transfers, overdue, discrepancies, alerts, completion rate and lead times over the last 30 days.',
      input: z.object({}),
      run: (ctx) =>
        guard(async () => {
          const data = await ctx.dashboard(ctx.request);
          return { ok: true, result: data, evidence: [{ kind: 'METRICS' as const, label: 'Control tower KPIs (30 days)', href: '/dashboard', data }], summary: 'Operations overview retrieved' };
        }),
    }),
    tool({
      name: 'get_agent_run',
      description: "Retrieve a previous copilot run's status and headline (own runs only, admins see all).",
      input: z.object({ runId: objectIdSchema }),
      run: (ctx, input) =>
        guard(async () => {
          const run = await AgentRun.findOne({ _id: oid(input.runId), orgId: oid(ctx.request.actor.orgId) }).lean<AgentRunDoc>();
          if (!run || (run.createdBy.id !== ctx.request.actor.userId && ctx.request.actor.role !== 'ADMIN')) return fail('NOT_FOUND', 'Run not found');
          const data = { id: run._id.toString(), status: run.status, intent: run.intent, headline: run.answer?.headline, proposals: run.proposalIds.length, createdAt: run.createdAt.toISOString() };
          return { ok: true, result: data, evidence: [{ kind: 'RUN' as const, label: `Copilot run ${run._id.toString().slice(-6)}`, href: `/copilot?run=${data.id}`, data }], summary: `Run is ${run.status}` };
        }),
    }),
    tool({
      name: 'query_records',
      description:
        'Answer counting, filtering and "show me all …" questions over transfers, the stock ledger (movements), current inventory, alerts or the audit log. Fill the structured filters (warehouse codes, SKUs, lot, statuses/types, actor, transfer number, lastDays or from/to dates) and optionally groupBy for counts/totals — e.g. "transfers each warehouse sent in the last 30 days" = entity transfers, filters.lastDays 30, groupBy warehouse. The server compiles it into a scoped database query and returns the compiled query with the rows.',
      input: queryRecordsInput,
      run: (ctx, input) =>
        guard(async () => {
          const out = await runRecordQuery(ctx.request, input);
          const label = `${input.entity}${input.groupBy ? ` by ${input.groupBy}` : ''}: ${out.rows.length} ${out.kind === 'groups' ? 'group' : 'row'}(s)`;
          return {
            ok: true,
            result: out,
            evidence: [{ kind: 'QUERY' as const, label, data: { entity: input.entity, ...out } }],
            summary: label,
            records: out.rows.length,
          };
        }),
    }),
    tool({
      name: 'trace_material',
      description:
        'Chain of custody for a material (optionally one lot and/or one warehouse): where it originated, every ledger movement with actor and transfer number, dispatch/receipt events between warehouses, current balances and any receipt discrepancies. Optional from/to dates filter the movement list.',
      input: z.object({
        materialId: objectIdSchema,
        lotNumber: z.string().trim().max(40).optional(),
        warehouseId: objectIdSchema.optional(),
        from: z.iso.datetime({ offset: true }).optional(),
        to: z.iso.datetime({ offset: true }).optional(),
        limit: z.number().int().min(1).max(100).default(40),
      }),
      run: (ctx, input) =>
        guard(async () => {
          const tr = await traceability(ctx.request, {
            materialId: input.materialId,
            ...(input.lotNumber ? { lotKey: input.lotNumber } : {}),
            ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
            limit: 200,
          });
          const m = tr.material;
          const q = (n: number) => `${formatQuantity(n, m.scale)} ${m.uom}`;
          const fromIso = input.from ? new Date(input.from).toISOString() : null;
          const toIso = input.to ? new Date(input.to).toISOString() : null;
          const inRange = (at: string) => (!fromIso || at >= fromIso) && (!toIso || at <= toIso);
          const movements = tr.movements.filter((mv) => inRange(mv.createdAt)).slice(0, input.limit);
          const custody = tr.physicalEvents.filter((e) => inRange(e.at)).slice(0, 40);
          const data = {
            id: m.id,
            material: `${m.sku} — ${m.name}`,
            lot: input.lotNumber ?? null,
            lots: tr.lots.slice(0, 20).map((l) => ({ lotNumber: l.lotNumber, firstSeenAt: l.firstSeenWarehouse.code, createdAt: l.createdAt })),
            origin: tr.origin
              ? { at: tr.origin.createdAt, warehouse: tr.origin.warehouse.code, type: tr.origin.adjustmentType ?? tr.origin.type, quantity: q(tr.origin.delta), actor: tr.origin.actor.name }
              : null,
            balances: tr.balances
              .filter((b) => b.onHand > 0 || b.reserved > 0)
              .map((b) => ({ warehouse: b.warehouse.code, lot: b.lotKey === UNTRACKED_LOT ? undefined : b.lotKey, onHand: q(b.onHand), reserved: q(b.reserved), available: q(b.available) })),
            movements: movements.map((mv) => ({
              at: mv.createdAt,
              type: mv.adjustmentType ?? mv.type,
              warehouse: mv.warehouse.code,
              lot: mv.lotKey === UNTRACKED_LOT ? undefined : mv.lotKey,
              change: q(mv.delta),
              reservedChange: mv.reservedDelta ? q(mv.reservedDelta) : undefined,
              onHandAfter: q(mv.onHandAfter),
              transferNumber: mv.transferNumber,
              actor: mv.actor.name,
              untrustedReason: untrusted(mv.reason),
            })),
            custody: custody.map((e) => ({ at: e.at, event: e.kind, transferNumber: e.transferNumber, from: e.from.code, to: e.to.code, quantity: q(e.quantity), actor: e.actor.name })),
            discrepancies: tr.exceptions.map((x) => ({ transferNumber: x.transferNumber, status: x.status, openedAt: x.openedAt, resolvedAt: x.resolvedAt, resolution: x.resolution })),
          };
          return {
            ok: true,
            result: data,
            evidence: [
              {
                kind: 'MOVEMENTS' as const,
                label: `Trace ${m.sku}${input.lotNumber ? ` lot ${input.lotNumber}` : ''}: ${movements.length} movement(s), ${custody.length} custody event(s)`,
                href: `/traceability?materialId=${m.id}`,
                data,
              },
            ],
            summary: `${movements.length} ledger movement(s) and ${custody.length} custody event(s) for ${m.sku}`,
            records: movements.length,
          };
        }),
    }),
    tool({
      name: 'draft_transfer_request',
      description:
        "Prepare a NEW transfer request for human approval (does not create it). Quantities are in the material's unit of measure. Returns the draft, its stock impact preview and who must approve it.",
      input: draftTransferRequestInput,
      run: (ctx, input) => guard(async () => draftOutcome(await draftTransferRequest(ctx.request, ctx.runId, input))),
    }),
    tool({
      name: 'draft_stock_adjustment',
      description:
        'Prepare a stock adjustment for human approval (does not post it): DAMAGE_WRITE_OFF for damaged or scrapped goods found in a warehouse, GOODS_ISSUE, GOODS_RECEIPT, or CYCLE_COUNT. Large removals are routed to an admin automatically.',
      input: draftStockAdjustmentInput,
      run: (ctx, input) => guard(async () => draftOutcome(await draftStockAdjustment(ctx.request, ctx.runId, input))),
    }),
    tool({
      name: 'draft_transfer_action',
      description:
        'Prepare a workflow step on an existing transfer for human approval (does not perform it): approve, reject, cancel, dispatch, receive (report short or damaged units on arrival with receipt lines), resolve a discrepancy, or complete. Routed to whoever the workflow allows.',
      input: draftTransferActionInput,
      run: (ctx, input) => guard(async () => draftOutcome(await draftTransferAction(ctx.request, ctx.runId, input))),
    }),
  ];
  registry.register(...defs.map(instrumented));
  return registry;
}


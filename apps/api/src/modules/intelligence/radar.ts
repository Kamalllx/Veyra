import { Types } from 'mongoose';
import {
  ACTIVE_TRANSFER_STATUSES,
  formatPaise,
  formatQuantity,
  type AlertDto,
  type AlertSeverity,
  type AlertType,
} from '@veyra/contracts';
import { planSingleDestination, inboundWithin } from '@veyra/optimization';
import { recordEvents, type DomainEventInput } from '../../platform/outbox.js';
import { oid } from '../../platform/pagination.js';
import { systemContext } from '../../platform/request-context.js';
import { runInTransaction } from '../../platform/uow.js';
import { isDuplicateKeyError } from '../../platform/errors.js';
import { logger } from '../../platform/logger.js';
import { metrics } from '../../platform/metrics.js';
import { Inventory } from '../inventory/inventory.models.js';
import { Transfer, type TransferDoc } from '../transfer/transfer.models.js';
import { getPolicy } from '../policy/policy.module.js';
import { loadMaterials, loadWarehouses, materialRef, warehouseRef } from '../shared/refs.js';
import { Alert, type AlertDoc } from './intelligence.models.js';
import { buildMaterialSnapshot, etaHours, toLane } from './planning.js';
import { RouteLane } from '../warehouse/warehouse.models.js';

interface DesiredAlert {
  type: AlertType;
  severity: AlertSeverity;
  fingerprint: string;
  title: string;
  message: string;
  warehouseId?: string;
  materialId?: string;
  transferId?: string;
  transferNumber?: string;
  evidence: Record<string, string | number | boolean | null>;
}

const SEVERITY_RANK: Record<AlertSeverity, number> = { LOW: 0, MEDIUM: 1, HIGH: 2, CRITICAL: 3 };
const STOCK_TYPES: AlertType[] = ['STOCK_OUT', 'BELOW_SAFETY_STOCK', 'PROJECTED_SHORTAGE', 'EXCESS_STOCK', 'REBALANCE_OPPORTUNITY'];
const TRANSFER_TYPES: AlertType[] = ['OVERDUE_TRANSFER', 'DELAYED_INBOUND', 'PRIORITY_TRANSFER_AT_RISK', 'STALE_DISCREPANCY'];

/** Evaluates stock-position alerts for one material across the network, using the shared snapshot. */
async function desiredStockAlerts(orgId: string, materialId: string): Promise<DesiredAlert[]> {
  const snap = await buildMaterialSnapshot(orgId, materialId);
  const { policy } = snap;
  const fmt = (q: number) => `${formatQuantity(q, snap.material.scale)} ${snap.material.uom}`;
  const out: DesiredAlert[] = [];
  for (const n of snap.nodes) {
    if (!n.active || (n.safetyStock === 0 && n.targetStock === 0)) continue;
    const available = n.onHand - n.reserved;
    const inbound = inboundWithin(n, policy.projectionHorizonHours);
    const projected = available + inbound;
    const fp = (t: AlertType) => `${t}:${n.ref.id}:${materialId}`;
    const evidence = {
      onHand: n.onHand,
      reserved: n.reserved,
      available,
      inboundWithinHorizon: inbound,
      projected,
      safetyStock: n.safetyStock,
      targetStock: n.targetStock,
      horizonHours: policy.projectionHorizonHours,
      scale: snap.material.scale,
      uom: snap.material.uom,
    };
    const base = { warehouseId: n.ref.id, materialId, evidence };
    const name = `${snap.material.sku} at ${n.ref.code}`;
    if (available <= 0) {
      out.push({
        ...base,
        type: 'STOCK_OUT',
        severity: projected >= n.safetyStock && inbound > 0 ? 'HIGH' : 'CRITICAL',
        fingerprint: fp('STOCK_OUT'),
        title: `${name} is out of available stock`,
        message: inbound > 0 ? `${fmt(inbound)} inbound within ${policy.projectionHorizonHours}h.` : `No confirmed inbound within ${policy.projectionHorizonHours}h.`,
      });
    } else if (available < n.safetyStock) {
      const covered = projected >= n.safetyStock;
      out.push({
        ...base,
        type: 'BELOW_SAFETY_STOCK',
        severity: covered ? 'MEDIUM' : available * 2 < n.safetyStock ? 'CRITICAL' : 'HIGH',
        fingerprint: fp('BELOW_SAFETY_STOCK'),
        title: `${name} is below safety stock`,
        message: `${fmt(available)} available vs safety ${fmt(n.safetyStock)}${covered ? `; confirmed inbound (${fmt(inbound)}) restores it within ${policy.projectionHorizonHours}h` : `; shortfall ${fmt(n.safetyStock - projected)} after inbound`}.`,
      });
    } else if (projected < n.targetStock) {
      out.push({
        ...base,
        type: 'PROJECTED_SHORTAGE',
        severity: 'LOW',
        fingerprint: fp('PROJECTED_SHORTAGE'),
        title: `${name} is projected below target`,
        message: `Projected ${fmt(projected)} vs target ${fmt(n.targetStock)} (demand-free projection over ${policy.projectionHorizonHours}h).`,
      });
    }
    if (n.targetStock > 0 && available * 10_000 > n.targetStock * policy.excessMultiplierBp) {
      out.push({
        ...base,
        type: 'EXCESS_STOCK',
        severity: 'LOW',
        fingerprint: fp('EXCESS_STOCK'),
        title: `${name} holds excess stock`,
        message: `${fmt(available)} available is above ${(policy.excessMultiplierBp / 10_000).toFixed(1)}× target (${fmt(n.targetStock)}). Candidate donor for rebalancing.`,
      });
    }
    if (projected < n.safetyStock) {
      const plan = planSingleDestination(n, snap.nodes, snap.lanes, snap.spec, snap.planning, { objective: 'COST', quantity: n.targetStock - projected });
      if (plan.legs.length > 0) {
        const donors = plan.legs.map((l) => snap.nodes.find((x) => x.ref.id === l.sourceId)!.ref.code).join(', ');
        out.push({
          type: 'REBALANCE_OPPORTUNITY',
          severity: 'HIGH',
          fingerprint: fp('REBALANCE_OPPORTUNITY'),
          title: `Rebalance ${snap.material.sku} into ${n.ref.code}`,
          message: `${donors} can cover ${fmt(plan.totals.allocated)} of the ${fmt(plan.totals.requested)} needed to reach target (est. ${formatPaise(plan.totals.costPaise)}, ≤${plan.totals.maxLeadTimeHours}h).`,
          warehouseId: n.ref.id,
          materialId,
          evidence: { ...evidence, donors, allocatable: plan.totals.allocated, needed: plan.totals.requested, estimatedCostPaise: plan.totals.costPaise, maxLeadTimeHours: plan.totals.maxLeadTimeHours },
        });
      }
    }
  }
  return out;
}

async function desiredTransferAlerts(orgId: string): Promise<DesiredAlert[]> {
  const { policy } = await getPolicy(orgId);
  const now = Date.now();
  const H = 3_600_000;
  const transfers = await Transfer.find({ orgId: oid(orgId), status: { $in: ACTIVE_TRANSFER_STATUSES } })
    .select({ number: 1, status: 1, priority: 1, neededBy: 1, createdAt: 1, dispatch: 1, discrepancy: 1, sourceWarehouseId: 1, destinationWarehouseId: 1, sourceCode: 1, destinationCode: 1 })
    .lean<TransferDoc[]>();
  const lanes = (await RouteLane.find({ orgId: oid(orgId) }).lean()).map(toLane);
  const out: DesiredAlert[] = [];
  for (const t of transfers) {
    const id = t._id.toString();
    const base = { transferId: id, transferNumber: t.number, warehouseId: t.destinationWarehouseId.toString() };
    const lane = `${t.sourceCode} → ${t.destinationCode}`;
    if (t.neededBy && t.neededBy.getTime() + policy.overdueGraceHours * H < now) {
      const hoursLate = Math.floor((now - t.neededBy.getTime()) / H);
      out.push({
        ...base,
        type: 'OVERDUE_TRANSFER',
        severity: t.priority === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
        fingerprint: `OVERDUE_TRANSFER:${id}`,
        title: `${t.number} is overdue`,
        message: `${lane} was needed ${hoursLate}h ago and is still ${t.status}.`,
        evidence: { status: t.status, neededBy: t.neededBy.toISOString(), hoursLate, priority: t.priority },
      });
    }
    if (t.status === 'DISPATCHED' && t.dispatch?.at) {
      const lead = lanes.find((l) => l.sourceId === t.sourceWarehouseId.toString() && l.destinationId === t.destinationWarehouseId.toString())?.leadTimeHours ?? 48;
      const expected = new Date(t.dispatch.at).getTime() + lead * H;
      if (expected + policy.overdueGraceHours * H < now) {
        out.push({
          ...base,
          type: 'DELAYED_INBOUND',
          severity: 'HIGH',
          fingerprint: `DELAYED_INBOUND:${id}`,
          title: `${t.number} has not been received`,
          message: `Dispatched ${new Date(t.dispatch.at).toISOString().slice(0, 16).replace('T', ' ')} UTC on ${lane}; expected within ${lead}h but still in transit (ETA model: ${etaHours(t, lanes, now)}h remaining).`,
          evidence: { dispatchedAt: new Date(t.dispatch.at).toISOString(), leadTimeHours: lead, hoursPastExpected: Math.floor((now - expected) / H), carrier: t.dispatch.carrier ?? null },
        });
      }
    }
    if (t.status === 'REQUESTED' && (t.priority === 'HIGH' || t.priority === 'CRITICAL') && t.createdAt.getTime() + policy.priorityApprovalSlaHours * H < now) {
      out.push({
        ...base,
        warehouseId: t.sourceWarehouseId.toString(),
        type: 'PRIORITY_TRANSFER_AT_RISK',
        severity: t.priority === 'CRITICAL' ? 'HIGH' : 'MEDIUM',
        fingerprint: `PRIORITY_TRANSFER_AT_RISK:${id}`,
        title: `${t.priority.toLowerCase()} priority ${t.number} awaits approval`,
        message: `${lane} has waited ${Math.floor((now - t.createdAt.getTime()) / H)}h for source approval (SLA ${policy.priorityApprovalSlaHours}h).`,
        evidence: { priority: t.priority, requestedAt: t.createdAt.toISOString(), slaHours: policy.priorityApprovalSlaHours },
      });
    }
    if (t.status === 'DISCREPANCY' && t.discrepancy?.openedAt) {
      const opened = new Date(t.discrepancy.openedAt).getTime();
      if (opened + policy.discrepancyEscalationHours * H < now) {
        out.push({
          ...base,
          type: 'STALE_DISCREPANCY',
          severity: 'HIGH',
          fingerprint: `STALE_DISCREPANCY:${id}`,
          title: `Unresolved receipt discrepancy on ${t.number}`,
          message: `Open for ${Math.floor((now - opened) / H)}h (escalation after ${policy.discrepancyEscalationHours}h). Stock stays reserved at ${t.sourceCode} until resolved.`,
          evidence: { openedAt: new Date(opened).toISOString(), lines: t.discrepancy.lines.length },
        });
      }
    }
  }
  return out;
}

export interface ScanResult {
  opened: number;
  updated: number;
  resolved: number;
  evaluatedMaterials: number;
}

/**
 * Reconciles desired alerts with active ones inside a single transaction: opens new alerts (with
 * an outbox event for new shortages), refreshes existing ones, and auto-resolves alerts whose
 * condition has cleared. Safe to run repeatedly and concurrently (unique active fingerprint).
 */
async function reconcile(orgId: string, desired: DesiredAlert[], scope: Record<string, unknown>, requestId: string): Promise<Omit<ScanResult, 'evaluatedMaterials'>> {
  const ctx = systemContext(orgId, requestId, 'Shortage radar');
  const now = new Date();
  try {
    return await runInTransaction(async (session) => {
      const existing = await Alert.find({ orgId: oid(orgId), active: true, ...scope }).session(session).lean<AlertDoc[]>();
      const byFp = new Map(existing.map((a) => [a.fingerprint, a]));
      const wanted = new Set(desired.map((d) => d.fingerprint));
      const events: DomainEventInput[] = [];
      let opened = 0;
      let updated = 0;
      let resolved = 0;
      for (const d of desired) {
        const cur = byFp.get(d.fingerprint);
        const fields = {
          severity: d.severity,
          title: d.title,
          message: d.message,
          evidence: d.evidence,
          lastDetectedAt: now,
          ...(d.transferNumber ? { transferNumber: d.transferNumber } : {}),
        };
        if (cur) {
          const escalated = SEVERITY_RANK[d.severity] > SEVERITY_RANK[cur.severity] && cur.state === 'ACKNOWLEDGED';
          await Alert.updateOne({ _id: cur._id }, { $set: { ...fields, ...(escalated ? { state: 'OPEN' } : {}) } }, { session });
          updated += 1;
        } else {
          const _id = new Types.ObjectId();
          await Alert.create(
            [
              {
                _id,
                orgId: oid(orgId),
                type: d.type,
                state: 'OPEN',
                active: true,
                fingerprint: d.fingerprint,
                ...fields,
                ...(d.warehouseId ? { warehouseId: oid(d.warehouseId) } : {}),
                ...(d.materialId ? { materialId: oid(d.materialId) } : {}),
                ...(d.transferId ? { transferId: oid(d.transferId) } : {}),
                firstDetectedAt: now,
              },
            ],
            { session },
          );
          opened += 1;
          if (d.type === 'STOCK_OUT' || d.type === 'BELOW_SAFETY_STOCK') {
            events.push({
              type: 'InventoryShortageDetected',
              aggregateType: 'Alert',
              aggregateId: _id.toString(),
              aggregateVersion: 0,
              warehouseIds: d.warehouseId ? [d.warehouseId] : [],
              payload: { alertType: d.type, severity: d.severity, warehouseId: d.warehouseId, materialId: d.materialId },
            });
          }
        }
      }
      for (const a of existing) {
        if (wanted.has(a.fingerprint)) continue;
        await Alert.updateOne({ _id: a._id }, { $set: { state: 'RESOLVED', active: false, resolvedAt: now, resolution: 'Condition cleared (auto-resolved by radar)' } }, { session });
        resolved += 1;
      }
      await recordEvents(ctx, session, events);
      return { opened, updated, resolved };
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      // A concurrent scan opened the same alert first; the next scan reconciles.
      metrics.increment('radar_scan_conflicts');
      return { opened: 0, updated: 0, resolved: 0 };
    }
    throw err;
  }
}

/** Full radar scan: every material with stock positions plus time-based transfer exceptions. */
export async function runRadarScan(orgId: string, requestId = 'radar-scan', opts: { materialIds?: string[] } = {}): Promise<ScanResult> {
  const started = Date.now();
  const materialIds =
    opts.materialIds ?? (await Inventory.distinct('materialId', { orgId: oid(orgId) })).map((m: Types.ObjectId) => m.toString());
  const stockDesired: DesiredAlert[] = [];
  for (const m of materialIds) stockDesired.push(...(await desiredStockAlerts(orgId, m)));
  const stockScope = opts.materialIds
    ? { type: { $in: STOCK_TYPES }, materialId: { $in: materialIds.map(oid) } }
    : { type: { $in: STOCK_TYPES } };
  const stock = await reconcile(orgId, stockDesired, stockScope, requestId);
  let transfer = { opened: 0, updated: 0, resolved: 0 };
  if (!opts.materialIds) {
    transfer = await reconcile(orgId, await desiredTransferAlerts(orgId), { type: { $in: TRANSFER_TYPES } }, requestId);
  }
  const result = {
    opened: stock.opened + transfer.opened,
    updated: stock.updated + transfer.updated,
    resolved: stock.resolved + transfer.resolved,
    evaluatedMaterials: materialIds.length,
  };
  metrics.observe('radar_scan_ms', Date.now() - started, { scope: opts.materialIds ? 'targeted' : 'full' });
  logger.debug({ orgId, ...result }, 'Radar scan complete');
  return result;
}

export async function toAlertDtos(orgId: string, docs: AlertDoc[]): Promise<AlertDto[]> {
  const [ws, ms] = await Promise.all([
    loadWarehouses(orgId, docs.filter((d) => d.warehouseId).map((d) => d.warehouseId!)),
    loadMaterials(orgId, docs.filter((d) => d.materialId).map((d) => d.materialId!)),
  ]);
  return docs.map((a) => ({
    id: a._id.toString(),
    type: a.type,
    severity: a.severity,
    state: a.state,
    title: a.title,
    message: a.message,
    warehouse: a.warehouseId ? warehouseRef(ws.get(a.warehouseId.toString()), a.warehouseId.toString()) : undefined,
    material: a.materialId ? materialRef(ms.get(a.materialId.toString()), a.materialId.toString()) : undefined,
    transferId: a.transferId?.toString(),
    transferNumber: a.transferNumber,
    evidence: a.evidence,
    firstDetectedAt: a.firstDetectedAt.toISOString(),
    lastDetectedAt: a.lastDetectedAt.toISOString(),
    acknowledgedAt: a.acknowledgedAt?.toISOString(),
    resolvedAt: a.resolvedAt?.toISOString(),
    resolution: a.resolution,
  }));
}

export const SEVERITY_ORDER = SEVERITY_RANK;

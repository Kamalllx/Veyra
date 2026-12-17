import {
  ACTIVE_TRANSFER_STATUSES,
  TERMINAL_TRANSFER_STATUSES,
  UOM_LABELS,
  formatQuantity,
  type TimelineEntryDto,
  type TransferDto,
  type TransferListQuery,
  type TransferSummaryDto,
} from '@veyra/contracts';
import { canReadTransfer, canReadWarehouse, describeAllowedActions, warehouseScope } from '@veyra/domain';
import { notFound, forbidden } from '../../platform/errors.js';
import { cursorFrom, decodeCursor, escapeRegex, keysetFilter, oid } from '../../platform/pagination.js';
import type { RequestContext } from '../../platform/request-context.js';
import { Transfer, type TransferDoc } from './transfer.models.js';
import { Movement, type MovementDoc } from '../inventory/inventory.models.js';
import { loadMaterials, loadWarehouses, materialRef, warehouseRef, type MaterialRow, type WarehouseRow } from '../shared/refs.js';
import { getPolicy } from '../policy/policy.module.js';
import { AuditEvent } from '../../platform/audit.js';

export function isOverdue(t: Pick<TransferDoc, 'neededBy' | 'status'>, graceHours: number, now = Date.now()): boolean {
  return !!t.neededBy && ACTIVE_TRANSFER_STATUSES.includes(t.status) && t.neededBy.getTime() + graceHours * 3_600_000 < now;
}

function summaryOf(
  t: TransferDoc,
  ws: Map<string, WarehouseRow>,
  ms: Map<string, MaterialRow>,
  graceHours: number,
): TransferSummaryDto {
  return {
    id: t._id.toString(),
    number: t.number,
    status: t.status,
    priority: t.priority,
    source: warehouseRef(ws.get(t.sourceWarehouseId.toString()), t.sourceWarehouseId.toString()),
    destination: warehouseRef(ws.get(t.destinationWarehouseId.toString()), t.destinationWarehouseId.toString()),
    lineCount: t.lines.length,
    lines: t.lines.map((l) => ({
      lineId: l.lineId,
      material: materialRef(ms.get(l.materialId.toString()), l.materialId.toString()),
      lotKey: l.lotKey,
      quantity: l.quantity,
      dispatchedQuantity: l.dispatchedQuantity,
      receivedQuantity: l.receivedQuantity,
      damagedQuantity: l.damagedQuantity,
      acceptedQuantity: l.acceptedQuantity,
      varianceQuantity: l.varianceQuantity,
      receiptNote: l.receiptNote,
    })),
    neededBy: t.neededBy?.toISOString(),
    overdue: isOverdue(t, graceHours),
    requestedBy: t.requestedBy,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    proposalId: t.proposalId?.toString(),
  };
}

export async function toTransferSummaries(ctx: RequestContext, docs: TransferDoc[]): Promise<TransferSummaryDto[]> {
  const [ws, ms, { policy }] = await Promise.all([
    loadWarehouses(ctx.actor.orgId, docs.flatMap((t) => [t.sourceWarehouseId, t.destinationWarehouseId])),
    loadMaterials(ctx.actor.orgId, docs.flatMap((t) => t.materialIds)),
    getPolicy(ctx.actor.orgId),
  ]);
  return docs.map((t) => summaryOf(t, ws, ms, policy.overdueGraceHours));
}

export async function toTransferDto(ctx: RequestContext, t: TransferDoc): Promise<TransferDto> {
  const [summary] = await toTransferSummaries(ctx, [t]);
  const milestones = Object.fromEntries(
    Object.entries(t.milestones ?? {}).map(([k, v]) => [k, new Date(v as Date).toISOString()]),
  );
  return {
    ...summary!,
    reason: t.reason,
    notes: t.notes,
    workflowVersion: t.workflowVersion,
    version: t.version,
    dispatch: t.dispatch
      ? {
          carrier: t.dispatch.carrier,
          trackingReference: t.dispatch.trackingReference,
          vehicleNumber: t.dispatch.vehicleNumber,
          at: new Date(t.dispatch.at).toISOString(),
          by: t.dispatch.by,
        }
      : undefined,
    discrepancy: t.discrepancy
      ? {
          openedAt: new Date(t.discrepancy.openedAt).toISOString(),
          openedBy: t.discrepancy.openedBy,
          lines: t.discrepancy.lines.map((l) => ({ ...l, kind: l.kind as 'SHORT' | 'OVER' | 'DAMAGED' | 'SHORT_AND_DAMAGED' })),
          resolvedAt: t.discrepancy.resolvedAt ? new Date(t.discrepancy.resolvedAt).toISOString() : undefined,
          resolvedBy: t.discrepancy.resolvedBy,
          resolution: t.discrepancy.resolution,
          resolutionReason: t.discrepancy.resolutionReason,
        }
      : undefined,
    milestones,
    allowedActions: describeAllowedActions(t.workflowVersion, t.status, ctx.actor, {
      sourceWarehouseId: t.sourceWarehouseId.toString(),
      destinationWarehouseId: t.destinationWarehouseId.toString(),
      requestedById: t.requestedBy.id,
    }),
  };
}

export async function getVisibleTransfer(ctx: RequestContext, id: string): Promise<TransferDoc> {
  const t = await Transfer.findOne({ _id: oid(id), orgId: oid(ctx.actor.orgId) }).lean<TransferDoc>();
  if (!t || !canReadTransfer(ctx.actor, t.sourceWarehouseId.toString(), t.destinationWarehouseId.toString())) {
    throw notFound('Transfer');
  }
  return t;
}

const SORT_KIND = { createdAt: 'date', updatedAt: 'date', neededBy: 'date', number: 'string' } as const;

export function buildTransferFilter(ctx: RequestContext, q: TransferListQuery, graceHours: number): Record<string, unknown> {
  const and: Record<string, unknown>[] = [{ orgId: oid(ctx.actor.orgId) }];
  const scope = warehouseScope(ctx.actor);
  if (scope) {
    const ids = scope.map(oid);
    and.push({ $or: [{ sourceWarehouseId: { $in: ids } }, { destinationWarehouseId: { $in: ids } }] });
  }
  if (q.status === 'ACTIVE') and.push({ status: { $in: ACTIVE_TRANSFER_STATUSES } });
  else if (q.status === 'TERMINAL') and.push({ status: { $in: TERMINAL_TRANSFER_STATUSES } });
  else if (q.status) and.push({ status: q.status });
  if (q.warehouseId) {
    if (!canReadWarehouse(ctx.actor, q.warehouseId)) throw forbidden('You cannot view transfers for this warehouse');
    const w = oid(q.warehouseId);
    if (q.direction === 'OUTBOUND') and.push({ sourceWarehouseId: w });
    else if (q.direction === 'INBOUND') and.push({ destinationWarehouseId: w });
    else and.push({ $or: [{ sourceWarehouseId: w }, { destinationWarehouseId: w }] });
  }
  if (q.materialId) and.push({ materialIds: oid(q.materialId) });
  if (q.priority) and.push({ priority: q.priority });
  if (q.from || q.to) {
    and.push({ createdAt: { ...(q.from ? { $gte: new Date(q.from) } : {}), ...(q.to ? { $lte: new Date(q.to) } : {}) } });
  }
  if (q.overdue === 'true') {
    and.push({ status: { $in: ACTIVE_TRANSFER_STATUSES }, neededBy: { $lt: new Date(Date.now() - graceHours * 3_600_000) } });
  }
  if (q.q) {
    const prefix = new RegExp(`^${escapeRegex(q.q.toUpperCase())}`);
    const contains = new RegExp(escapeRegex(q.q), 'i');
    and.push({ $or: [{ number: prefix }, { number: contains }, { skus: prefix }, { sourceCode: prefix }, { destinationCode: prefix }, { reason: contains }] });
  }
  return { $and: and };
}

export async function listTransfers(ctx: RequestContext, q: TransferListQuery) {
  const { policy } = await getPolicy(ctx.actor.orgId);
  const filter = buildTransferFilter(ctx, q, policy.overdueGraceHours);
  const keyset = keysetFilter(q.sort, q.order, decodeCursor(q.cursor), SORT_KIND[q.sort]);
  const dir = q.order === 'asc' ? 1 : -1;
  const [docs, total] = await Promise.all([
    Transfer.find(Object.keys(keyset).length ? { $and: [filter, keyset] } : filter)
      .sort({ [q.sort]: dir, _id: dir })
      .limit(q.limit + 1)
      .lean<TransferDoc[]>(),
    Transfer.countDocuments(filter),
  ]);
  const hasMore = docs.length > q.limit;
  const page = docs.slice(0, q.limit);
  return {
    items: await toTransferSummaries(ctx, page),
    nextCursor: hasMore ? cursorFrom(page[page.length - 1]! as unknown as Record<string, unknown> & { _id: TransferDoc['_id'] }, q.sort) : null,
    total,
  };
}

export async function transferTimeline(ctx: RequestContext, id: string): Promise<{ transfer: { id: string; number: string }; entries: TimelineEntryDto[] }> {
  const t = await getVisibleTransfer(ctx, id);
  const [movements, ms, ws] = await Promise.all([
    Movement.find({ orgId: t.orgId, transferId: t._id }).sort({ createdAt: 1, _id: 1 }).lean<MovementDoc[]>(),
    loadMaterials(ctx.actor.orgId, t.materialIds),
    loadWarehouses(ctx.actor.orgId, [t.sourceWarehouseId, t.destinationWarehouseId]),
  ]);
  const entries: TimelineEntryDto[] = t.history.map((h, i) => ({
    id: `h${i}`,
    kind: 'STATUS',
    at: new Date(h.at).toISOString(),
    action: h.action,
    fromStatus: h.fromStatus ?? undefined,
    toStatus: h.toStatus,
    actor: { id: h.actorId, name: h.actorName, role: h.actorRole },
    summary: h.comment ?? '',
    metadata: h.metadata,
  }));
  for (const m of movements) {
    const mat = ms.get(m.materialId.toString());
    const scale = mat?.scale ?? 0;
    const wh = ws.get(m.warehouseId.toString())?.code ?? '';
    const qty = formatQuantity(Math.abs(m.delta !== 0 ? m.delta : m.reservedDelta), scale);
    const verb =
      m.type === 'RESERVATION' ? 'reserved at' : m.type === 'RESERVATION_RELEASE' ? 'released at' : m.type === 'TRANSFER_OUT' ? 'debited from' : 'credited to';
    entries.push({
      id: m._id.toString(),
      kind: 'MOVEMENT',
      at: m.createdAt.toISOString(),
      action: m.type,
      actor: { id: m.actorId, name: m.actorName },
      summary: `${qty} ${mat ? UOM_LABELS[mat.uom] : ''} ${mat?.sku ?? ''} ${verb} ${wh}`.replace(/\s+/g, ' ').trim(),
      metadata: { onHandAfter: m.onHandAfter, reservedAfter: m.reservedAfter, movementKey: m.movementKey, variance: m.varianceQuantity },
    });
  }
  entries.sort((a, b) => a.at.localeCompare(b.at) || (a.kind === 'STATUS' ? -1 : 1));
  return { transfer: { id: t._id.toString(), number: t.number }, entries };
}

export async function transferAudit(ctx: RequestContext, id: string) {
  const t = await getVisibleTransfer(ctx, id);
  const rows = await AuditEvent.find({ orgId: t.orgId, entityId: t._id }).sort({ at: 1 }).lean();
  return rows.map((r) => ({
    id: r._id.toString(),
    action: r.action,
    fromState: r.fromState,
    toState: r.toState,
    actor: { id: r.actorId, name: r.actorName, role: r.actorRole },
    requestId: r.requestId,
    metadata: r.metadata,
    at: r.at.toISOString(),
  }));
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection and quote every cell.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export async function exportTransfersCsv(ctx: RequestContext, q: TransferListQuery): Promise<string> {
  const { policy } = await getPolicy(ctx.actor.orgId);
  const filter = buildTransferFilter(ctx, q, policy.overdueGraceHours);
  const docs = await Transfer.find(filter).sort({ [q.sort]: q.order === 'asc' ? 1 : -1, _id: -1 }).limit(5000).lean<TransferDoc[]>();
  const summaries = await toTransferSummaries(ctx, docs);
  const header = ['Number', 'Status', 'Priority', 'Source', 'Destination', 'Line', 'SKU', 'Lot', 'Quantity', 'UOM', 'Dispatched', 'Received', 'Damaged', 'Accepted', 'Variance', 'Needed by', 'Overdue', 'Requested by', 'Created at', 'Updated at'];
  const rows: string[] = [header.map(csvCell).join(',')];
  for (const t of summaries) {
    for (const l of t.lines) {
      const f = (n: number | null) => (n === null ? '' : formatQuantity(n, l.material.scale, { grouping: false }));
      rows.push(
        [t.number, t.status, t.priority, t.source.code, t.destination.code, l.lineId, l.material.sku, l.lotKey, f(l.quantity), l.material.uom, f(l.dispatchedQuantity), f(l.receivedQuantity), f(l.damagedQuantity), f(l.acceptedQuantity), f(l.varianceQuantity), t.neededBy ?? '', t.overdue ? 'yes' : 'no', t.requestedBy.name, t.createdAt, t.updatedAt]
          .map(csvCell)
          .join(','),
      );
    }
  }
  return rows.join('\r\n');
}

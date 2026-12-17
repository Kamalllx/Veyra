import { z } from 'zod';
import {
  TRANSFER_ACTIONS,
  createTransferInputSchema,
  transferActionInputSchemas,
  transferListQuerySchema,
  type TransferAction,
} from '@veyra/contracts';
import { getTransferWorkflow, CURRENT_TRANSFER_WORKFLOW_VERSION } from '@veyra/domain';
import { type ApiRouter, idParams, markReplay } from '../../platform/http/router.js';
import { createTransfer, executeTransferAction } from './transfer.commands.js';
import { exportTransfersCsv, getVisibleTransfer, listTransfers, toTransferDto, transferAudit, transferTimeline } from './transfer.queries.js';
import { Movement, type MovementDoc } from '../inventory/inventory.models.js';
import { toMovementDtos } from '../inventory/inventory.module.js';

const actionParams = z.object({
  id: z.string().regex(/^[a-f0-9]{24}$/i),
  action: z.enum(TRANSFER_ACTIONS),
});

export function transferRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/transfers',
    summary: 'Search, filter, sort and paginate transfer history',
    tags: ['Transfers'],
    query: transferListQuerySchema,
    handler: async ({ ctx, query }) => listTransfers(ctx, query),
  });
  api.route({
    method: 'get',
    path: '/transfers/export.csv',
    summary: 'Export filtered transfer lines as CSV (max 5,000 transfers)',
    tags: ['Transfers'],
    query: transferListQuerySchema,
    produces: 'csv',
    handler: async ({ ctx, query, res }) => {
      const csv = await exportTransfersCsv(ctx, query);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="veyra-transfers-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(`\uFEFF${csv}`);
    },
  });
  api.route({
    method: 'post',
    path: '/transfers',
    summary: 'Create a multi-line stock transfer request',
    tags: ['Transfers'],
    body: createTransferInputSchema,
    idempotency: 'required',
    successStatus: 201,
    handler: async ({ ctx, body, res }) => {
      const { result, replayed } = await createTransfer(ctx, body);
      markReplay(res, replayed);
      return result;
    },
  });
  api.route({
    method: 'get',
    path: '/transfers/:id',
    summary: 'Transfer details including server-computed allowed actions',
    tags: ['Transfers'],
    params: idParams,
    handler: async ({ ctx, params }) => toTransferDto(ctx, await getVisibleTransfer(ctx, params.id)),
  });
  api.route({
    method: 'get',
    path: '/transfers/:id/timeline',
    summary: 'Status history merged with ledger movements',
    tags: ['Transfers'],
    params: idParams,
    handler: async ({ ctx, params }) => transferTimeline(ctx, params.id),
  });
  api.route({
    method: 'get',
    path: '/transfers/:id/movements',
    summary: 'Ledger movements posted by this transfer',
    tags: ['Transfers'],
    params: idParams,
    handler: async ({ ctx, params }) => {
      const t = await getVisibleTransfer(ctx, params.id);
      const rows = await Movement.find({ orgId: t.orgId, transferId: t._id }).sort({ createdAt: 1, _id: 1 }).lean<MovementDoc[]>();
      return { items: await toMovementDtos(ctx.actor.orgId, rows) };
    },
  });
  api.route({
    method: 'get',
    path: '/transfers/:id/audit',
    summary: 'Audit trail for one transfer',
    tags: ['Transfers'],
    params: idParams,
    handler: async ({ ctx, params }) => ({ items: await transferAudit(ctx, params.id) }),
  });
  api.route({
    method: 'post',
    path: '/transfers/:id/actions/:action',
    summary: 'Execute an allowlisted workflow command (approve, reject, cancel, dispatch, receive, resolve, complete)',
    description:
      'There is no generic status update. Each action is authorized against the transfer’s workflow version and the caller’s relation to the source/destination, guarded by expectedVersion, and executed exactly once per Idempotency-Key.',
    tags: ['Transfers'],
    params: actionParams,
    idempotency: 'required',
    handler: async ({ ctx, params, req, res }) => {
      const action = params.action as TransferAction;
      const input = transferActionInputSchemas[action].parse(req.body ?? {});
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { result, replayed } = await executeTransferAction(ctx, params.id, action, input as any);
      markReplay(res, replayed);
      return result;
    },
  });
  api.route({
    method: 'get',
    path: '/workflows/transfer',
    summary: 'The active transfer workflow definition (states, transitions, actors, stock effects)',
    tags: ['Transfers'],
    handler: async () => getTransferWorkflow(CURRENT_TRANSFER_WORKFLOW_VERSION),
  });
}

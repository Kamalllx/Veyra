import { Schema, model, Types } from 'mongoose';
import {
  DEFAULT_POLICY,
  operationalPolicySchema,
  updatePolicyInputSchema,
  type OperationalPolicy,
  type PolicyDto,
} from '@veyra/contracts';
import { permissions } from '@veyra/domain';
import { type ApiRouter } from '../../platform/http/router.js';
import { forbidden, versionConflict } from '../../platform/errors.js';
import { recordAudit } from '../../platform/audit.js';
import { recordEvents } from '../../platform/outbox.js';
import { runInTransaction } from '../../platform/uow.js';
import type { RequestContext } from '../../platform/request-context.js';

interface PolicyDoc {
  _id: Types.ObjectId;
  orgId: Types.ObjectId;
  version: number;
  policy: OperationalPolicy;
  updatedBy?: { id: string; name: string };
  changeNote?: string;
  updatedAt: Date;
}

const policySchema = new Schema<PolicyDoc>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, required: true },
    policy: { type: Schema.Types.Mixed, required: true },
    updatedBy: { id: String, name: String },
    changeNote: String,
    updatedAt: { type: Date, required: true },
  },
  { versionKey: false, minimize: false },
);
policySchema.index({ orgId: 1 }, { unique: true });
export const PolicyModel = model<PolicyDoc>('Policy', policySchema, 'policies');

const historySchema = new Schema<Omit<PolicyDoc, '_id'>>(
  {
    orgId: { type: Schema.Types.ObjectId, required: true },
    version: { type: Number, required: true },
    policy: { type: Schema.Types.Mixed, required: true },
    updatedBy: { id: String, name: String },
    changeNote: String,
    updatedAt: { type: Date, required: true },
  },
  { versionKey: false, minimize: false },
);
historySchema.index({ orgId: 1, version: -1 }, { unique: true });
export const PolicyHistory = model('PolicyHistory', historySchema, 'policy_history');

const cache = new Map<string, { at: number; value: { version: number; policy: OperationalPolicy } }>();
const CACHE_MS = 5_000;

/** Current org policy (read-mostly, cached briefly; never cached across a policy update in-process). */
export async function getPolicy(orgId: string): Promise<{ version: number; policy: OperationalPolicy }> {
  const hit = cache.get(orgId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  let doc = await PolicyModel.findOne({ orgId: new Types.ObjectId(orgId) }).lean();
  if (!doc) {
    await PolicyModel.updateOne(
      { orgId: new Types.ObjectId(orgId) },
      { $setOnInsert: { version: 1, policy: DEFAULT_POLICY, updatedAt: new Date(), changeNote: 'Default policy' } },
      { upsert: true },
    );
    doc = await PolicyModel.findOne({ orgId: new Types.ObjectId(orgId) }).lean();
  }
  const parsed = operationalPolicySchema.safeParse(doc!.policy);
  const value = { version: doc!.version, policy: parsed.success ? parsed.data : DEFAULT_POLICY };
  cache.set(orgId, { at: Date.now(), value });
  return value;
}

export function invalidatePolicyCache(orgId?: string): void {
  if (orgId) cache.delete(orgId);
  else cache.clear();
}

function toDto(doc: PolicyDoc): PolicyDto {
  return {
    version: doc.version,
    policy: operationalPolicySchema.parse(doc.policy),
    updatedAt: doc.updatedAt.toISOString(),
    updatedBy: doc.updatedBy?.id ? doc.updatedBy : undefined,
    changeNote: doc.changeNote,
  };
}

async function updatePolicy(
  ctx: RequestContext,
  input: { policy: OperationalPolicy; expectedVersion: number; changeNote: string },
): Promise<PolicyDto> {
  if (!permissions.managePolicy(ctx.actor)) throw forbidden();
  await getPolicy(ctx.actor.orgId);
  const result = await runInTransaction(async (session) => {
    const now = new Date();
    const doc = await PolicyModel.findOneAndUpdate(
      { orgId: new Types.ObjectId(ctx.actor.orgId), version: input.expectedVersion },
      {
        $set: {
          policy: input.policy,
          updatedAt: now,
          updatedBy: { id: ctx.actor.userId, name: ctx.actor.name },
          changeNote: input.changeNote,
        },
        $inc: { version: 1 },
      },
      { returnDocument: 'after', session },
    ).lean();
    if (!doc) throw versionConflict('The policy');
    await PolicyHistory.create(
      [{ orgId: doc.orgId, version: doc.version, policy: doc.policy, updatedBy: doc.updatedBy, changeNote: doc.changeNote, updatedAt: now }],
      { session },
    );
    await recordAudit(ctx, session, [
      { entityType: 'Policy', entityId: doc._id, entityLabel: `Policy v${doc.version}`, action: 'policy.update', metadata: { changeNote: input.changeNote, version: doc.version } },
    ]);
    await recordEvents(ctx, session, [
      { type: 'PolicyUpdated', aggregateType: 'Policy', aggregateId: doc._id.toString(), aggregateVersion: doc.version, warehouseIds: [], payload: { version: doc.version } },
    ]);
    return doc;
  });
  invalidatePolicyCache(ctx.actor.orgId);
  return toDto(result);
}

export function policyRoutes(api: ApiRouter): void {
  api.route({
    method: 'get',
    path: '/policy',
    summary: 'Get the current operational policy',
    tags: ['Settings'],
    handler: async ({ ctx }) => {
      await getPolicy(ctx.actor.orgId);
      const doc = await PolicyModel.findOne({ orgId: new Types.ObjectId(ctx.actor.orgId) }).lean();
      return toDto(doc!);
    },
  });
  api.route({
    method: 'put',
    path: '/policy',
    summary: 'Update the operational policy (admin, optimistic concurrency)',
    tags: ['Settings'],
    body: updatePolicyInputSchema,
    handler: async ({ ctx, body }) => updatePolicy(ctx, body),
  });
  api.route({
    method: 'get',
    path: '/policy/history',
    summary: 'Policy version history',
    tags: ['Settings'],
    handler: async ({ ctx }) => {
      const rows = await PolicyHistory.find({ orgId: new Types.ObjectId(ctx.actor.orgId) })
        .sort({ version: -1 })
        .limit(50)
        .lean();
      return rows.map((r) => ({
        version: r.version,
        changeNote: r.changeNote,
        updatedAt: r.updatedAt.toISOString(),
        updatedBy: r.updatedBy,
      }));
    },
  });
}

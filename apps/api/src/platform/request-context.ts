import type { Actor } from '@veyra/domain';

/** Everything a use case needs to know about the caller. Built by the HTTP layer, never by clients. */
export interface RequestContext {
  actor: Actor;
  requestId: string;
  correlationId: string;
  idempotencyKey?: string | undefined;
}

export function systemContext(orgId: string, requestId: string, name = 'Veyra automation'): RequestContext {
  return {
    actor: {
      userId: '000000000000000000000000',
      orgId,
      role: 'ADMIN',
      name,
      warehouseIds: [],
      channel: 'SYSTEM',
    },
    requestId,
    correlationId: requestId,
  };
}

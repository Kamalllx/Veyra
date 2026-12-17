import { describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import type { EventEnvelope } from '@veyra/contracts';
import { newStats, runLocalDeliveryOnce, runSqsConsumeOnce, runSqsPublishOnce } from './delivery.js';
import type { InternalApi } from './internal-client.js';

const log = pino({ level: 'silent' });
const envelope = (id: string): EventEnvelope => ({
  eventId: id,
  type: 'TransferCompleted',
  schemaVersion: 1,
  orgId: 'o1',
  aggregateType: 'Transfer',
  aggregateId: 'a1',
  aggregateVersion: 1,
  occurredAt: new Date().toISOString(),
  correlationId: 'c1',
  actorId: 'u1',
  warehouseIds: [],
  payload: {},
});

function fakeApi(over: Partial<InternalApi> = {}): InternalApi {
  return {
    claim: vi.fn(async () => [envelope('11111111-1111-1111-1111-111111111111'), envelope('22222222-2222-2222-2222-222222222222')]),
    complete: vi.fn(async () => true),
    fail: vi.fn(async () => 'RETRY' as const),
    process: vi.fn(async () => ({ consumers: [] })),
    radarScan: vi.fn(async () => ({})),
    maintenance: vi.fn(async () => ({})),
    ...over,
  };
}

describe('local delivery', () => {
  it('processes and acknowledges each claimed event', async () => {
    const api = fakeApi();
    const stats = newStats();
    expect(await runLocalDeliveryOnce(api, 'w1', 10, 60, stats, log)).toBe(2);
    expect(api.complete).toHaveBeenCalledTimes(2);
    expect(stats.processed).toBe(2);
  });

  it('reports failures for retry and counts dead letters', async () => {
    let n = 0;
    const api = fakeApi({
      process: vi.fn(async () => {
        n += 1;
        if (n === 1) throw new Error('boom');
        return { consumers: [] };
      }),
      fail: vi.fn(async () => 'DEAD' as const),
    });
    const stats = newStats();
    await runLocalDeliveryOnce(api, 'w1', 10, 60, stats, log);
    expect(api.fail).toHaveBeenCalledWith('11111111-1111-1111-1111-111111111111', 'w1', 'boom');
    expect(api.complete).toHaveBeenCalledTimes(1);
    expect(stats).toMatchObject({ failed: 1, deadLettered: 1, processed: 1 });
  });
});

describe('SQS delivery', () => {
  it('publishes identifiers only and acknowledges successful entries', async () => {
    const api = fakeApi();
    const send = vi.fn(async () => ({ Failed: [{ Id: '1', SenderFault: false, Code: 'X' }] }));
    const stats = newStats();
    await runSqsPublishOnce(api, { send } as never, 'q', 'w1', 10, 60, stats, log);
    const body = JSON.parse((send.mock.calls[0] as unknown as [{ input: { Entries: { MessageBody: string }[] } }])[0].input.Entries[0]!.MessageBody);
    expect(Object.keys(body).sort()).toEqual(['eventId', 'orgId', 'schemaVersion', 'type']);
    expect(api.complete).toHaveBeenCalledTimes(1);
    expect(api.fail).toHaveBeenCalledTimes(1);
  });

  it('deletes messages only after successful processing', async () => {
    const api = fakeApi({ process: vi.fn(async () => { throw new Error('consumer down'); }) });
    const send = vi.fn(async (cmd: { constructor: { name: string } }) => {
      if (cmd.constructor.name === 'ReceiveMessageCommand') return { Messages: [{ Body: JSON.stringify({ eventId: '11111111-1111-1111-1111-111111111111' }), ReceiptHandle: 'r1' }, { Body: 'not json' }] };
      return {};
    });
    const stats = newStats();
    await runSqsConsumeOnce(api, { send } as never, 'q', stats, log);
    expect(send.mock.calls.filter((c) => (c[0] as { constructor: { name: string } }).constructor.name === 'DeleteMessageCommand')).toHaveLength(0);
    expect(stats.failed).toBe(2);
  });
});

import type { EventEnvelope } from '@veyra/contracts';

export class InternalApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'InternalApiError';
  }
}

/** Port for the narrowly scoped internal operations the worker may invoke on the domain API. */
export interface InternalApi {
  claim(workerId: string, limit: number, leaseSeconds: number): Promise<EventEnvelope[]>;
  complete(eventId: string, workerId: string, status: 'PUBLISHED' | 'PROCESSED'): Promise<boolean>;
  fail(eventId: string, workerId: string, error: string): Promise<'RETRY' | 'DEAD' | 'NOT_OWNER'>;
  process(eventId: string): Promise<{ consumers: { name: string; outcome: string }[] }>;
  radarScan(): Promise<unknown>;
  maintenance(): Promise<Record<string, number>>;
}

/** HTTP adapter: service-token authenticated calls to the API's private listener. */
export class HttpInternalApi implements InternalApi {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs = 30_000,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new InternalApiError(res.status, `${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : {}) as T;
  }

  async claim(workerId: string, limit: number, leaseSeconds: number) {
    return (await this.call<{ events: EventEnvelope[] }>('POST', '/internal/v1/outbox/claim', { workerId, limit, leaseSeconds })).events;
  }
  async complete(eventId: string, workerId: string, status: 'PUBLISHED' | 'PROCESSED') {
    return (await this.call<{ ok: boolean }>('POST', `/internal/v1/outbox/${eventId}/complete`, { workerId, status })).ok;
  }
  async fail(eventId: string, workerId: string, error: string) {
    return (await this.call<{ outcome: 'RETRY' | 'DEAD' | 'NOT_OWNER' }>('POST', `/internal/v1/outbox/${eventId}/fail`, { workerId, error })).outcome;
  }
  async process(eventId: string) {
    return this.call<{ consumers: { name: string; outcome: string }[] }>('POST', `/internal/v1/events/${eventId}/process`);
  }
  async radarScan() {
    return this.call<unknown>('POST', '/internal/v1/scans/radar');
  }
  async maintenance() {
    return this.call<Record<string, number>>('POST', '/internal/v1/maintenance');
  }
}

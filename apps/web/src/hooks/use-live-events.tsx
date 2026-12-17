'use client';

import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { LiveEventDto } from '@veyra/contracts';

export type LiveStatus = 'connecting' | 'live' | 'polling';

const INVALIDATE: Record<LiveEventDto['aggregateType'], string[][]> = {
  Transfer: [['transfers'], ['transfer'], ['inventory'], ['dashboard'], ['discrepancies'], ['movements'], ['traceability'], ['network']],
  Inventory: [['inventory'], ['dashboard'], ['movements'], ['traceability'], ['network'], ['warehouse']],
  Alert: [['alerts'], ['dashboard'], ['network']],
  Proposal: [['proposals'], ['dashboard'], ['transfers']],
  Warehouse: [['warehouses'], ['warehouse'], ['network']],
  Material: [['materials']],
  Policy: [['policy'], ['alerts']],
};

const LiveContext = React.createContext<{ status: LiveStatus; recent: LiveEventDto[] }>({ status: 'connecting', recent: [] });
export const useLive = () => React.useContext(LiveContext);

/**
 * Subscribes to Server-Sent Events from the API and invalidates affected queries. Events are
 * hints only — data is always refetched from the authoritative REST endpoints. When SSE is not
 * available (proxy buffering, network policy), queries keep their polling intervals as fallback.
 */
export function LiveEventsProvider({ children }: { children: React.ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = React.useState<LiveStatus>('connecting');
  const [recent, setRecent] = React.useState<LiveEventDto[]>([]);

  React.useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let pending = new Set<string>();
    let flush: ReturnType<typeof setTimeout> | undefined;

    const scheduleInvalidate = (type: LiveEventDto['aggregateType']) => {
      for (const key of INVALIDATE[type] ?? []) pending.add(JSON.stringify(key));
      if (flush) return;
      flush = setTimeout(() => {
        for (const k of pending) void qc.invalidateQueries({ queryKey: JSON.parse(k) as string[] });
        pending = new Set();
        flush = undefined;
      }, 300);
    };

    const connect = () => {
      es = new EventSource('/api/v1/events/stream', { withCredentials: true });
      es.addEventListener('ready', () => {
        attempts = 0;
        setStatus('live');
      });
      es.addEventListener('domain', (e) => {
        try {
          const evt = JSON.parse((e as MessageEvent<string>).data) as LiveEventDto;
          setRecent((r) => [evt, ...r.filter((x) => x.eventId !== evt.eventId)].slice(0, 30));
          scheduleInvalidate(evt.aggregateType);
        } catch {
          /* ignore malformed hint */
        }
      });
      es.onerror = () => {
        es?.close();
        setStatus('polling');
        attempts += 1;
        retry = setTimeout(connect, Math.min(30_000, 2_000 * 2 ** Math.min(attempts, 4)));
      };
    };
    connect();
    return () => {
      es?.close();
      if (retry) clearTimeout(retry);
      if (flush) clearTimeout(flush);
    };
  }, [qc]);

  return <LiveContext.Provider value={{ status, recent }}>{children}</LiveContext.Provider>;
}

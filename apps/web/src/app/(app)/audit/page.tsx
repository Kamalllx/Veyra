'use client';

import * as React from 'react';
import Link from 'next/link';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ChevronDown, Download, ScrollText } from 'lucide-react';
import type { AuditEventDto } from '@veyra/contracts';
import { api, qs } from '@/lib/api';
import { cn, dateTime, titleCase } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { Callout, EmptyState, ErrorState, LoadingRows } from '@/components/app/display';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

const ENTITY_TYPES = ['Transfer', 'Inventory', 'Warehouse', 'Material', 'Proposal', 'User', 'Policy', 'Route', 'Alert', 'AgentRun', 'System'];

function entityHref(a: AuditEventDto): string | undefined {
  if (a.entityType === 'Transfer') return `/transfers/${a.entityId}`;
  if (a.entityType === 'Warehouse') return `/warehouses/${a.entityId}`;
  if (a.entityType === 'Proposal') return `/intelligence/proposals/${a.entityId}`;
  return undefined;
}

export default function AuditPage() {
  const { user } = useAuth();
  const [entityType, setEntityType] = React.useState<string | undefined>();
  const [action, setAction] = React.useState<string | undefined>();
  const [from, setFrom] = React.useState('');
  const [to, setTo] = React.useState('');
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const actions = useQuery({ queryKey: ['audit', 'actions'], queryFn: () => api<{ items: string[] }>('/audit/actions').then((r) => r.items) });
  const query = { entityType, action, from: from ? new Date(from).toISOString() : undefined, to: to ? new Date(`${to}T23:59:59`).toISOString() : undefined };
  const list = useInfiniteQuery({
    queryKey: ['audit', query],
    queryFn: ({ pageParam }) => api<{ items: AuditEventDto[]; nextCursor: string | null }>('/audit', { query: { ...query, limit: 50, cursor: pageParam } }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (l) => l.nextCursor ?? undefined,
  });
  if (user.role === 'OPERATOR') return <Callout tone="warning" title="Not available">Audit logs are available to managers, auditors and admins.</Callout>;
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <>
      <PageHeader
        title="Audit log"
        description="Append-only record of every state change, written in the same transaction as the change itself. Managers see entries for their warehouses."
        actions={
          <Button variant="outline" asChild>
            <a href={`/api/v1/audit/export.csv${qs(query)}`} download>
              <Download /> Export CSV
            </a>
          </Button>
        }
      />
      <Section>
        <div className="grid gap-2 border-b p-3 sm:grid-cols-2 lg:grid-cols-4">
          <Select value={entityType ?? 'ALL'} onValueChange={(v) => setEntityType(v === 'ALL' ? undefined : v)}>
            <SelectTrigger aria-label="Entity type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All entities</SelectItem>
              {ENTITY_TYPES.map((e) => (
                <SelectItem key={e} value={e}>
                  {e}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={action ?? 'ALL'} onValueChange={(v) => setAction(v === 'ALL' ? undefined : v)}>
            <SelectTrigger aria-label="Action">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All actions</SelectItem>
              {(actions.data ?? []).map((a) => (
                <SelectItem key={a} value={a}>
                  {a}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
        </div>
        {list.error ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : list.isLoading ? (
          <LoadingRows />
        ) : rows.length === 0 ? (
          <EmptyState icon={ScrollText} title="No audit entries match" />
        ) : (
          <ul className="divide-y">
            {rows.map((a) => {
              const href = entityHref(a);
              const open = expanded === a.id;
              return (
                <li key={a.id} className="px-4 py-2.5">
                  <div className="grid items-center gap-2 sm:grid-cols-[150px_1fr_auto]">
                    <time className="font-mono text-xs text-muted-foreground">{dateTime(a.at)}</time>
                    <div className="min-w-0 text-sm">
                      <span className="font-mono text-[12.5px] font-medium">{a.action}</span>{' '}
                      <span className="text-muted-foreground">on</span> {href ? <Link href={href} className="hover:underline">{a.entityLabel ?? a.entityType}</Link> : (a.entityLabel ?? a.entityType)}
                      {a.fromState || a.toState ? <span className="text-muted-foreground"> · {a.fromState ? `${titleCase(a.fromState)} → ` : ''}{a.toState ? titleCase(a.toState) : ''}</span> : null}
                      <span className="text-muted-foreground"> · by {a.actor.name}{a.actor.role ? ` (${titleCase(a.actor.role)})` : ''}</span>
                    </div>
                    {a.metadata && (
                      <button onClick={() => setExpanded(open ? null : a.id)} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" aria-expanded={open}>
                        Details <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
                      </button>
                    )}
                  </div>
                  {open && a.metadata && (
                    <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted/60 p-3 font-mono text-[11.5px]">{JSON.stringify({ requestId: a.requestId, ...a.metadata }, null, 2)}</pre>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {list.hasNextPage && (
          <div className="border-t p-2.5 text-center">
            <Button variant="outline" size="sm" onClick={() => void list.fetchNextPage()} loading={list.isFetchingNextPage}>
              Load older entries
            </Button>
          </div>
        )}
      </Section>
    </>
  );
}

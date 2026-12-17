'use client';

import * as React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Bot, CheckCircle2, TriangleAlert } from 'lucide-react';
import type { TransferSummaryDto } from '@veyra/contracts';
import { api } from '@/lib/api';
import { dateTime, hours, titleCase } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { Code, EmptyState, ErrorState, LoadingRows, Pill, Qty, StatusBadge } from '@/components/app/display';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/primitives';
import { usePolicy } from '@/lib/queries';

interface Item {
  transfer: TransferSummaryDto;
  discrepancy: {
    openedAt: string;
    openedBy: { name: string };
    ageHours: number;
    lines: { lineId: string; expected: number; received: number; damaged: number; kind: string }[];
    resolvedAt?: string;
    resolution?: string;
    resolutionReason?: string;
  };
}

export default function DiscrepanciesPage() {
  const [state, setState] = React.useState<'OPEN' | 'RESOLVED' | 'ALL'>('OPEN');
  const policy = usePolicy();
  const list = useQuery({ queryKey: ['discrepancies', state], queryFn: () => api<{ items: Item[] }>('/discrepancies', { query: { state } }).then((r) => r.items), refetchInterval: 30_000 });
  const escalation = policy.data?.policy.discrepancyEscalationHours ?? 24;
  return (
    <>
      <PageHeader
        title="Receipt discrepancies"
        description="Transfers whose physical receipt did not match dispatch. Stock stays reserved at the source and nothing is reconciled until a verified recount or an admin-approved variance."
        actions={
          <Button variant="outline" asChild>
            <Link href={`/copilot?prompt=${encodeURIComponent('Which transfers have unresolved receipt discrepancies, and what should we do about each?')}`}>
              <Bot /> Investigate with copilot
            </Link>
          </Button>
        }
      />
      <Tabs value={state} onValueChange={(v) => setState(v as typeof state)} className="mb-4">
        <TabsList>
          <TabsTrigger value="OPEN">Open</TabsTrigger>
          <TabsTrigger value="RESOLVED">Resolved</TabsTrigger>
          <TabsTrigger value="ALL">All</TabsTrigger>
        </TabsList>
      </Tabs>
      {list.error ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : !list.data ? (
        <LoadingRows />
      ) : list.data.length === 0 ? (
        <Section>
          <EmptyState icon={CheckCircle2} title={state === 'OPEN' ? 'No open discrepancies' : 'Nothing here'} description="Receipts that match dispatch move straight to RECEIVED." />
        </Section>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {list.data.map(({ transfer: t, discrepancy: d }) => {
            const stale = !d.resolvedAt && d.ageHours >= escalation;
            return (
              <Section key={t.id}>
                <div className="flex flex-wrap items-start justify-between gap-2 border-b px-4 py-3">
                  <div>
                    <Link href={`/transfers/${t.id}`} className="font-mono text-sm font-semibold hover:underline">
                      {t.number}
                    </Link>
                    <div className="text-xs text-muted-foreground">
                      <Code>{t.source.code}</Code> → <Code>{t.destination.code}</Code> · opened {dateTime(d.openedAt)} by {d.openedBy.name}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {stale && <Pill tone="danger" icon={TriangleAlert}>Stale {hours(d.ageHours)}</Pill>}
                    <StatusBadge status={t.status} />
                  </div>
                </div>
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 text-left font-medium">Material</th>
                      <th className="px-4 py-2 text-left font-medium">Kind</th>
                      <th className="px-4 py-2 text-right font-medium">Expected</th>
                      <th className="px-4 py-2 text-right font-medium">Received</th>
                      <th className="px-4 py-2 text-right font-medium">Damaged</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.lines.map((l) => {
                      const line = t.lines.find((x) => x.lineId === l.lineId);
                      const scale = line?.material.scale ?? 0;
                      return (
                        <tr key={l.lineId} className="border-t">
                          <td className="px-4 py-2"><Code>{line?.material.sku}</Code></td>
                          <td className="px-4 py-2 text-xs text-destructive">{titleCase(l.kind)}</td>
                          <td className="px-4 py-2 text-right"><Qty value={l.expected} scale={scale} /></td>
                          <td className="px-4 py-2 text-right"><Qty value={l.received} scale={scale} /></td>
                          <td className="px-4 py-2 text-right"><Qty value={l.damaged} scale={scale} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="flex items-center justify-between gap-2 border-t px-4 py-2.5 text-xs">
                  {d.resolvedAt ? (
                    <span className="text-muted-foreground">
                      Resolved {dateTime(d.resolvedAt)} · {d.resolution === 'RECOUNT' ? 'verified recount' : 'variance accepted'}
                      {d.resolutionReason ? ` — “${d.resolutionReason}”` : ''}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Open for {hours(d.ageHours)} · escalation after {escalation}h</span>
                  )}
                  <Link href={`/transfers/${t.id}`} className="font-medium text-primary hover:underline">
                    {d.resolvedAt ? 'View' : 'Resolve'}
                  </Link>
                </div>
              </Section>
            );
          })}
        </div>
      )}
    </>
  );
}

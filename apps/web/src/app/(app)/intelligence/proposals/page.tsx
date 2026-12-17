'use client';

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, ClipboardList } from 'lucide-react';
import type { ProposalDto, ProposalState } from '@veyra/contracts';
import { api } from '@/lib/api';
import { relativeTime, titleCase } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { Code, EmptyState, Money, Pill, Qty } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/primitives';

const STATE_TONE: Record<ProposalState, 'primary' | 'success' | 'neutral' | 'warning' | 'danger'> = {
  PROPOSED: 'primary',
  CONFIRMED: 'success',
  REJECTED: 'neutral',
  EXPIRED: 'neutral',
  STALE: 'warning',
};

export default function ProposalsPage() {
  const [state, setState] = React.useState<ProposalState | 'ALL'>('ALL');
  const list = useQuery({ queryKey: ['proposals', state], queryFn: () => api<{ items: ProposalDto[] }>('/proposals', { query: { state, limit: 100 } }).then((r) => r.items), refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title="Proposals" description="Rebalancing plans prepared by people or the Operations Copilot. Confirming one creates REQUESTED transfers; approval and execution follow the normal workflow." />
      <Tabs value={state} onValueChange={(v) => setState(v as typeof state)} className="mb-4">
        <TabsList>
          {(['ALL', 'PROPOSED', 'CONFIRMED', 'REJECTED', 'EXPIRED', 'STALE'] as const).map((s) => (
            <TabsTrigger key={s} value={s}>
              {s === 'ALL' ? 'All' : titleCase(s)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Section>
        <DataTable
          rows={list.data}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => void list.refetch()}
          rowKey={(p) => p.id}
          rowHref={(p) => `/intelligence/proposals/${p.id}`}
          empty={<EmptyState icon={ClipboardList} title="No proposals" description="Create one from the rebalancer, a what-if scenario, or the Operations Copilot." />}
          columns={[
            { key: 'm', header: 'Material', cell: (p) => <Code>{p.material.sku}</Code> },
            { key: 'legs', header: 'Moves', cell: (p) => <span className="text-xs">{p.legs.map((l) => `${l.source.code}→${l.destination.code}`).join(', ')}</span> },
            { key: 'q', header: 'Quantity', align: 'right', cell: (p) => <Qty value={p.totals.quantity} scale={p.material.scale} uom={p.material.uom} /> },
            { key: 'c', header: 'Est. cost', align: 'right', hideBelow: 'md', cell: (p) => <Money paise={p.totals.costPaise} /> },
            { key: 'src', header: 'Origin', hideBelow: 'md', cell: (p) => (p.agentRunId ? <Pill tone="info" icon={Bot}>Copilot</Pill> : <span className="text-xs">{p.createdBy.name}</span>) },
            { key: 's', header: 'State', cell: (p) => <Pill tone={STATE_TONE[p.state]}>{titleCase(p.state)}</Pill> },
            { key: 't', header: 'Transfers', hideBelow: 'lg', cell: (p) => <span className="font-mono text-xs">{p.transferNumbers.join(', ') || '—'}</span> },
            { key: 'at', header: 'Created', align: 'right', cell: (p) => <span className="text-xs text-muted-foreground">{relativeTime(p.createdAt)}</span> },
          ]}
        />
      </Section>
    </>
  );
}

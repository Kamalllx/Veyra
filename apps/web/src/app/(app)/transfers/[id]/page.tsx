'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Bot, Check, ClipboardList, Copy } from 'lucide-react';
import type { AuditEventDto, MovementDto, TimelineEntryDto, TransferDto, TransferStatus } from '@veyra/contracts';
import { api } from '@/lib/api';
import { cn, dateTime, relativeTime, titleCase } from '@/lib/utils';
import { DefinitionList, PageHeader, Section } from '@/components/app/page';
import { Callout, Code, ErrorState, LoadingRows, PriorityBadge, Qty, StatusBadge } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { TransferActions } from '@/components/app/transfer-actions';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/primitives';

const STEPS: TransferStatus[] = ['REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'COMPLETED'];

function Stepper({ t }: { t: TransferDto }) {
  const terminalBad = t.status === 'REJECTED' || t.status === 'CANCELLED';
  const currentIndex = t.status === 'DISCREPANCY' ? 3 : STEPS.indexOf(t.status);
  return (
    <ol className="grid grid-cols-5 gap-1" aria-label="Transfer progress">
      {STEPS.map((s, i) => {
        const at = t.milestones[s];
        const done = !!at && (i < currentIndex || t.status === 'COMPLETED' || (i === currentIndex && !terminalBad));
        const current = i === currentIndex && !terminalBad && t.status !== 'COMPLETED';
        const discrepancy = s === 'RECEIVED' && t.status === 'DISCREPANCY';
        return (
          <li key={s} className="min-w-0" aria-current={current ? 'step' : undefined}>
            <div className={cn('h-1.5 rounded-full', discrepancy ? 'bg-destructive' : done ? 'bg-primary' : current ? 'bg-primary/40' : 'bg-muted')} />
            <div className="mt-2 flex items-center gap-1 text-xs font-medium">
              {done && !discrepancy && <Check className="size-3 text-primary" aria-hidden />}
              <span className={cn(!done && !current && 'text-muted-foreground', discrepancy && 'text-destructive')}>{discrepancy ? 'Discrepancy' : titleCase(s)}</span>
            </div>
            <div className="truncate text-[11px] text-muted-foreground">{at ? dateTime(at) : '—'}</div>
          </li>
        );
      })}
    </ol>
  );
}

function Timeline({ entries }: { entries: TimelineEntryDto[] }) {
  return (
    <ol className="relative space-y-4 border-l pl-5">
      {entries.map((e) => (
        <li key={e.id} className="relative">
          <span className={cn('absolute -left-[26px] top-1 size-3 rounded-full border-2 border-card', e.kind === 'STATUS' ? 'bg-primary' : 'bg-muted-foreground/40')} aria-hidden />
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            {e.kind === 'STATUS' ? (
              <>
                <span className="text-sm font-medium">{titleCase(e.action)}</span>
                {e.toStatus && <StatusBadge status={e.toStatus} />}
              </>
            ) : (
              <span className="text-sm">{e.summary}</span>
            )}
            <span className="text-xs text-muted-foreground">
              {e.actor.name}
              {e.actor.role ? ` · ${titleCase(e.actor.role)}` : ''} · {dateTime(e.at)}
            </span>
          </div>
          {e.kind === 'STATUS' && e.summary && <p className="mt-1 text-sm text-muted-foreground">“{e.summary}”</p>}
          {e.kind === 'MOVEMENT' && e.metadata && (
            <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
              {String(e.metadata.movementKey)} · on-hand after {String(e.metadata.onHandAfter)} · reserved after {String(e.metadata.reservedAfter)}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

export default function TransferDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [copied, setCopied] = React.useState(false);
  const transfer = useQuery({ queryKey: ['transfer', id], queryFn: () => api<TransferDto>(`/transfers/${id}`), refetchInterval: 20_000 });
  const timeline = useQuery({ queryKey: ['transfer', id, 'timeline', transfer.data?.version], queryFn: () => api<{ entries: TimelineEntryDto[] }>(`/transfers/${id}/timeline`), enabled: !!transfer.data });
  const movements = useQuery({ queryKey: ['transfer', id, 'movements', transfer.data?.version], queryFn: () => api<{ items: MovementDto[] }>(`/transfers/${id}/movements`), enabled: !!transfer.data });
  const audit = useQuery({ queryKey: ['transfer', id, 'audit', transfer.data?.version], queryFn: () => api<{ items: AuditEventDto[] }>(`/transfers/${id}/audit`), enabled: !!transfer.data });

  if (transfer.error) return <ErrorState error={transfer.error} onRetry={() => void transfer.refetch()} />;
  if (!transfer.data) return <LoadingRows rows={8} />;
  const t = transfer.data;
  const hasVariance = t.lines.some((l) => (l.varianceQuantity ?? 0) > 0);

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Transfers', href: '/transfers' }, { label: t.number }]}
        title={
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{t.number}</span>
            <button
              onClick={() => {
                void navigator.clipboard.writeText(t.number);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
              className="rounded p-1 text-muted-foreground hover:text-foreground"
              aria-label="Copy transfer number"
            >
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            </button>
          </span>
        }
        meta={
          <>
            <StatusBadge status={t.status} />
            <PriorityBadge priority={t.priority} />
            {t.overdue && <span className="text-xs font-medium text-destructive">Overdue</span>}
            <span className="text-xs text-muted-foreground">
              <Code>{t.source.code}</Code> → <Code>{t.destination.code}</Code> · requested by {t.requestedBy.name} {relativeTime(t.createdAt)} · workflow v{t.workflowVersion}
            </span>
          </>
        }
        actions={
          <>
            <Button variant="ghost" asChild>
              <Link href={`/copilot?transferId=${t.id}&prompt=${encodeURIComponent(`Explain the status of ${t.number} and what should happen next.`)}`}>
                <Bot /> Ask copilot
              </Link>
            </Button>
            <TransferActions transfer={t} />
          </>
        }
      />

      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Section>
            <div className="p-4">
              <Stepper t={t} />
            </div>
            {(t.status === 'REJECTED' || t.status === 'CANCELLED') && (
              <div className="border-t px-4 py-3">
                <Callout tone="neutral" title={`Transfer ${t.status.toLowerCase()}`}>
                  {t.status === 'CANCELLED' && t.milestones.APPROVED ? 'Its reservation was released back to available stock.' : 'No stock was moved.'}
                </Callout>
              </div>
            )}
          </Section>

          {t.discrepancy && (
            <Section title="Receipt discrepancy" description={t.discrepancy.resolvedAt ? `Resolved ${dateTime(t.discrepancy.resolvedAt)} by ${t.discrepancy.resolvedBy?.name} — ${t.discrepancy.resolution === 'RECOUNT' ? 'verified recount' : 'variance accepted'}` : `Opened ${relativeTime(t.discrepancy.openedAt)} by ${t.discrepancy.openedBy.name}. Stock remains reserved at ${t.source.code} until resolved.`}>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50 text-xs text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 text-left font-medium">Line</th>
                      <th className="px-4 py-2 text-left font-medium">Kind</th>
                      <th className="px-4 py-2 text-right font-medium">Expected</th>
                      <th className="px-4 py-2 text-right font-medium">Received</th>
                      <th className="px-4 py-2 text-right font-medium">Damaged</th>
                    </tr>
                  </thead>
                  <tbody>
                    {t.discrepancy.lines.map((d) => {
                      const l = t.lines.find((x) => x.lineId === d.lineId)!;
                      return (
                        <tr key={d.lineId} className="border-t">
                          <td className="px-4 py-2">
                            <Code>{l.material.sku}</Code>
                          </td>
                          <td className="px-4 py-2 text-xs text-destructive">{titleCase(d.kind)}</td>
                          <td className="px-4 py-2 text-right"><Qty value={d.expected} scale={l.material.scale} uom={l.material.uom} /></td>
                          <td className="px-4 py-2 text-right"><Qty value={d.received} scale={l.material.scale} uom={l.material.uom} /></td>
                          <td className="px-4 py-2 text-right"><Qty value={d.damaged} scale={l.material.scale} uom={l.material.uom} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {t.discrepancy.resolutionReason && <p className="border-t px-4 py-2.5 text-sm text-muted-foreground">Resolution note: “{t.discrepancy.resolutionReason}”</p>}
            </Section>
          )}

          <Section title="Lines" description={hasVariance ? 'Variance is written off as transit loss when the transfer completes.' : undefined}>
            <DataTable
              rows={t.lines}
              rowKey={(l) => l.lineId}
              columns={[
                {
                  key: 'material',
                  header: 'Material',
                  cell: (l) => (
                    <Link href={`/traceability?materialId=${l.material.id}${l.lotKey !== 'UNTRACKED' ? `&lotKey=${l.lotKey}` : ''}`} className="hover:underline">
                      <Code>{l.material.sku}</Code>
                      <div className="text-xs text-muted-foreground">{l.material.name}</div>
                    </Link>
                  ),
                },
                { key: 'lot', header: 'Lot', hideBelow: 'md', cell: (l) => (l.lotKey === 'UNTRACKED' ? <span className="text-xs text-muted-foreground">—</span> : <Code>{l.lotKey}</Code>) },
                { key: 'qty', header: 'Requested', align: 'right', cell: (l) => <Qty value={l.quantity} scale={l.material.scale} uom={l.material.uom} /> },
                { key: 'dispatched', header: 'Dispatched', align: 'right', hideBelow: 'sm', cell: (l) => <Qty value={l.dispatchedQuantity} scale={l.material.scale} /> },
                { key: 'received', header: 'Received', align: 'right', hideBelow: 'sm', cell: (l) => <Qty value={l.receivedQuantity} scale={l.material.scale} /> },
                { key: 'damaged', header: 'Damaged', align: 'right', hideBelow: 'md', cell: (l) => <Qty value={l.damagedQuantity} scale={l.material.scale} /> },
                { key: 'accepted', header: 'Accepted', align: 'right', hideBelow: 'md', cell: (l) => <Qty value={l.acceptedQuantity} scale={l.material.scale} /> },
                { key: 'variance', header: 'Variance', align: 'right', hideBelow: 'lg', cell: (l) => <Qty value={l.varianceQuantity} scale={l.material.scale} className={(l.varianceQuantity ?? 0) > 0 ? 'text-destructive' : ''} /> },
              ]}
            />
          </Section>

          <Section>
            <Tabs defaultValue="timeline" className="p-4">
              <TabsList>
                <TabsTrigger value="timeline">Timeline</TabsTrigger>
                <TabsTrigger value="ledger">Ledger ({movements.data?.items.length ?? 0})</TabsTrigger>
                <TabsTrigger value="audit">Audit ({audit.data?.items.length ?? 0})</TabsTrigger>
              </TabsList>
              <TabsContent value="timeline" className="pt-5">
                {timeline.data ? <Timeline entries={timeline.data.entries} /> : <LoadingRows rows={4} />}
              </TabsContent>
              <TabsContent value="ledger" className="pt-4">
                <DataTable
                  rows={movements.data?.items}
                  loading={movements.isLoading}
                  rowKey={(m) => m.id}
                  dense
                  empty={<p className="py-6 text-center text-sm text-muted-foreground">No ledger movements yet — book stock moves only at approval (reservation) and completion.</p>}
                  columns={[
                    { key: 'type', header: 'Type', cell: (m) => <span className="text-xs font-medium">{titleCase(m.type)}</span> },
                    { key: 'wh', header: 'Warehouse', cell: (m) => <Code>{m.warehouse.code}</Code> },
                    { key: 'sku', header: 'Material', cell: (m) => <Code>{m.material.sku}</Code> },
                    { key: 'delta', header: 'On-hand Δ', align: 'right', cell: (m) => <Qty value={m.delta} scale={m.material.scale} signed className={m.delta < 0 ? 'text-destructive' : m.delta > 0 ? 'text-success' : ''} /> },
                    { key: 'rdelta', header: 'Reserved Δ', align: 'right', cell: (m) => <Qty value={m.reservedDelta} scale={m.material.scale} signed /> },
                    { key: 'after', header: 'On-hand after', align: 'right', hideBelow: 'md', cell: (m) => <Qty value={m.onHandAfter} scale={m.material.scale} /> },
                    { key: 'at', header: 'At', align: 'right', hideBelow: 'sm', cell: (m) => <span className="text-xs text-muted-foreground">{dateTime(m.createdAt)}</span> },
                  ]}
                />
              </TabsContent>
              <TabsContent value="audit" className="pt-4">
                <DataTable
                  rows={audit.data?.items}
                  loading={audit.isLoading}
                  rowKey={(a) => a.id}
                  dense
                  columns={[
                    { key: 'action', header: 'Action', cell: (a) => <span className="font-mono text-xs">{a.action}</span> },
                    { key: 'states', header: 'Transition', cell: (a) => <span className="text-xs">{a.fromState ? `${titleCase(a.fromState)} → ` : ''}{a.toState ? titleCase(a.toState) : '—'}</span> },
                    { key: 'actor', header: 'Actor', cell: (a) => <span className="text-xs">{a.actor.name}</span> },
                    { key: 'req', header: 'Request ID', hideBelow: 'lg', cell: (a) => <span className="font-mono text-[11px] text-muted-foreground">{a.requestId.slice(0, 13)}</span> },
                    { key: 'at', header: 'At', align: 'right', cell: (a) => <span className="text-xs text-muted-foreground">{dateTime(a.at)}</span> },
                  ]}
                />
              </TabsContent>
            </Tabs>
          </Section>
        </div>

        <div className="space-y-4">
          <Section title="Details">
            <div className="p-4">
              <DefinitionList
                className="sm:grid-cols-1"
                items={[
                  { label: 'Source', value: <Link className="hover:underline" href={`/warehouses/${t.source.id}`}><Code>{t.source.code}</Code> · {t.source.name}</Link> },
                  { label: 'Destination', value: <Link className="hover:underline" href={`/warehouses/${t.destination.id}`}><Code>{t.destination.code}</Code> · {t.destination.name}</Link> },
                  { label: 'Needed by', value: t.neededBy ? dateTime(t.neededBy) : '—' },
                  { label: 'Reason', value: t.reason || '—' },
                  { label: 'Requested by', value: `${t.requestedBy.name} · ${dateTime(t.createdAt)}` },
                ]}
              />
              {t.notes && <p className="mt-3 rounded-md bg-muted/60 p-2.5 text-xs whitespace-pre-wrap text-muted-foreground">{t.notes}</p>}
            </div>
          </Section>
          {t.dispatch && (
            <Section title="Dispatch">
              <div className="p-4">
                <DefinitionList
                  className="sm:grid-cols-1"
                  items={[
                    { label: 'Dispatched', value: `${dateTime(t.dispatch.at)} by ${t.dispatch.by.name}` },
                    { label: 'Carrier', value: t.dispatch.carrier || '—' },
                    { label: 'Tracking / LR', value: t.dispatch.trackingReference ? <Code>{t.dispatch.trackingReference}</Code> : '—' },
                    { label: 'Vehicle', value: t.dispatch.vehicleNumber || '—' },
                  ]}
                />
              </div>
            </Section>
          )}
          {t.proposalId && (
            <Callout icon={ClipboardList} tone="primary" title="Created from an approved proposal">
              <Link href={`/intelligence/proposals/${t.proposalId}`} className="text-primary hover:underline">
                View the rebalancing proposal and its evidence
              </Link>
            </Callout>
          )}
          <Section title="Who can act next">
            <div className="space-y-1.5 p-4 text-sm">
              {t.allowedActions.length === 0 ? (
                <p className="text-muted-foreground">{['COMPLETED', 'REJECTED', 'CANCELLED'].includes(t.status) ? 'This transfer is closed.' : 'You have no actions on this transfer at its current stage.'}</p>
              ) : (
                t.allowedActions.map((a) => (
                  <p key={a.action}>
                    <span className="font-medium">{a.label}:</span> <span className="text-muted-foreground">{a.description}</span>
                  </p>
                ))
              )}
              <p className="pt-2 text-xs text-muted-foreground">Actions are computed by the server from the workflow definition and your warehouse access, and re-checked when submitted.</p>
            </div>
          </Section>
        </div>
      </div>
    </>
  );
}

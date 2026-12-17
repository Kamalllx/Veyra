'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, Bot, CheckCircle2, Clock, ShieldCheck, XCircle } from 'lucide-react';
import type { ProposalDto } from '@veyra/contracts';
import { api, ApiError, errorMessage, newIdempotencyKey } from '@/lib/api';
import { dateTime, hours, titleCase } from '@/lib/utils';
import { DefinitionList, Field, PageHeader, Section } from '@/components/app/page';
import { Callout, Code, ErrorState, LoadingRows, Money, Pill, Qty } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

function useCountdown(iso: string | undefined) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!iso) return null;
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return 'expired';
  const m = Math.floor(ms / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function ProposalPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { can, user } = useAuth();
  const [confirmKey] = React.useState(newIdempotencyKey);
  const [rejectOpen, setRejectOpen] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const p = useQuery({ queryKey: ['proposals', id], queryFn: () => api<ProposalDto>(`/proposals/${id}`), refetchInterval: 15_000 });
  const countdown = useCountdown(p.data?.state === 'PROPOSED' ? p.data.expiresAt : undefined);

  const confirm = useMutation({
    mutationFn: () => api<ProposalDto>(`/proposals/${id}/confirm`, { method: 'POST', body: { planHash: p.data!.planHash }, idempotencyKey: confirmKey }),
    onSuccess: (r) => {
      toast.success(`Created ${r.transferNumbers.join(', ')}`, { description: 'The source manager must approve before stock is reserved.' });
      qc.setQueryData(['proposals', id], r);
      void qc.invalidateQueries({ queryKey: ['transfers'] });
      void qc.invalidateQueries({ queryKey: ['proposals'] });
    },
    onError: (e) => {
      setError(errorMessage(e));
      if (e instanceof ApiError && (e.code === 'PROPOSAL_STALE' || e.code === 'PROPOSAL_EXPIRED')) void p.refetch();
    },
  });
  const reject = useMutation({
    mutationFn: () => api<ProposalDto>(`/proposals/${id}/reject`, { method: 'POST', body: { reason } }),
    onSuccess: (r) => {
      qc.setQueryData(['proposals', id], r);
      setRejectOpen(false);
      toast.success('Proposal rejected');
    },
    onError: (e) => setError(errorMessage(e)),
  });

  if (p.error) return <ErrorState error={p.error} onRetry={() => void p.refetch()} />;
  if (!p.data) return <LoadingRows rows={8} />;
  const d = p.data;
  const m = d.material;
  const involved = d.legs.every((l) => can.admin || user.warehouseIds.includes(l.source.id) || user.warehouseIds.includes(l.destination.id));
  const open = d.state === 'PROPOSED' && countdown !== 'expired';

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Proposals', href: '/intelligence/proposals' }, { label: `${m.sku} rebalancing` }]}
        title={`Rebalance ${m.sku}`}
        meta={
          <>
            <Pill tone={d.state === 'CONFIRMED' ? 'success' : d.state === 'PROPOSED' ? 'primary' : d.state === 'STALE' ? 'warning' : 'neutral'}>{titleCase(d.state)}</Pill>
            {d.agentRunId && (
              <Link href={`/copilot?run=${d.agentRunId}`} className="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                <Bot className="size-3.5" /> Prepared by Operations Copilot
              </Link>
            )}
            <span className="text-xs text-muted-foreground">Created by {d.createdBy.name} · {dateTime(d.createdAt)}</span>
          </>
        }
        actions={
          open &&
          can.write && (
            <>
              <Button variant="outline" onClick={() => setRejectOpen(true)}>
                <XCircle /> Reject
              </Button>
              <Button onClick={() => confirm.mutate()} loading={confirm.isPending} disabled={!involved}>
                <CheckCircle2 /> Confirm & create {d.legs.length === 1 ? 'transfer request' : `${d.legs.length} transfer requests`}
              </Button>
            </>
          )
        }
      />
      {error && <Callout tone="danger" className="mb-4" title="Not confirmed">{error}</Callout>}
      {open && !involved && <Callout tone="warning" className="mb-4" title="You can’t confirm this proposal">Only people assigned to the source or destination warehouses (or admins) can confirm it.</Callout>}
      {d.state === 'PROPOSED' && (
        <Callout tone={countdown === 'expired' ? 'warning' : 'info'} icon={Clock} className="mb-4" title={countdown === 'expired' ? 'This proposal has expired' : `Expires in ${countdown}`}>
          On confirmation the server re-checks your authority, the plan hash, the current policy and fresh source availability. If stock changed so the move would breach a donor floor, the proposal becomes stale and nothing is created.
        </Callout>
      )}
      {d.state === 'STALE' && <Callout tone="warning" className="mb-4" title="Stale — stock changed since the plan">{d.staleReason} <Link href={`/intelligence/rebalance?materialId=${m.id}&destinationWarehouseId=${d.legs[0]?.destination.id}`} className="text-primary hover:underline">Re-run the rebalancer</Link></Callout>}
      {d.state === 'CONFIRMED' && (
        <Callout tone="success" icon={ShieldCheck} className="mb-4" title={`Confirmed by ${d.decidedBy?.name} · ${dateTime(d.decidedAt)}`}>
          Created {d.transferIds.map((tid, i) => (
            <Link key={tid} href={`/transfers/${tid}`} className="mr-2 font-mono text-primary hover:underline">
              {d.transferNumbers[i]}
            </Link>
          ))}
          — each awaits approval by its source manager.
        </Callout>
      )}
      {d.state === 'REJECTED' && <Callout tone="neutral" className="mb-4" title={`Rejected by ${d.decidedBy?.name}`}>{d.rejectionReason}</Callout>}
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Section title="Proposed moves" description="Exact quantities from the stored deterministic plan. They cannot be edited — re-run the analysis for a different plan.">
            <DataTable
              rows={d.legs}
              rowKey={(l) => String(l.legIndex)}
              columns={[
                { key: 'l', header: 'Move', cell: (l) => <span className="text-[13px]"><Code>{l.source.code}</Code> <ArrowRight className="inline size-3" /> <Code>{l.destination.code}</Code></span> },
                { key: 'q', header: 'Quantity', align: 'right', cell: (l) => <Qty value={l.quantity} scale={m.scale} uom={m.uom} className="font-semibold" /> },
                { key: 'c', header: 'Est. cost', align: 'right', cell: (l) => <Money paise={l.costPaise} /> },
                { key: 't', header: 'Lead', align: 'right', cell: (l) => <span className="font-mono text-xs">{hours(l.leadTimeHours)}</span> },
                { key: 's', header: 'Source available', align: 'right', hideBelow: 'md', cell: (l) => <span className="text-xs"><Qty value={l.sourceAvailableBefore} scale={m.scale} /> → <Qty value={l.sourceAvailableAfter} scale={m.scale} /> (floor <Qty value={l.sourceFloor} scale={m.scale} />)</span> },
                { key: 'd', header: 'Destination projected', align: 'right', hideBelow: 'md', cell: (l) => <span className="text-xs"><Qty value={l.destinationProjectedBefore} scale={m.scale} /> → <Qty value={l.destinationProjectedAfter} scale={m.scale} className="text-success" /></span> },
              ]}
            />
          </Section>
          <Section title="Rationale">
            <ul className="space-y-2 p-4 text-sm">
              {d.rationale.map((r) => (
                <li key={r} className="flex gap-2">
                  <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                  {r}
                </li>
              ))}
            </ul>
          </Section>
        </div>
        <div className="space-y-4">
          <Section title="Summary">
            <div className="p-4">
              <DefinitionList
                className="sm:grid-cols-1"
                items={[
                  { label: 'Total quantity', value: <Qty value={d.totals.quantity} scale={m.scale} uom={m.uom} /> },
                  { label: 'Estimated transport', value: <Money paise={d.totals.costPaise} /> },
                  { label: 'Slowest leg', value: hours(d.totals.maxLeadTimeHours) },
                  { label: 'Policy version at plan time', value: `v${d.policyVersion}` },
                  { label: 'Plan hash', value: <span className="font-mono text-[11px] break-all">{d.planHash}</span> },
                ]}
              />
            </div>
          </Section>
          <Section title="Assumptions">
            <ul className="list-disc space-y-1 py-4 pr-4 pl-8 text-xs text-muted-foreground">
              {d.assumptions.map((a) => <li key={a}>{a}</li>)}
            </ul>
          </Section>
        </div>
      </div>
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>Reject proposal</DialogTitle>
            <DialogDescription>The reason is kept with the proposal and used in recommendation reporting.</DialogDescription>
          </DialogHeader>
          <Field label="Reason" htmlFor="rej">
            <Textarea id="rej" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => reject.mutate()} loading={reject.isPending} disabled={reason.trim().length < 3}>
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

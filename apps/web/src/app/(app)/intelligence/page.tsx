'use client';

import * as React from 'react';
import { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bot, Check, GitCompareArrows, Radar, RefreshCw } from 'lucide-react';
import { ALERT_SEVERITIES, ALERT_TYPES, UOM_LABELS, formatPaise, formatQuantity, type AlertDto, type Uom } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { cn, relativeTime, titleCase } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { EmptyState, ErrorState, LoadingRows, Pill, SeverityBadge } from '@/components/app/display';
import { NetworkMap } from '@/components/app/network-map';
import { WarehouseSelect } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

const TYPE_LABEL: Record<string, string> = {
  STOCK_OUT: 'Stock-out',
  BELOW_SAFETY_STOCK: 'Below safety',
  PROJECTED_SHORTAGE: 'Below target',
  EXCESS_STOCK: 'Excess',
  REBALANCE_OPPORTUNITY: 'Rebalance opportunity',
  OVERDUE_TRANSFER: 'Overdue transfer',
  DELAYED_INBOUND: 'Delayed inbound',
  PRIORITY_TRANSFER_AT_RISK: 'Priority at risk',
  STALE_DISCREPANCY: 'Stale discrepancy',
};

function Evidence({ a }: { a: AlertDto }) {
  const e = a.evidence;
  const scale = typeof e.scale === 'number' ? e.scale : 0;
  const uom = typeof e.uom === 'string' ? (UOM_LABELS[e.uom as Uom] ?? e.uom) : '';
  const q = (k: string) => (typeof e[k] === 'number' ? `${formatQuantity(e[k] as number, scale)} ${uom}` : null);
  const facts: [string, string | null][] = a.material
    ? [
        ['Available', q('available')],
        ['Reserved', q('reserved')],
        ['Inbound ≤ horizon', q('inboundWithinHorizon')],
        ['Safety / target', e.safetyStock !== undefined ? `${q('safetyStock')} / ${q('targetStock')}` : null],
        ['Donors', typeof e.donors === 'string' ? e.donors : null],
        ['Est. cost', typeof e.estimatedCostPaise === 'number' ? formatPaise(e.estimatedCostPaise) : null],
      ]
    : [
        ['Status', typeof e.status === 'string' ? titleCase(e.status) : null],
        ['Hours late', typeof e.hoursLate === 'number' ? String(e.hoursLate) : typeof e.hoursPastExpected === 'number' ? String(e.hoursPastExpected) : null],
        ['Carrier', typeof e.carrier === 'string' ? e.carrier : null],
        ['Priority', typeof e.priority === 'string' ? titleCase(e.priority) : null],
      ];
  return (
    <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
      {facts
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k} className="flex gap-1">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-mono tabular">{v}</dd>
          </div>
        ))}
    </dl>
  );
}

function RadarInner() {
  const params = useSearchParams();
  const qc = useQueryClient();
  const { can, user } = useAuth();
  const [severity, setSeverity] = React.useState<string | undefined>();
  const [type, setType] = React.useState<string | undefined>();
  const [warehouseId, setWarehouseId] = React.useState<string | undefined>();
  const [selected, setSelected] = React.useState<string | null>(params.get('alert'));
  const alerts = useQuery({
    queryKey: ['alerts', 'radar', severity, type, warehouseId],
    queryFn: () => api<{ items: AlertDto[]; counts: Record<string, number>; total: number }>('/alerts', { query: { state: 'ACTIVE', severity, type, warehouseId, limit: 200 } }),
    refetchInterval: 30_000,
  });
  const scan = useMutation({
    mutationFn: () => api<{ opened: number; updated: number; resolved: number; evaluatedMaterials: number }>('/intelligence/scan', { method: 'POST' }),
    onSuccess: (r) => {
      toast.success('Radar scan complete', { description: `${r.evaluatedMaterials} materials evaluated · ${r.opened} new · ${r.resolved} cleared` });
      void qc.invalidateQueries({ queryKey: ['alerts'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ack = useMutation({
    mutationFn: (id: string) => api(`/alerts/${id}/acknowledge`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['alerts'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const items = alerts.data?.items ?? [];
  const current = items.find((a) => a.id === selected) ?? items.find((a) => a.material) ?? null;
  React.useEffect(() => {
    if (!selected && current) setSelected(current.id);
  }, [current, selected]);

  return (
    <>
      <PageHeader
        title="Shortage radar"
        description="Deterministic detection of stock-outs, safety-stock breaches, excess, rebalance opportunities and transfer exceptions. Refreshed by the worker on every relevant event and on a schedule."
        actions={
          (can.admin || user.role === 'WAREHOUSE_MANAGER') && (
            <Button variant="outline" onClick={() => scan.mutate()} loading={scan.isPending}>
              <RefreshCw /> Run scan now
            </Button>
          )
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {ALERT_SEVERITIES.map((s) => (
          <button
            key={s}
            onClick={() => setSeverity(severity === s ? undefined : s)}
            aria-pressed={severity === s}
            className={cn('flex items-center justify-between rounded-xl border bg-card px-4 py-3 text-left transition-colors hover:border-primary/40', severity === s && 'border-primary ring-2 ring-primary/20')}
          >
            <SeverityBadge severity={s} />
            <span className="font-mono text-xl font-semibold tabular">{alerts.data?.counts?.[s] ?? '—'}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-5">
        <Section className="xl:col-span-3">
          <div className="flex flex-col gap-2 border-b p-3 sm:flex-row">
            <Select value={type ?? 'ALL'} onValueChange={(v) => setType(v === 'ALL' ? undefined : v)}>
              <SelectTrigger className="sm:w-56" aria-label="Alert type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All alert types</SelectItem>
                {ALERT_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <WarehouseSelect value={warehouseId} onChange={setWarehouseId} includeAll="All warehouses" className="sm:w-56" />
          </div>
          {alerts.error ? (
            <ErrorState error={alerts.error} onRetry={() => void alerts.refetch()} />
          ) : !alerts.data ? (
            <LoadingRows />
          ) : items.length === 0 ? (
            <EmptyState icon={Radar} title="No active alerts" description="Every monitored position is within policy and no transfers are at risk." />
          ) : (
            <ul className="max-h-[70vh] divide-y overflow-y-auto">
              {items.map((a) => (
                <li key={a.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelected(a.id)}
                    onKeyDown={(e) => e.key === 'Enter' && setSelected(a.id)}
                    className={cn('cursor-pointer px-4 py-3 outline-none hover:bg-muted/40 focus-visible:bg-muted/60', current?.id === a.id && 'bg-accent/40')}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <SeverityBadge severity={a.severity} />
                          <Pill>{TYPE_LABEL[a.type]}</Pill>
                          {a.state === 'ACKNOWLEDGED' && <Pill tone="neutral" icon={Check}>Acknowledged</Pill>}
                        </div>
                        <p className="mt-1.5 text-[13.5px] font-medium">{a.title}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">{a.message}</p>
                        <Evidence a={a} />
                      </div>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{relativeTime(a.firstDetectedAt)}</span>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {a.material && a.warehouse && (a.type === 'BELOW_SAFETY_STOCK' || a.type === 'STOCK_OUT' || a.type === 'REBALANCE_OPPORTUNITY' || a.type === 'PROJECTED_SHORTAGE') && (
                        <Button size="sm" asChild>
                          <Link href={`/intelligence/rebalance?materialId=${a.material.id}&destinationWarehouseId=${a.warehouse.id}`}>
                            <GitCompareArrows /> Find donors
                          </Link>
                        </Button>
                      )}
                      {a.transferId && (
                        <Button size="sm" variant="outline" asChild>
                          <Link href={`/transfers/${a.transferId}`}>Open {a.transferNumber}</Link>
                        </Button>
                      )}
                      {can.write && (
                        <Button size="sm" variant="outline" asChild>
                          <Link href={`/copilot?alertId=${a.id}&prompt=${encodeURIComponent(a.transferId ? `Investigate why ${a.transferNumber} is flagged and recommend next actions.` : `Investigate this alert and recommend how to resolve it: ${a.title}`)}`}>
                            <Bot /> Investigate
                          </Link>
                        </Button>
                      )}
                      {a.state === 'OPEN' && can.write && (can.admin || (a.warehouse && user.warehouseIds.includes(a.warehouse.id))) && (
                        <Button size="sm" variant="ghost" onClick={() => ack.mutate(a.id)}>
                          <Check /> Acknowledge
                        </Button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <div className="space-y-4 xl:col-span-2">
          <Section title={current?.material ? `${current.material.sku} across the network` : 'Network'} description="Select a stock alert to see the material's position at every site and the optimiser's recommended moves.">
            <NetworkMap materialId={current?.material?.id} height={340} />
          </Section>
          <Section title="How alerts work">
            <ul className="space-y-2 p-4 text-xs text-muted-foreground">
              <li><span className="font-medium text-foreground">Available</span> = on-hand − reserved. Inbound counts only approved, dispatched or received transfers within the projection horizon.</li>
              <li><span className="font-medium text-foreground">No demand forecast</span> is applied — projections are demand-free and labelled as such.</li>
              <li>Alerts are de-duplicated by fingerprint and <span className="font-medium text-foreground">auto-resolve</span> when the condition clears; acknowledging keeps them visible until then.</li>
            </ul>
          </Section>
        </div>
      </div>
    </>
  );
}

export default function RadarPage() {
  return (
    <Suspense>
      <RadarInner />
    </Suspense>
  );
}


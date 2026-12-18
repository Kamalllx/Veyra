'use client';

import * as React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import { AlertOctagon, ArrowLeftRight, ClipboardCheck, ClipboardList, Hourglass, Plus, Radar, TriangleAlert, Truck } from 'lucide-react';
import type { AnalyticsDto, DashboardDto, TransferSummaryDto } from '@veyra/contracts';
import { api } from '@/lib/api';
import { useActiveAlerts, useMaterials } from '@/lib/queries';
import { hours, relativeTime } from '@/lib/utils';
import { PageHeader, Section } from '@/components/app/page';
import { Code, EmptyState, ErrorState, LoadingRows, PriorityBadge, Qty, SeverityBadge, Stat, StatusBadge } from '@/components/app/display';
import { NetworkMap } from '@/components/app/network-map';
import { DataTable } from '@/components/app/data-table';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

export default function DashboardPage() {
  const { can, user } = useAuth();
  const [days, setDays] = React.useState('30');
  const dashboard = useQuery({ queryKey: ['dashboard', days], queryFn: () => api<DashboardDto>('/dashboard', { query: { days } }), refetchInterval: 30_000 });
  const analytics = useQuery({ queryKey: ['analytics', days], queryFn: () => api<AnalyticsDto>('/analytics', { query: { days } }), refetchInterval: 60_000 });
  const alerts = useActiveAlerts();
  const active = useQuery({
    queryKey: ['transfers', 'dashboard-active'],
    queryFn: () => api<{ items: TransferSummaryDto[]; total: number }>('/transfers', { query: { status: 'ACTIVE', limit: 8, sort: 'updatedAt', order: 'desc' } }),
    refetchInterval: 30_000,
  });
  const materials = useMaterials(undefined, { limit: 100 });
  const [pickedMaterial, setMaterialId] = React.useState<string | undefined>();
  const materialId = pickedMaterial ?? materials.data?.items.find((m) => m.sku === 'BRG-6205')?.id ?? materials.data?.items[0]?.id;

  const k = dashboard.data?.kpis;
  const w = dashboard.data?.window;
  const attention = (alerts.data?.items ?? []).filter((a) => a.severity === 'CRITICAL' || a.severity === 'HIGH').slice(0, 7);

  return (
    <>
      <PageHeader
        title="Control tower"
        description={`Network health and work in flight${user.warehouseIds.length && user.role !== 'ADMIN' ? ' for your sites' : ''}. Figures update live as operations commit.`}
        actions={
          <>
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger className="w-36" aria-label="Reporting window">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="7">Last 7 days</SelectItem>
                <SelectItem value="30">Last 30 days</SelectItem>
                <SelectItem value="90">Last 90 days</SelectItem>
              </SelectContent>
            </Select>
            {can.write && (
              <Button asChild>
                <Link href="/transfers/new">
                  <Plus /> New transfer
                </Link>
              </Button>
            )}
          </>
        }
      />

      {dashboard.error ? (
        <ErrorState error={dashboard.error} onRetry={() => void dashboard.refetch()} />
      ) : (
        <div className="stagger grid grid-cols-2 gap-3 md:grid-cols-4 2xl:grid-cols-8">
          <Stat label="Pending approvals" value={k?.pendingApprovals ?? '—'} icon={ClipboardCheck} href="/transfers?status=REQUESTED" hint="Awaiting source" />
          <Stat label="Active transfers" value={k?.activeTransfers ?? '—'} icon={ArrowLeftRight} href="/transfers?status=ACTIVE" />
          <Stat label="In transit" value={k?.inTransit ?? '—'} icon={Truck} href="/transfers?status=DISPATCHED" />
          <Stat label="Overdue" value={k?.overdueTransfers ?? '—'} icon={Hourglass} tone={k?.overdueTransfers ? 'danger' : undefined} href="/transfers?overdue=true" />
          <Stat label="Discrepancies" value={k?.openDiscrepancies ?? '—'} icon={TriangleAlert} tone={k?.openDiscrepancies ? 'warning' : undefined} href="/discrepancies" />
          <Stat label="Below safety" value={k?.atRiskPositions ?? '—'} icon={AlertOctagon} tone={k?.atRiskPositions ? 'warning' : undefined} href="/inventory?health=LOW" hint={k ? `${k.stockPositions} positions` : undefined} />
          <Stat label="Critical alerts" value={k?.criticalAlerts ?? '—'} icon={Radar} tone={k?.criticalAlerts ? 'danger' : undefined} href="/intelligence" hint={k ? `${k.openAlerts} open` : undefined} />
          <Stat label="Open proposals" value={k?.pendingProposals ?? '—'} icon={ClipboardList} href="/intelligence/proposals" />
        </div>
      )}

      <div className="stagger mt-4 grid gap-4 xl:grid-cols-3">
        <Section
          className="xl:col-span-2"
          title="Warehouse network"
          description="Available vs target for the selected material; animated edges are transfers in flight, dashed edges are the optimiser’s recommended moves."
          actions={
            <Select value={materialId} onValueChange={setMaterialId}>
              <SelectTrigger className="h-8 w-56 text-xs" aria-label="Material shown on the map">
                <SelectValue placeholder="Material" />
              </SelectTrigger>
              <SelectContent>
                {(materials.data?.items ?? []).map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    <span className="font-mono text-xs">{m.sku}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        >
          <NetworkMap materialId={materialId} />
        </Section>
        <Section title="Needs attention" description="Critical and high-severity radar alerts" actions={<Link href="/intelligence" className="text-xs text-primary hover:underline">All alerts</Link>}>
          {alerts.isLoading ? (
            <LoadingRows rows={5} />
          ) : attention.length === 0 ? (
            <EmptyState icon={Radar} title="All clear" description="No critical or high alerts right now." />
          ) : (
            <ul className="divide-y">
              {attention.map((a) => (
                <li key={a.id}>
                  <Link href={a.transferId ? `/transfers/${a.transferId}` : `/intelligence?alert=${a.id}`} className="block px-4 py-3 hover:bg-muted/50">
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-[13px] leading-snug font-medium">{a.title}</p>
                      <SeverityBadge severity={a.severity} />
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{a.message}</p>
                    <p className="mt-1 text-[11px] text-muted-foreground">Detected {relativeTime(a.firstDetectedAt)}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Section className="xl:col-span-2" title="Movement trend" description={analytics.data ? `Event-driven read model · last event ${relativeTime(analytics.data.projection.lastEventAt)}` : 'Event-driven read model'}>
          <div className="h-64 px-2 pt-3 pb-2">
            {analytics.data ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={analytics.data.trend} margin={{ left: -18, right: 8, top: 4 }}>
                  <defs>
                    <linearGradient id="g1" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--chart-1)" stopOpacity={0.3} />
                      <stop offset="100%" stopColor="var(--chart-1)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="var(--border)" />
                  <XAxis dataKey="day" tickFormatter={(d: string) => d.slice(5)} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickLine={false} axisLine={false} minTickGap={24} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickLine={false} axisLine={false} />
                  <ChartTooltip contentStyle={{ background: 'var(--material-thick)', backdropFilter: 'blur(30px) saturate(180%)', border: 'none', borderRadius: 10, boxShadow: '0 0 0 0.5px var(--material-border), 0 8px 24px -6px rgb(0 0 0 / 0.25)', fontSize: 12 }} />
                  <Area type="monotone" dataKey="transfersCompleted" name="Completed" stroke="var(--chart-1)" fill="url(#g1)" strokeWidth={2} />
                  <Area type="monotone" dataKey="transfersCreated" name="Requested" stroke="var(--chart-2)" fill="transparent" strokeWidth={1.5} />
                  <Area type="monotone" dataKey="adjustments" name="Adjustments" stroke="var(--chart-3)" fill="transparent" strokeWidth={1.5} strokeDasharray="4 3" />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <LoadingRows rows={4} />
            )}
          </div>
        </Section>
        <Section title="Transfer performance" description={`Completed in the last ${days} days`}>
          <dl className="grid grid-cols-2 gap-px bg-border">
            {[
              { label: 'Completed', value: w?.completed ?? '—' },
              { label: 'Completion rate', value: w?.completionRate !== null && w?.completionRate !== undefined ? `${w.completionRate}%` : '—' },
              { label: 'Median lead time', value: hours(w?.medianLeadTimeHours) },
              { label: 'P90 lead time', value: hours(w?.p90LeadTimeHours) },
              { label: 'Discrepancy rate', value: w?.discrepancyRate !== null && w?.discrepancyRate !== undefined ? `${w.discrepancyRate}%` : '—' },
              { label: 'Rejected / cancelled', value: w ? `${w.rejected} / ${w.cancelled}` : '—' },
            ].map((s) => (
              <div key={s.label} className="bg-card px-4 py-3">
                <dt className="text-xs text-muted-foreground">{s.label}</dt>
                <dd className="mt-1 font-mono text-lg font-semibold tabular">{s.value}</dd>
              </div>
            ))}
          </dl>
          <p className="px-4 py-2.5 text-[11px] text-muted-foreground">Lead time = approval → completion. Completion rate = completed ÷ (completed + rejected + cancelled).</p>
        </Section>
      </div>

      <Section className="mt-4" title="Work in flight" description="Most recently updated active transfers" actions={<Link href="/transfers?status=ACTIVE" className="text-xs text-primary hover:underline">View all {active.data ? `(${active.data.total})` : ''}</Link>}>
        <DataTable
          rows={active.data?.items}
          loading={active.isLoading}
          error={active.error}
          onRetry={() => void active.refetch()}
          rowKey={(t) => t.id}
          rowHref={(t) => `/transfers/${t.id}`}
          empty={<EmptyState icon={ArrowLeftRight} title="No active transfers" />}
          columns={[
            { key: 'number', header: 'Transfer', cell: (t) => <Code>{t.number}</Code> },
            { key: 'status', header: 'Status', cell: (t) => <StatusBadge status={t.status} /> },
            { key: 'lane', header: 'Lane', cell: (t) => <span className="font-mono text-xs">{t.source.code} → {t.destination.code}</span> },
            {
              key: 'lines',
              header: 'Lines',
              hideBelow: 'md',
              cell: (t) => (
                <span className="text-xs">
                  {t.lines[0] && (
                    <>
                      <Code>{t.lines[0].material.sku}</Code> <Qty value={t.lines[0].quantity} scale={t.lines[0].material.scale} uom={t.lines[0].material.uom} />
                    </>
                  )}
                  {t.lineCount > 1 && <span className="text-muted-foreground"> +{t.lineCount - 1}</span>}
                </span>
              ),
            },
            { key: 'priority', header: 'Priority', hideBelow: 'lg', cell: (t) => <PriorityBadge priority={t.priority} /> },
            { key: 'updated', header: 'Updated', align: 'right', cell: (t) => <span className="text-xs text-muted-foreground">{t.overdue ? <span className="font-medium text-destructive">Overdue · </span> : null}{relativeTime(t.updatedAt)}</span> },
          ]}
        />
      </Section>
    </>
  );
}

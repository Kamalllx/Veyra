'use client';

import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from 'recharts';
import type { AnalyticsDto, InventoryRowDto, MaterialDto } from '@veyra/contracts';
import { formatQuantity } from '@veyra/contracts';
import { api } from '@/lib/api';
import { hours, relativeTime, titleCase } from '@/lib/utils';
import { useMaterials } from '@/lib/queries';
import { PageHeader, Section } from '@/components/app/page';
import { Callout, Code, ErrorState, LoadingRows } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { MaterialCombobox } from '@/components/app/pickers';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';

const tooltipStyle = { background: 'var(--material-thick)', backdropFilter: 'blur(30px) saturate(180%)', border: 'none', borderRadius: 10, boxShadow: '0 0 0 0.5px var(--material-border), 0 8px 24px -6px rgb(0 0 0 / 0.25)', fontSize: 12 };
const axis = { fontSize: 11, fill: 'var(--muted-foreground)' };
const STATUS_COLOR: Record<string, string> = {
  COMPLETED: 'var(--success)',
  REQUESTED: 'var(--info)',
  APPROVED: 'var(--primary)',
  DISPATCHED: 'var(--transit)',
  RECEIVED: 'var(--warning)',
  DISCREPANCY: 'var(--destructive)',
  REJECTED: 'var(--muted-foreground)',
  CANCELLED: 'var(--muted-foreground)',
};

export default function AnalyticsPage() {
  const [days, setDays] = React.useState('30');
  const data = useQuery({ queryKey: ['analytics', days], queryFn: () => api<AnalyticsDto>('/analytics', { query: { days } }) });
  const materials = useMaterials(undefined, { limit: 100 });
  const [picked, setMaterial] = React.useState<MaterialDto | null>(null);
  const material = picked ?? materials.data?.items.find((m) => m.sku === 'BRG-6205') ?? materials.data?.items[0] ?? null;
  const distribution = useQuery({
    queryKey: ['inventory', 'distribution', material?.id],
    queryFn: () => api<{ items: InventoryRowDto[] }>('/inventory', { query: { materialId: material!.id, limit: 200 } }).then((r) => r.items),
    enabled: !!material,
  });
  const dist = React.useMemo(() => {
    const byWh = new Map<string, { code: string; available: number; reserved: number; safety: number; target: number }>();
    for (const r of distribution.data ?? []) {
      const e = byWh.get(r.warehouse.code) ?? { code: r.warehouse.code, available: 0, reserved: 0, safety: 0, target: 0 };
      e.available += r.available;
      e.reserved += r.reserved;
      e.safety = Math.max(e.safety, r.safetyStock);
      e.target = Math.max(e.target, r.targetStock);
      byWh.set(r.warehouse.code, e);
    }
    const scale = material?.scale ?? 0;
    const f = (n: number) => Number(formatQuantity(n, scale, { grouping: false }));
    return [...byWh.values()].map((e) => ({ code: e.code, Available: f(e.available), Reserved: f(e.reserved), Safety: f(e.safety), Target: f(e.target) }));
  }, [distribution.data, material]);

  const a = data.data;
  return (
    <>
      <PageHeader
        title="Analytics"
        description="Operational reports from transactional data and the event-driven read model. Quantities are only compared within one material and unit."
        actions={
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
        }
      />
      {data.error ? (
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      ) : !a ? (
        <LoadingRows rows={8} />
      ) : (
        <div className="space-y-4">
          <Callout title="Read model freshness">
            {a.projection.source}. Last event applied {relativeTime(a.projection.lastEventAt)}; processed {relativeTime(a.projection.lastProcessedAt)}. If the worker is paused, trends lag while transactional screens stay exact.
          </Callout>
          <div className="stagger grid gap-4 xl:grid-cols-2">
            <Section title="Daily movement activity">
              <div className="h-72 p-3">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={a.trend} margin={{ left: -16, right: 8, top: 8 }}>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis dataKey="day" tickFormatter={(d: string) => d.slice(5)} tick={axis} tickLine={false} axisLine={false} minTickGap={20} />
                    <YAxis allowDecimals={false} tick={axis} tickLine={false} axisLine={false} />
                    <ChartTooltip contentStyle={tooltipStyle} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line type="monotone" dataKey="transfersCreated" name="Requested" stroke="var(--chart-2)" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="transfersCompleted" name="Completed" stroke="var(--chart-1)" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="adjustments" name="Adjustments" stroke="var(--chart-3)" strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </Section>
            <Section title="Transfers by status" description="All time, within your warehouse access">
              <div className="h-72 p-3">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={a.statusBreakdown.map((s) => ({ ...s, label: titleCase(s.status) }))} layout="vertical" margin={{ left: 24, right: 16 }}>
                    <CartesianGrid horizontal={false} stroke="var(--border)" />
                    <XAxis type="number" allowDecimals={false} tick={axis} tickLine={false} axisLine={false} />
                    <YAxis type="category" dataKey="label" tick={axis} tickLine={false} axisLine={false} width={86} />
                    <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--muted)' }} />
                    <Bar dataKey="count" name="Transfers" radius={[0, 6, 6, 0]} barSize={16}>
                      {a.statusBreakdown.map((s) => (
                        <Cell key={s.status} fill={STATUS_COLOR[s.status] ?? 'var(--chart-2)'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Section>
          </div>
          <Section
            title="Inventory distribution"
            description={material ? `${material.sku} available and reserved by site (${material.uom}), against safety and target levels.` : 'Choose a material'}
            actions={<div className="w-64"><MaterialCombobox value={material} onChange={setMaterial} /></div>}
          >
            <div className="h-72 p-3">
              {distribution.isLoading ? (
                <LoadingRows rows={4} />
              ) : (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={dist} margin={{ left: -8, right: 8, top: 8 }}>
                    <CartesianGrid vertical={false} stroke="var(--border)" />
                    <XAxis dataKey="code" tick={axis} tickLine={false} axisLine={false} />
                    <YAxis tick={axis} tickLine={false} axisLine={false} />
                    <ChartTooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--muted)' }} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar dataKey="Available" stackId="s" fill="var(--chart-1)" />
                    <Bar dataKey="Reserved" stackId="s" fill="var(--chart-5)" radius={[6, 6, 0, 0]} />
                    <Bar dataKey="Safety" fill="var(--chart-3)" opacity={0.55} radius={[6, 6, 0, 0]} />
                    <Bar dataKey="Target" fill="var(--muted-foreground)" opacity={0.35} radius={[6, 6, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              )}
            </div>
          </Section>
          <div className="stagger grid gap-4 xl:grid-cols-2">
            <Section title="Busiest lanes" description={`Completed transfers created in the last ${days} days`}>
              <DataTable
                rows={a.laneVolumes}
                rowKey={(l) => `${l.source}-${l.destination}`}
                dense
                empty={<p className="py-6 text-center text-sm text-muted-foreground">No completed transfers in this window</p>}
                columns={[
                  { key: 'l', header: 'Lane', cell: (l) => <span><Code>{l.source}</Code> → <Code>{l.destination}</Code></span> },
                  { key: 't', header: 'Transfers', align: 'right', sortValue: (l) => l.transfers, cell: (l) => <span className="font-mono">{l.transfers}</span> },
                  { key: 'm', header: 'Median lead time', align: 'right', sortValue: (l) => l.medianLeadTimeHours ?? 0, cell: (l) => <span className="font-mono">{hours(l.medianLeadTimeHours)}</span> },
                ]}
              />
            </Section>
            <Section title="Warehouse activity" description={`Transfers created in the last ${days} days`}>
              <DataTable
                rows={a.warehouseActivity}
                rowKey={(w) => w.warehouse.id}
                dense
                columns={[
                  { key: 'w', header: 'Warehouse', cell: (w) => <Code>{w.warehouse.code}</Code> },
                  { key: 'o', header: 'Outbound', align: 'right', sortValue: (w) => w.outbound, cell: (w) => <span className="font-mono">{w.outbound}</span> },
                  { key: 'i', header: 'Inbound', align: 'right', sortValue: (w) => w.inbound, cell: (w) => <span className="font-mono">{w.inbound}</span> },
                  { key: 'd', header: 'Discrepancies', align: 'right', sortValue: (w) => w.discrepancies, cell: (w) => <span className={w.discrepancies ? 'font-mono text-destructive' : 'font-mono'}>{w.discrepancies}</span> },
                ]}
              />
            </Section>
          </div>
          <div className="stagger grid gap-4 xl:grid-cols-2">
            <Section title="Recommendation performance" description="Measured outcomes of rebalancing proposals in this window">
              <dl className="grid grid-cols-3 gap-px bg-border">
                {[
                  ['Created', a.recommendations.created],
                  ['Confirmed', a.recommendations.confirmed],
                  ['Rejected', a.recommendations.rejected],
                  ['Expired', a.recommendations.expired],
                  ['Stale', a.recommendations.stale],
                  ['Resulting transfers completed', a.recommendations.resultingTransfersCompleted],
                ].map(([k, v]) => (
                  <div key={String(k)} className="bg-card px-4 py-3">
                    <dt className="text-xs text-muted-foreground">{k}</dt>
                    <dd className="mt-1 font-mono text-lg font-semibold">{v}</dd>
                  </div>
                ))}
              </dl>
              <p className="px-4 py-2.5 text-xs text-muted-foreground">Acceptance rate (confirmed ÷ decided): {a.recommendations.acceptanceRate !== null ? `${a.recommendations.acceptanceRate}%` : 'no decisions yet'}. Veyra does not claim savings against an unspecified baseline.</p>
            </Section>
            <Section title="Copilot usage" description="Runs started in this window">
              <dl className="grid grid-cols-3 gap-px bg-border">
                {[
                  ['Runs', a.ai.runs],
                  ['Succeeded', a.ai.succeeded],
                  ['Failed / timed out', a.ai.failed],
                  ['Tokens', a.ai.tokens.toLocaleString('en-IN')],
                  ['Median duration', a.ai.medianDurationMs !== null ? `${(a.ai.medianDurationMs / 1000).toFixed(1)}s` : '—'],
                ].map(([k, v]) => (
                  <div key={String(k)} className="bg-card px-4 py-3">
                    <dt className="text-xs text-muted-foreground">{k}</dt>
                    <dd className="mt-1 font-mono text-lg font-semibold">{v}</dd>
                  </div>
                ))}
              </dl>
            </Section>
          </div>
        </div>
      )}
    </>
  );
}

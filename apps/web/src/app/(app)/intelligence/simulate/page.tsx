'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertOctagon, ArrowRight, ClipboardList, FlaskConical, Info, Play, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { parseQuantity, type MaterialDto, type ProposalDto, type SimulationResultDto, type TransferSummaryDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useMaterial } from '@/lib/queries';
import { Field, PageHeader, Section } from '@/components/app/page';
import { Callout, Code, EmptyState, HealthBadge, Money, Qty } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { MaterialCombobox, QuantityInput, WarehouseSelect } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { useAuth } from '@/components/app/auth';

interface MoveDraft {
  source?: string;
  destination?: string;
  quantity: string;
}

function SimulateInner() {
  const router = useRouter();
  const params = useSearchParams();
  const { can } = useAuth();
  const prefill = useMaterial(params.get('materialId') ?? undefined);
  const [material, setMaterial] = React.useState<MaterialDto | null>(null);
  const [moves, setMoves] = React.useState<MoveDraft[]>([{ source: params.get('source') ?? undefined, destination: params.get('destination') ?? undefined, quantity: params.get('quantity') ?? '' }]);
  const [multiplier, setMultiplier] = React.useState(100);
  const [horizon, setHorizon] = React.useState('72');
  const [delays, setDelays] = React.useState<Record<string, string>>({});
  const [result, setResult] = React.useState<SimulationResultDto | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (prefill.data && !material) setMaterial(prefill.data);
  }, [prefill.data, material]);

  const inbound = useQuery({
    queryKey: ['transfers', 'sim-inbound', material?.id],
    queryFn: () => api<{ items: TransferSummaryDto[] }>('/transfers', { query: { materialId: material!.id, status: 'ACTIVE', limit: 50 } }).then((r) => r.items.filter((t) => ['APPROVED', 'DISPATCHED', 'RECEIVED', 'DISCREPANCY'].includes(t.status))),
    enabled: !!material,
  });

  const build = (save: boolean) => {
    if (!material) throw new Error('Choose a material');
    const out = moves
      .filter((m) => m.source || m.destination || m.quantity)
      .map((m, i) => {
        if (!m.source || !m.destination) throw new Error(`Move ${i + 1}: choose source and destination`);
        const q = parseQuantity(m.quantity, material.scale);
        if (!q.ok || q.value <= 0) throw new Error(`Move ${i + 1}: ${q.ok ? 'quantity must be positive' : q.error}`);
        return { sourceWarehouseId: m.source, destinationWarehouseId: m.destination, quantity: q.value };
      });
    const h = Number(horizon);
    if (!Number.isInteger(h) || h < 1 || h > 720) throw new Error('Horizon must be 1–720 hours');
    return {
      materialId: material.id,
      moves: out,
      safetyStockMultiplierBp: multiplier * 100,
      horizonHours: h,
      delayedTransfers: Object.entries(delays)
        .filter(([, v]) => Number(v) > 0)
        .map(([transferId, v]) => ({ transferId, delayHours: Number(v) })),
      saveAsPlan: save,
    };
  };
  const sim = useMutation({
    mutationFn: (body: ReturnType<typeof build>) => api<SimulationResultDto>('/intelligence/simulate', { method: 'POST', body }),
    onSuccess: setResult,
    onError: (e) => setError(errorMessage(e)),
  });
  const propose = useMutation({
    mutationFn: async () => {
      const saved = await api<SimulationResultDto>('/intelligence/simulate', { method: 'POST', body: build(true) });
      if (!saved.planId) throw new Error('Scenario is not feasible');
      return api<ProposalDto>('/proposals', { method: 'POST', body: { planId: saved.planId, legIndexes: saved.moves.map((m) => m.index) } });
    },
    onSuccess: (p) => {
      toast.success('Proposal created from scenario');
      router.push(`/intelligence/proposals/${p.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const run = () => {
    setError(null);
    try {
      sim.mutate(build(false));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const scale = result?.material.scale ?? material?.scale ?? 0;
  const uom = result?.material.uom ?? material?.uom;
  const errors = result?.violations.filter((v) => v.severity === 'ERROR') ?? [];
  const warnings = result?.violations.filter((v) => v.severity !== 'ERROR') ?? [];

  return (
    <>
      <PageHeader title="What-if simulation" description="Test moves, delays and policy changes against current stock without changing anything. Uses the same reservation, floor and health rules as live operations." />
      <div className="grid gap-4 xl:grid-cols-[420px_1fr]">
        <div className="space-y-4">
          <Section title="Scenario">
            <div className="space-y-4 p-4">
              <Field label="Material" htmlFor="s-m">
                <MaterialCombobox id="s-m" value={material} onChange={(m) => { setMaterial(m); setResult(null); setDelays({}); }} />
              </Field>
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[13px] font-medium">Hypothetical transfers</span>
                  <Button variant="ghost" size="sm" onClick={() => setMoves((m) => [...m, { quantity: '' }])} disabled={moves.length >= 10}>
                    <Plus /> Add
                  </Button>
                </div>
                <div className="space-y-3">
                  {moves.map((m, i) => (
                    <div key={i} className="grid gap-2 rounded-lg border p-2.5">
                      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
                        <WarehouseSelect value={m.source} onChange={(v) => setMoves((s) => s.map((x, j) => (j === i ? { ...x, source: v } : x)))} placeholder="From" />
                        <ArrowRight className="size-4 text-muted-foreground" aria-hidden />
                        <WarehouseSelect value={m.destination} onChange={(v) => setMoves((s) => s.map((x, j) => (j === i ? { ...x, destination: v } : x)))} placeholder="To" filter={(w) => w.id !== m.source} />
                      </div>
                      <div className="flex gap-2">
                        <QuantityInput value={m.quantity} onChange={(v) => setMoves((s) => s.map((x, j) => (j === i ? { ...x, quantity: v } : x)))} scale={material?.scale ?? 0} uom={material?.uom} className="flex-1" />
                        <Button variant="ghost" size="icon" onClick={() => setMoves((s) => (s.length === 1 ? [{ quantity: '' }] : s.filter((_, j) => j !== i)))} aria-label={`Remove move ${i + 1}`}>
                          <Trash2 />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <Field label={`Safety stock policy: ${multiplier}%`} htmlFor="s-mult" hint="Scale every safety stock to test a stricter or looser policy">
                <input id="s-mult" type="range" min={50} max={250} step={10} value={multiplier} onChange={(e) => setMultiplier(Number(e.target.value))} className="w-full accent-[var(--primary)]" />
              </Field>
              <Field label="Projection horizon (hours)" htmlFor="s-h">
                <Input id="s-h" inputMode="numeric" value={horizon} onChange={(e) => setHorizon(e.target.value.replace(/\D/g, ''))} className="font-mono" />
              </Field>
              {material && (inbound.data?.length ?? 0) > 0 && (
                <div>
                  <span className="text-[13px] font-medium">Delay inbound transfers</span>
                  <div className="mt-2 space-y-1.5">
                    {inbound.data!.map((t) => (
                      <label key={t.id} className="flex items-center justify-between gap-2 text-xs">
                        <span>
                          <Code>{t.number}</Code> {t.source.code} → {t.destination.code}
                        </span>
                        <Input aria-label={`Delay ${t.number} by hours`} inputMode="numeric" value={delays[t.id] ?? ''} onChange={(e) => setDelays((d) => ({ ...d, [t.id]: e.target.value.replace(/\D/g, '') }))} placeholder="+h" className="h-7 w-16 font-mono text-xs" />
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {error && <Callout tone="danger">{error}</Callout>}
              <Button className="w-full" onClick={run} loading={sim.isPending}>
                <Play /> Run simulation
              </Button>
            </div>
          </Section>
        </div>
        <div className="space-y-4">
          {!result ? (
            <Section>
              <EmptyState icon={FlaskConical} title="No scenario yet" description="Try: move 200 BRG-6205 from BLR-01 to PNQ-01, then raise the safety policy to 150% to see who falls short." />
            </Section>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                {[
                  { label: 'Feasible', value: result.feasible ? 'Yes' : 'No', tone: result.feasible ? 'text-success' : 'text-destructive' },
                  { label: 'Sites below safety', value: `${result.shortagesBefore} → ${result.shortagesAfter}`, tone: result.shortagesAfter > result.shortagesBefore ? 'text-destructive' : result.shortagesAfter < result.shortagesBefore ? 'text-success' : '' },
                  { label: 'Est. transport', value: <Money paise={result.totalCostPaise} /> },
                  { label: 'Network on-hand', value: <span><Qty value={result.networkOnHandBefore} scale={scale} /> → <Qty value={result.networkOnHandAfter} scale={scale} uom={uom} /></span> },
                ].map((s) => (
                  <div key={s.label} className="rounded-lg border bg-card px-3 py-2.5">
                    <div className="text-xs text-muted-foreground">{s.label}</div>
                    <div className={cn('mt-1 text-base font-semibold', s.tone)}>{s.value}</div>
                  </div>
                ))}
              </div>
              {errors.length > 0 && (
                <Callout tone="danger" icon={AlertOctagon} title="Blocking problems">
                  <ul className="list-disc pl-4">{errors.map((v, i) => <li key={i}>{v.message}</li>)}</ul>
                </Callout>
              )}
              {warnings.length > 0 && (
                <Callout tone="warning" icon={TriangleAlert} title="Warnings and notes">
                  <ul className="list-disc pl-4">{warnings.map((v, i) => <li key={i}>{v.message}</li>)}</ul>
                </Callout>
              )}
              <Section title="Before and after" description={`Projected = available + confirmed inbound within ${result.horizonHours}h (no demand forecast). Safety stock shown at ${result.safetyStockMultiplierBp / 100}% of policy.`}>
                <DataTable
                  rows={result.rows.filter((r) => r.before.onHand > 0 || r.after.onHand > 0 || r.safetyStock > 0 || r.before.inboundWithinHorizon > 0)}
                  rowKey={(r) => r.warehouse.id}
                  columns={[
                    { key: 'w', header: 'Warehouse', cell: (r) => <Code>{r.warehouse.code}</Code> },
                    { key: 'a', header: 'Available', align: 'right', cell: (r) => <span><Qty value={r.before.available} scale={scale} />{r.before.available !== r.after.available && <> → <Qty value={r.after.available} scale={scale} className={r.after.available < r.before.available ? 'text-destructive' : 'text-success'} /></>}</span> },
                    { key: 'p', header: 'Projected', align: 'right', cell: (r) => <span><Qty value={r.before.projected} scale={scale} />{r.before.projected !== r.after.projected && <> → <Qty value={r.after.projected} scale={scale} className={r.after.projected < r.before.projected ? 'text-destructive' : 'text-success'} /></>}</span> },
                    { key: 's', header: 'Safety / target', align: 'right', hideBelow: 'md', cell: (r) => <span className="text-xs"><Qty value={r.safetyStock} scale={scale} /> / <Qty value={r.targetStock} scale={scale} /></span> },
                    { key: 'h', header: 'Health', cell: (r) => <span className="flex items-center gap-1"><HealthBadge health={r.before.health} />{r.before.health !== r.after.health && <><ArrowRight className="size-3 text-muted-foreground" /><HealthBadge health={r.after.health} /></>}</span> },
                  ]}
                />
              </Section>
              {result.moves.length > 0 && (
                <Section title="Moves">
                  <DataTable
                    rows={result.moves}
                    rowKey={(m) => String(m.index)}
                    dense
                    columns={[
                      { key: 'l', header: 'Move', cell: (m) => <span><Code>{m.source.code}</Code> → <Code>{m.destination.code}</Code></span> },
                      { key: 'q', header: 'Quantity', align: 'right', cell: (m) => <Qty value={m.quantity} scale={scale} uom={uom} /> },
                      { key: 'c', header: 'Est. cost', align: 'right', cell: (m) => <Money paise={m.costPaise} /> },
                      { key: 't', header: 'Lead time', align: 'right', cell: (m) => <span className="font-mono text-xs">{m.leadTimeHours !== null ? `${m.leadTimeHours}h` : 'unknown'}</span> },
                      { key: 'f', header: 'Feasible', cell: (m) => (m.feasible ? <span className="text-xs text-success">Yes</span> : <span className="text-xs text-destructive">No</span>) },
                    ]}
                  />
                  {result.feasible && can.write && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-4 py-3">
                      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        <Info className="size-3.5" /> Saving creates a reviewable proposal — nothing is reserved until a source manager approves.
                      </p>
                      <Button onClick={() => propose.mutate()} loading={propose.isPending}>
                        <ClipboardList /> Turn into proposal
                      </Button>
                    </div>
                  )}
                </Section>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

export default function SimulatePage() {
  return (
    <Suspense>
      <SimulateInner />
    </Suspense>
  );
}

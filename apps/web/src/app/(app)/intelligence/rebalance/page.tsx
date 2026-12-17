'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { GitCompareArrows, Play } from 'lucide-react';
import { OBJECTIVES, parseQuantity, type MaterialDto, type Objective, type PlanComparisonDto, type PlanDto, type ProposalDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { cn, hours, titleCase } from '@/lib/utils';
import { useMaterial } from '@/lib/queries';
import { Field, PageHeader, Section } from '@/components/app/page';
import { Callout, EmptyState, Money, Pill, Qty } from '@/components/app/display';
import { PlanView } from '@/components/app/plan-view';
import { MaterialCombobox, QuantityInput, WarehouseSelect } from '@/components/app/pickers';
import { NetworkMap } from '@/components/app/network-map';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/primitives';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

const OBJECTIVE_HINT: Record<Objective, string> = {
  COST: 'Cheapest feasible plan (optimal for the configured linear cost model).',
  SPEED: 'Shortest lead time first (heuristic).',
  BALANCED: 'Cost plus a lead-time penalty per unit-hour (heuristic).',
};

function RebalanceInner() {
  const router = useRouter();
  const params = useSearchParams();
  const { can } = useAuth();
  const prefill = useMaterial(params.get('materialId') ?? undefined);
  const [material, setMaterial] = React.useState<MaterialDto | null>(null);
  const [destination, setDestination] = React.useState<string | undefined>(params.get('destinationWarehouseId') ?? undefined);
  const [quantity, setQuantity] = React.useState('');
  const [objective, setObjective] = React.useState<Objective>('COST');
  const [deadline, setDeadline] = React.useState('');
  const [plan, setPlan] = React.useState<PlanDto | null>(null);
  const [comparison, setComparison] = React.useState<PlanComparisonDto | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const autoRan = React.useRef(false);
  const existing = useQuery({ queryKey: ['plan', params.get('planId')], queryFn: () => api<PlanDto>(`/intelligence/plans/${params.get('planId')}`), enabled: !!params.get('planId') });
  React.useEffect(() => {
    if (existing.data) setPlan(existing.data);
  }, [existing.data]);
  React.useEffect(() => {
    if (prefill.data && !material) setMaterial(prefill.data);
  }, [prefill.data, material]);

  const body = () => {
    if (!material) throw new Error('Choose a material');
    let q: number | undefined;
    if (quantity) {
      const p = parseQuantity(quantity, material.scale);
      if (!p.ok || p.value <= 0) throw new Error(p.ok ? 'Quantity must be positive' : p.error);
      q = p.value;
    }
    const d = deadline ? Number(deadline) : undefined;
    if (d !== undefined && (!Number.isInteger(d) || d < 1)) throw new Error('Deadline must be a whole number of hours');
    return { materialId: material.id, ...(destination ? { destinationWarehouseId: destination } : {}), ...(q ? { quantity: q } : {}), objective, ...(d ? { deadlineHours: d } : {}) };
  };
  const run = useMutation({
    mutationFn: (b: ReturnType<typeof body>) => api<PlanDto>('/intelligence/rebalance', { method: 'POST', body: b }),
    onSuccess: (p) => {
      setPlan(p);
      setComparison(null);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const compare = useMutation({
    mutationFn: (b: ReturnType<typeof body>) => api<PlanComparisonDto>('/intelligence/compare', { method: 'POST', body: { materialId: b.materialId, destinationWarehouseId: b.destinationWarehouseId, quantity: b.quantity, deadlineHours: b.deadlineHours } }),
    onSuccess: setComparison,
    onError: (e) => setError(errorMessage(e)),
  });
  const propose = useMutation({
    mutationFn: (legIndexes: number[]) => api<ProposalDto>('/proposals', { method: 'POST', body: { planId: plan!.id, legIndexes } }),
    onSuccess: (p) => {
      toast.success('Proposal created', { description: 'Review and confirm it before it expires.' });
      router.push(`/intelligence/proposals/${p.id}`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = (kind: 'run' | 'compare') => {
    setError(null);
    try {
      const b = body();
      if (kind === 'compare') {
        if (!b.destinationWarehouseId) return setError('Choose a destination to compare options');
        compare.mutate(b);
      } else run.mutate(b);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  React.useEffect(() => {
    if (!autoRan.current && material && params.get('materialId') && !params.get('planId')) {
      autoRan.current = true;
      submit('run');
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <PageHeader title="Rebalancer" description="Find which warehouses can replenish a shortage without breaching their own floors, at the lowest cost or lead time. Read-only until a person confirms a proposal." />
      <Section className="mb-4">
        <div className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-[2fr_1.4fr_1fr_1fr_0.8fr]">
          <Field label="Material" htmlFor="r-m">
            <MaterialCombobox id="r-m" value={material ?? null} onChange={setMaterial} />
          </Field>
          <Field label="Destination" htmlFor="r-d" hint="Leave empty to plan the whole network">
            <WarehouseSelect id="r-d" value={destination} onChange={setDestination} includeAll="Whole network (min-cost flow)" />
          </Field>
          <Field label="Quantity" htmlFor="r-q" hint="Default: deficit to target">
            <QuantityInput id="r-q" value={quantity} onChange={setQuantity} scale={material?.scale ?? 0} uom={material?.uom} placeholder="Auto" />
          </Field>
          <Field label="Objective" htmlFor="r-o" hint={OBJECTIVE_HINT[objective]}>
            <Select value={objective} onValueChange={(v) => setObjective(v as Objective)}>
              <SelectTrigger id="r-o">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {OBJECTIVES.map((o) => (
                  <SelectItem key={o} value={o}>
                    {titleCase(o)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Deadline (h)" htmlFor="r-dl">
            <Input id="r-dl" inputMode="numeric" value={deadline} onChange={(e) => setDeadline(e.target.value.replace(/\D/g, ''))} placeholder="None" className="font-mono" />
          </Field>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 py-3">
          <Button variant="outline" onClick={() => submit('compare')} loading={compare.isPending} disabled={!destination}>
            Compare cheapest vs fastest
          </Button>
          <Button onClick={() => submit('run')} loading={run.isPending}>
            <Play /> Run optimiser
          </Button>
        </div>
      </Section>
      {error && <Callout tone="danger" className="mb-4" title="Could not plan">{error}</Callout>}
      {comparison && (
        <Section className="mb-4" title="Options compared" description={comparison.recommendation.reason}>
          <div className="grid gap-px bg-border md:grid-cols-3">
            {comparison.options.map((o) => (
              <div key={o.objective} className={cn('bg-card p-4', comparison.recommendation.objective === o.objective && 'bg-accent/40')}>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">{titleCase(o.objective)}</span>
                  {comparison.recommendation.objective === o.objective && <Pill tone="primary">Suggested</Pill>}
                </div>
                <dl className="mt-3 space-y-1 text-sm">
                  <div className="flex justify-between"><dt className="text-muted-foreground">Allocated</dt><dd><Qty value={o.totals.allocated} scale={comparison.material.scale} uom={comparison.material.uom} /></dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Cost</dt><dd><Money paise={o.totals.costPaise} /></dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Slowest leg</dt><dd className="font-mono">{hours(o.totals.maxLeadTimeHours)}</dd></div>
                </dl>
                <p className="mt-2 text-xs text-muted-foreground">{o.legs.map((l) => `${l.source} ${l.quantity}`).join(' · ') || 'No legs'}</p>
                <Button size="sm" variant="outline" className="mt-3 w-full" onClick={() => router.push(`/intelligence/rebalance?planId=${o.planId}`)}>
                  Open this plan
                </Button>
              </div>
            ))}
          </div>
        </Section>
      )}
      {plan ? (
        <div className="grid gap-4 2xl:grid-cols-[1fr_420px]">
          <PlanView plan={plan} onPropose={can.write ? (legs) => propose.mutate(legs) : undefined} proposing={propose.isPending} />
          <Section title="Network view" className="h-fit">
            <NetworkMap materialId={plan.material.id} height={360} />
          </Section>
        </div>
      ) : (
        !run.isPending && (
          <Section>
            <EmptyState icon={GitCompareArrows} title="Run the optimiser" description="Pick a material and, optionally, a destination. The plan is computed from a consistent snapshot of book stock, reservations, confirmed inbound and route assumptions." />
          </Section>
        )
      )}
    </>
  );
}

export default function RebalancePage() {
  return (
    <Suspense>
      <RebalanceInner />
    </Suspense>
  );
}

'use client';

import * as React from 'react';
import { ArrowRight, Check, ClipboardList, GitCompareArrows, Info, X } from 'lucide-react';
import type { PlanDto } from '@veyra/contracts';
import { dateTime, hours } from '@/lib/utils';
import { Section } from './page';
import { Callout, Code, EmptyState, Money, Pill, Qty } from './display';
import { DataTable } from './data-table';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/primitives';

export function PlanView({ plan, onPropose, proposing }: { plan: PlanDto; onPropose?: (legs: number[]) => void; proposing?: boolean }) {
  const [selected, setSelected] = React.useState<number[]>(() => plan.legs.map((l) => l.legIndex));
  React.useEffect(() => setSelected(plan.legs.map((l) => l.legIndex)), [plan.id, plan.legs]);
  const m = plan.material;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          { label: 'Needed', value: <Qty value={plan.totals.requested} scale={m.scale} uom={m.uom} /> },
          { label: 'Allocated', value: <Qty value={plan.totals.allocated} scale={m.scale} uom={m.uom} /> },
          { label: 'Unmet', value: <Qty value={plan.totals.unmet} scale={m.scale} uom={m.uom} className={plan.totals.unmet ? 'text-destructive' : ''} /> },
          { label: 'Est. transport', value: <Money paise={plan.totals.costPaise} /> },
          { label: 'Slowest leg', value: <span className="font-mono">{plan.totals.maxLeadTimeHours ? hours(plan.totals.maxLeadTimeHours) : '—'}</span> },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border bg-card px-3 py-2.5">
            <div className="text-xs text-muted-foreground">{s.label}</div>
            <div className="mt-1 text-base font-semibold">{s.value}</div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Pill tone="primary">{plan.algorithm === 'MIN_COST_FLOW' ? 'Min-cost flow (network)' : plan.algorithm === 'DIRECT' ? 'What-if scenario' : 'Greedy single-destination'}</Pill>
        <Pill tone={plan.optimality === 'OPTIMAL_FOR_COST_MODEL' ? 'success' : 'neutral'}>{plan.optimality === 'OPTIMAL_FOR_COST_MODEL' ? 'Optimal for stated cost model' : plan.optimality === 'HEURISTIC' ? 'Heuristic' : 'User-defined'}</Pill>
        <span>Snapshot {dateTime(plan.snapshot.takenAt)} · policy v{plan.snapshot.policyVersion} · expires {dateTime(plan.expiresAt)}</span>
      </div>
      <Section title="Recommended moves" description="Quantities come from the deterministic optimiser. Select legs to turn into a reviewable proposal.">
        {plan.legs.length === 0 ? (
          <EmptyState icon={GitCompareArrows} title="No feasible donor" description="No eligible warehouse has surplus above its donor floor on a rated, in-deadline route. See candidate reasons below." />
        ) : (
          <DataTable
            rows={plan.legs}
            rowKey={(l) => String(l.legIndex)}
            columns={[
              ...(onPropose
                ? [
                    {
                      key: 'sel',
                      header: <span className="sr-only">Select</span>,
                      cell: (l: PlanDto['legs'][number]) => (
                        <Checkbox
                          checked={selected.includes(l.legIndex)}
                          onCheckedChange={(on) => setSelected((s) => (on ? [...s, l.legIndex] : s.filter((x) => x !== l.legIndex)))}
                          aria-label={`Include leg ${l.source.code} to ${l.destination.code}`}
                        />
                      ),
                    },
                  ]
                : []),
              { key: 'lane', header: 'Move', cell: (l) => <span className="text-[13px]"><Code>{l.source.code}</Code> <ArrowRight className="inline size-3" /> <Code>{l.destination.code}</Code></span> },
              { key: 'q', header: 'Quantity', align: 'right', cell: (l) => <Qty value={l.quantity} scale={m.scale} uom={m.uom} className="font-semibold" /> },
              { key: 'cost', header: 'Est. cost', align: 'right', cell: (l) => <Money paise={l.costPaise} /> },
              { key: 'lead', header: 'Lead time', align: 'right', cell: (l) => <span className="font-mono text-[13px]">{hours(l.leadTimeHours)}</span> },
              { key: 'src', header: 'Source available', align: 'right', hideBelow: 'md', cell: (l) => <span className="text-xs"><Qty value={l.sourceAvailableBefore} scale={m.scale} /> → <Qty value={l.sourceAvailableAfter} scale={m.scale} /> <span className="text-muted-foreground">(floor <Qty value={l.sourceFloor} scale={m.scale} />)</span></span> },
              { key: 'dst', header: 'Destination projected', align: 'right', hideBelow: 'md', cell: (l) => <span className="text-xs"><Qty value={l.destinationProjectedBefore} scale={m.scale} /> → <Qty value={l.destinationProjectedAfter} scale={m.scale} className="text-success" /></span> },
            ]}
          />
        )}
        {onPropose && plan.legs.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-4 py-3">
            <p className="text-xs text-muted-foreground">A proposal reserves nothing. Confirming it creates REQUESTED transfers that the source manager must still approve.</p>
            <Button onClick={() => onPropose(selected)} disabled={selected.length === 0} loading={proposing}>
              <ClipboardList /> Create proposal ({selected.length} leg{selected.length === 1 ? '' : 's'})
            </Button>
          </div>
        )}
      </Section>
      {plan.destinations.length > 1 && (
        <Section title="Receivers">
          <DataTable
            rows={plan.destinations}
            rowKey={(d) => d.warehouse.id}
            dense
            columns={[
              { key: 'w', header: 'Warehouse', cell: (d) => <Code>{d.warehouse.code}</Code> },
              { key: 'p', header: 'Projected', align: 'right', cell: (d) => <Qty value={d.projected} scale={m.scale} /> },
              { key: 's', header: 'Safety / target', align: 'right', cell: (d) => <span className="text-xs"><Qty value={d.safetyStock} scale={m.scale} /> / <Qty value={d.targetStock} scale={m.scale} /></span> },
              { key: 'a', header: 'Allocated', align: 'right', cell: (d) => <Qty value={d.allocated} scale={m.scale} /> },
              { key: 'u', header: 'Unmet', align: 'right', cell: (d) => <Qty value={d.unmet} scale={m.scale} className={d.unmet ? 'text-destructive' : ''} /> },
            ]}
          />
        </Section>
      )}
      {plan.candidates.length > 0 && (
        <Section title="Candidate donors" description="Every warehouse considered, with the reason it was or was not used.">
          <DataTable
            rows={plan.candidates}
            rowKey={(c) => c.warehouse.id}
            dense
            columns={[
              { key: 'w', header: 'Warehouse', cell: (c) => <Code>{c.warehouse.code}</Code> },
              { key: 'e', header: 'Eligible', cell: (c) => (c.eligible ? <Pill tone="success" icon={Check}>Eligible</Pill> : <Pill icon={X}>Excluded</Pill>) },
              { key: 'a', header: 'Available', align: 'right', cell: (c) => <Qty value={c.available} scale={m.scale} /> },
              { key: 'f', header: 'Floor', align: 'right', hideBelow: 'md', cell: (c) => <Qty value={c.floor} scale={m.scale} /> },
              { key: 's', header: 'Surplus', align: 'right', cell: (c) => <Qty value={c.surplus} scale={m.scale} /> },
              { key: 'c', header: 'Cost / unit', align: 'right', hideBelow: 'md', cell: (c) => <Money paise={c.costPerUnitPaise} /> },
              { key: 'l', header: 'Lead', align: 'right', hideBelow: 'md', cell: (c) => <span className="font-mono text-xs">{c.leadTimeHours !== null ? `${c.leadTimeHours}h` : '—'}</span> },
              { key: 'al', header: 'Allocated', align: 'right', cell: (c) => <Qty value={c.allocated} scale={m.scale} className={c.allocated ? 'font-semibold text-primary' : 'text-muted-foreground'} /> },
              { key: 'r', header: 'Why', cell: (c) => <span className="text-xs text-muted-foreground">{c.rejectionReasons.join('; ') || (c.allocated ? 'Selected' : 'Not needed')}</span> },
            ]}
          />
        </Section>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        <Callout title="Constraints applied" icon={Info}>
          <ul className="list-disc space-y-0.5 pl-4">{plan.constraints.map((c) => <li key={c}>{c}</li>)}</ul>
        </Callout>
        <Callout title="Assumptions" icon={Info} tone="neutral">
          <ul className="list-disc space-y-0.5 pl-4">{plan.assumptions.map((c) => <li key={c}>{c}</li>)}</ul>
        </Callout>
      </div>
    </div>
  );
}

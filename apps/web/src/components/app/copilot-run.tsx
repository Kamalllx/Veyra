'use client';

import * as React from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Bot, CheckCircle2, ChevronDown, CircleDashed, ClipboardList, Database, FlaskConical, GitCompareArrows, Loader2, Radar, ShieldCheck, ShieldX, Timer, Wrench, XCircle, type LucideIcon } from 'lucide-react';
import { SPECIALIST_LABELS, type AgentRunDto, type EvidenceDto, type ProposalDto } from '@veyra/contracts';
import { api } from '@/lib/api';
import { cn, dateTime, titleCase } from '@/lib/utils';
import { Callout, Money, Pill, Qty } from './display';
import { Button } from '@/components/ui/button';

const KIND_ICON: Partial<Record<EvidenceDto['kind'], LucideIcon>> = {
  INVENTORY: Database,
  PLAN: GitCompareArrows,
  COMPARISON: GitCompareArrows,
  ALERT: Radar,
  PROPOSAL: ClipboardList,
  TRANSFER: ClipboardList,
  TIMELINE: Timer,
  DISCREPANCY: AlertTriangle,
};

/** Renders text with [E3]-style citations as links to evidence cards. */
function Cited({ text, evidence }: { text: string; evidence: EvidenceDto[] }) {
  const parts = text.split(/(\[E\d{1,3}\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[(E\d{1,3})\]$/.exec(p);
        if (!m) return <React.Fragment key={i}>{p}</React.Fragment>;
        const ev = evidence.find((e) => e.id === m[1]);
        return ev ? (
          <a key={i} href={`#ev-${ev.id}`} className="mx-0.5 inline-flex items-center rounded bg-primary/10 px-1 font-mono text-[10.5px] font-medium text-primary no-underline hover:bg-primary/20" title={ev.label}>
            {ev.id}
          </a>
        ) : (
          <span key={i} className="font-mono text-[10.5px] text-muted-foreground line-through" title="Unknown evidence id">
            {p}
          </span>
        );
      })}
    </>
  );
}

function KeyValues({ data }: { data: Record<string, unknown> }) {
  const entries = Object.entries(data).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object');
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
      {entries.slice(0, 12).map(([k, v]) => (
        <React.Fragment key={k}>
          <dt className="truncate text-muted-foreground">{titleCase(k.replace(/([a-z])([A-Z])/g, '$1_$2'))}</dt>
          <dd className="truncate font-mono">{String(v)}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

function EvidenceBody({ ev }: { ev: EvidenceDto }) {
  const d = ev.data as Record<string, unknown>;
  if (ev.kind === 'INVENTORY' && Array.isArray(d.rows)) {
    const rows = d.rows as { warehouse: string; health: string; display: Record<string, string> }[];
    return (
      <table className="w-full text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="py-1 text-left font-medium">Site</th>
            <th className="py-1 text-right font-medium">Available</th>
            <th className="py-1 text-right font-medium">Safety</th>
            <th className="py-1 text-right font-medium">Target</th>
            <th className="py-1 text-right font-medium">Inbound</th>
          </tr>
        </thead>
        <tbody className="font-mono">
          {rows.map((r) => (
            <tr key={r.warehouse} className="border-t">
              <td className="py-1">{r.warehouse}</td>
              <td className={cn('py-1 text-right', ['LOW', 'CRITICAL', 'OUT'].includes(r.health) && 'text-destructive')}>{r.display.available}</td>
              <td className="py-1 text-right">{r.display.safetyStock}</td>
              <td className="py-1 text-right">{r.display.targetStock}</td>
              <td className="py-1 text-right">{r.display.inbound}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (ev.kind === 'PLAN' && Array.isArray(d.legs)) {
    const legs = d.legs as { source: string; destination: string; display: string; cost: string; leadTimeHours: number }[];
    return (
      <div className="space-y-1 text-xs">
        {legs.length === 0 && <p className="text-muted-foreground">No feasible legs.</p>}
        {legs.map((l, i) => (
          <div key={i} className="flex items-center justify-between gap-2 font-mono">
            <span>
              {l.source} → {l.destination}
            </span>
            <span>
              {l.display} · {l.cost} · {l.leadTimeHours}h
            </span>
          </div>
        ))}
        {typeof d.totals === 'object' && d.totals && <p className="pt-1 text-muted-foreground">Unmet: {(d.totals as { display: { unmet: string } }).display.unmet} · {String(d.optimality ?? '').toLowerCase().replace(/_/g, ' ')}</p>}
      </div>
    );
  }
  if (ev.kind === 'PLAN' && Array.isArray(d.rows)) {
    const rows = d.rows as { warehouse: string; before: { available: string; health: string }; after: { available: string; health: string } }[];
    return (
      <div className="space-y-1 text-xs">
        <Pill tone={d.feasible ? 'success' : 'danger'}>{d.feasible ? 'Feasible' : 'Infeasible'}</Pill>
        {rows.map((r) => (
          <div key={r.warehouse} className="flex justify-between font-mono">
            <span>{r.warehouse}</span>
            <span>
              {r.before.available} → {r.after.available}
            </span>
          </div>
        ))}
      </div>
    );
  }
  if (ev.kind === 'COMPARISON' && Array.isArray(d.options)) {
    const options = d.options as { objective: string; allocated: string; cost: string; maxLeadTimeHours: number }[];
    return (
      <div className="grid grid-cols-3 gap-2 text-xs">
        {options.map((o) => (
          <div key={o.objective} className="rounded border p-1.5">
            <div className="font-medium">{titleCase(o.objective)}</div>
            <div className="font-mono">{o.allocated}</div>
            <div className="font-mono">{o.cost}</div>
            <div className="font-mono text-muted-foreground">{o.maxLeadTimeHours}h</div>
          </div>
        ))}
      </div>
    );
  }
  if (ev.kind === 'WAREHOUSE' && Array.isArray(d.warehouses)) {
    return <p className="text-xs">{(d.warehouses as { code: string }[]).map((w) => w.code).join(', ')}</p>;
  }
  return <KeyValues data={d} />;
}

function EvidenceCard({ ev }: { ev: EvidenceDto }) {
  const Icon = KIND_ICON[ev.kind] ?? Database;
  return (
    <div id={`ev-${ev.id}`} className="scroll-mt-24 rounded-lg border bg-card p-3 target:ring-2 target:ring-primary/40">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="rounded bg-primary/10 px-1.5 font-mono text-[10.5px] font-semibold text-primary">{ev.id}</span>
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-[13px] font-medium">{ev.href ? <Link href={ev.href} className="hover:underline">{ev.label}</Link> : ev.label}</span>
        </div>
        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{ev.tool}</span>
      </div>
      <EvidenceBody ev={ev} />
    </div>
  );
}

function ProposalCard({ id }: { id: string }) {
  const { data } = useQuery({ queryKey: ['proposals', id], queryFn: () => api<ProposalDto>(`/proposals/${id}`) });
  if (!data) return null;
  return (
    <div className="rounded-lg border border-primary/30 bg-accent/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <ClipboardList className="size-4 text-primary" /> Proposal · {data.material.sku}
          <Pill tone={data.state === 'PROPOSED' ? 'primary' : data.state === 'CONFIRMED' ? 'success' : 'neutral'}>{titleCase(data.state)}</Pill>
        </div>
        <Button size="sm" asChild>
          <Link href={`/intelligence/proposals/${data.id}`}>{data.state === 'PROPOSED' ? 'Review & confirm' : 'View'}</Link>
        </Button>
      </div>
      <ul className="mt-2 space-y-1 text-xs">
        {data.legs.map((l) => (
          <li key={l.legIndex} className="flex flex-wrap items-center gap-x-2 font-mono">
            {l.source.code} → {l.destination.code} · <Qty value={l.quantity} scale={data.material.scale} uom={data.material.uom} /> · <Money paise={l.costPaise} /> · {l.leadTimeHours}h
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-muted-foreground">Figures are from the deterministic optimiser. Confirming creates a REQUESTED transfer; the source manager still approves.</p>
    </div>
  );
}

const STATUS: Record<AgentRunDto['status'], { icon: LucideIcon; label: string; tone: 'primary' | 'success' | 'warning' | 'danger' | 'neutral' }> = {
  QUEUED: { icon: CircleDashed, label: 'Queued', tone: 'neutral' },
  RUNNING: { icon: Loader2, label: 'Working', tone: 'primary' },
  SUCCEEDED: { icon: CheckCircle2, label: 'Answered', tone: 'success' },
  NEEDS_CLARIFICATION: { icon: AlertTriangle, label: 'Needs clarification', tone: 'warning' },
  FAILED: { icon: XCircle, label: 'Failed', tone: 'danger' },
  TIMED_OUT: { icon: Timer, label: 'Timed out', tone: 'danger' },
};

export function RunCard({ run }: { run: AgentRunDto }) {
  const [trace, setTrace] = React.useState(false);
  const s = STATUS[run.status];
  const working = run.status === 'QUEUED' || run.status === 'RUNNING';
  const lastStep = run.steps[run.steps.length - 1];
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm text-primary-foreground">{run.prompt}</div>
      </div>
      <div className="flex gap-3">
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-sidebar text-sidebar-primary">
          <Bot className="size-4" aria-hidden />
        </div>
        <div className="min-w-0 flex-1 space-y-3 rounded-2xl rounded-tl-md border bg-card p-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Pill tone={s.tone} icon={s.icon} className={working ? '[&_svg]:animate-spin' : ''}>
              {s.label}
            </Pill>
            {run.intent && <Pill tone="info">{run.specialist ?? SPECIALIST_LABELS[run.intent]}</Pill>}
            {run.answer && (run.groundingIssues.length === 0 ? <Pill tone="success" icon={ShieldCheck}>Figures verified against evidence</Pill> : <Pill tone="warning" icon={ShieldX}>{run.groundingIssues.length} unverified item(s) removed</Pill>)}
            <span className="text-muted-foreground">{dateTime(run.createdAt)}</span>
          </div>

          {working && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {lastStep ? `${lastStep.kind === 'TOOL' ? 'Running' : 'Thinking:'} ${lastStep.name.startsWith('global.') || lastStep.name.includes('.') ? 'model' : lastStep.name}…` : 'Routing your request…'}
            </p>
          )}

          {(run.status === 'FAILED' || run.status === 'TIMED_OUT') && (
            <Callout tone="danger" title={run.failureCode?.startsWith('AI_') ? 'AI provider unavailable' : 'The run did not complete'}>
              {run.failureMessage}
              <span className="mt-2 flex flex-wrap gap-2">
                <Link className="text-primary hover:underline" href="/intelligence"><Radar className="mr-1 inline size-3.5" />Shortage radar</Link>
                <Link className="text-primary hover:underline" href="/intelligence/rebalance"><GitCompareArrows className="mr-1 inline size-3.5" />Rebalancer</Link>
                <Link className="text-primary hover:underline" href="/intelligence/simulate"><FlaskConical className="mr-1 inline size-3.5" />What-if</Link>
              </span>
            </Callout>
          )}

          {run.answer && (
            <div className="space-y-3">
              <h3 className="text-[15px] font-semibold">{run.answer.headline}</h3>
              <p className="text-sm leading-relaxed whitespace-pre-wrap">
                <Cited text={run.answer.summary} evidence={run.evidence} />
              </p>
              {run.answer.clarificationQuestion && (
                <Callout tone="warning" title="Question for you">
                  {run.answer.clarificationQuestion}
                </Callout>
              )}
              {run.answer.findings.length > 0 && (
                <ul className="space-y-1.5">
                  {run.answer.findings.map((f, i) => (
                    <li key={i} className="flex gap-2 text-sm">
                      <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary" />
                      <span>
                        {f.text}
                        {f.evidenceIds.map((e) => (
                          <Cited key={e} text={`[${e}]`} evidence={run.evidence} />
                        ))}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {run.proposalIds.map((p) => (
            <ProposalCard key={p} id={p} />
          ))}

          {run.answer && run.answer.recommendedActions.filter((a) => a.kind === 'NAVIGATE').length > 0 && (
            <div className="flex flex-wrap gap-2">
              {run.answer.recommendedActions
                .filter((a) => a.kind === 'NAVIGATE' && a.href)
                .map((a) => (
                  <Button key={a.href} size="sm" variant="outline" asChild>
                    <Link href={a.href!}>{a.label}</Link>
                  </Button>
                ))}
            </div>
          )}

          {run.evidence.length > 0 && (
            <div>
              <h4 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Evidence from Veyra ({run.evidence.length})</h4>
              <div className="grid gap-2 lg:grid-cols-2">
                {run.evidence.map((e) => (
                  <EvidenceCard key={e.id} ev={e} />
                ))}
              </div>
            </div>
          )}

          {run.steps.length > 0 && (
            <div className="border-t pt-2">
              <button onClick={() => setTrace((t) => !t)} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground" aria-expanded={trace}>
                <Wrench className="size-3.5" /> Run trace · {run.usage.modelCalls} model call{run.usage.modelCalls === 1 ? '' : 's'} · {run.usage.toolCalls} tool call{run.usage.toolCalls === 1 ? '' : 's'}
                {run.usage.inputTokens + run.usage.outputTokens > 0 && ` · ${(run.usage.inputTokens + run.usage.outputTokens).toLocaleString('en-IN')} tokens`}
                {run.durationMs !== undefined && ` · ${(run.durationMs / 1000).toFixed(1)}s`}
                <ChevronDown className={cn('size-3.5 transition-transform', trace && 'rotate-180')} />
              </button>
              {trace && (
                <ol className="mt-2 space-y-1 text-xs">
                  {run.steps.map((st) => (
                    <li key={st.index} className="grid grid-cols-[auto_1fr_auto] items-baseline gap-2">
                      <span className={cn('rounded px-1 font-mono text-[10px]', st.status === 'OK' ? 'bg-success/10 text-success' : st.status === 'REJECTED' ? 'bg-warning/15 text-warning' : 'bg-destructive/10 text-destructive')}>{st.status}</span>
                      <span className="min-w-0">
                        <span className="font-medium">{st.node}</span> · <span className="font-mono">{st.kind === 'MODEL' ? 'model' : st.name}</span> — <span className="text-muted-foreground">{st.summary}</span>
                      </span>
                      <span className="font-mono text-muted-foreground">{st.durationMs}ms</span>
                    </li>
                  ))}
                  <li className="pt-1 text-muted-foreground">Provider: {run.provider}{run.modelId ? ` · ${run.modelId}` : ''}. Hidden model reasoning is not stored or shown — only actions and evidence.</li>
                </ol>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

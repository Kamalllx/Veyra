'use client';

import * as React from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  ClipboardList,
  Database,
  FileSearch,
  FlaskConical,
  GitCompareArrows,
  Loader2,
  PackageX,
  PencilLine,
  Radar,
  Route,
  ShieldCheck,
  ShieldX,
  Timer,
  UserCheck,
  Workflow,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { SPECIALIST_LABELS, type ActionDraftDto, type AgentRunDto, type AgentStepDto, type EvidenceDto, type ProposalDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { cn, dateTime, relativeTime, titleCase } from '@/lib/utils';
import { Callout, Money, Pill, Qty } from './display';
import { ORB_LABEL, ThinkingOrb, orbStateForRun } from './thinking-orb';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/primitives';

const KIND_ICON: Partial<Record<EvidenceDto['kind'], LucideIcon>> = {
  INVENTORY: Database,
  PLAN: GitCompareArrows,
  COMPARISON: GitCompareArrows,
  ALERT: Radar,
  PROPOSAL: ClipboardList,
  TRANSFER: ClipboardList,
  TIMELINE: Timer,
  DISCREPANCY: AlertTriangle,
  MOVEMENTS: FileSearch,
  QUERY: Database,
  ACTION: PencilLine,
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

const humanKey = (k: string) => titleCase(k.replace(/([a-z])([A-Z])/g, '$1_$2'));
const cell = (v: unknown) => (v === null || v === undefined ? '—' : Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v));
const shortTime = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? dateTime(v) : cell(v));

/** Generic table for row-shaped tool output (query results, movements). */
function RowsTable({ rows, max = 10, omit = [] }: { rows: Record<string, unknown>[]; max?: number; omit?: string[] }) {
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">No matching records.</p>;
  const cols = Object.keys(rows[0]!).filter((c) => !omit.includes(c) && c !== 'id');
  return (
    <div className="max-h-64 overflow-auto rounded border">
      <table className="w-full text-[11.5px]">
        <thead className="sticky top-0 bg-muted text-muted-foreground">
          <tr>
            {cols.map((c) => (
              <th key={c} className="px-1.5 py-1 text-left font-medium whitespace-nowrap">
                {humanKey(c)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="font-mono">
          {rows.slice(0, max).map((r, i) => (
            <tr key={i} className="border-t">
              {cols.map((c) => (
                <td key={c} className="max-w-48 truncate px-1.5 py-1 whitespace-nowrap" title={cell(r[c])}>
                  {c === 'at' || c.endsWith('At') ? shortTime(r[c]) : cell(r[c])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > max && <p className="border-t px-1.5 py-1 text-[11px] text-muted-foreground">+{rows.length - max} more returned to the model</p>}
    </div>
  );
}

function CodeBlock({ children }: { children: React.ReactNode }) {
  return <pre className="max-h-40 overflow-auto rounded bg-muted px-2 py-1.5 font-mono text-[10.5px] leading-relaxed break-all whitespace-pre-wrap">{children}</pre>;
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
  if (ev.kind === 'QUERY' && Array.isArray(d.rows)) {
    const c = d.compiled as { collection: string; operation: string; query: string; options?: string; resolved: string[]; scopeApplied: string };
    return (
      <div className="space-y-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <Pill tone="info" icon={Database}>
            {c.collection}.{c.operation}
          </Pill>
          <Pill tone="success" icon={ShieldCheck}>
            {c.scopeApplied}
          </Pill>
        </div>
        <CodeBlock>
          {c.query}
          {c.options ? `\n${c.options}` : ''}
        </CodeBlock>
        {c.resolved.length > 0 && <p className="text-[11px] text-muted-foreground">Resolved: {c.resolved.join(' · ')}</p>}
        <RowsTable rows={d.rows as Record<string, unknown>[]} />
      </div>
    );
  }
  if (ev.kind === 'MOVEMENTS' && Array.isArray(d.movements)) {
    const origin = d.origin as { at: string; warehouse: string; type: string; quantity: string; actor: string } | null;
    const custody = d.custody as { at: string; event: string; transferNumber: string; from: string; to: string; quantity: string; actor: string }[];
    return (
      <div className="space-y-2 text-xs">
        {origin && (
          <p>
            <span className="text-muted-foreground">Origin:</span> {titleCase(origin.type)} of <span className="font-mono">{origin.quantity}</span> at {origin.warehouse} by {origin.actor}, {dateTime(origin.at)}
          </p>
        )}
        {custody.length > 0 && (
          <ol className="space-y-0.5">
            {custody.slice(0, 6).map((c, i) => (
              <li key={i} className="flex flex-wrap items-center gap-x-1.5 font-mono">
                <span className="text-muted-foreground">{dateTime(c.at)}</span> {titleCase(c.event)} {c.transferNumber} {c.from}
                <ArrowRight className="size-3" />
                {c.to} · {c.quantity} · {c.actor}
              </li>
            ))}
          </ol>
        )}
        <RowsTable rows={d.movements as Record<string, unknown>[]} max={8} omit={['untrustedReason', 'reservedChange']} />
      </div>
    );
  }
  if (ev.kind === 'ACTION' && Array.isArray(d.details)) {
    return (
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {(d.details as { label: string; value: string }[]).slice(0, 5).map((r) => (
          <React.Fragment key={r.label}>
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd>{r.value}</dd>
          </React.Fragment>
        ))}
      </dl>
    );
  }
  return <KeyValues data={d} />;
}

function EvidenceCard({ ev }: { ev: EvidenceDto }) {
  const Icon = KIND_ICON[ev.kind] ?? Database;
  const wide = ev.kind === 'QUERY' || ev.kind === 'MOVEMENTS';
  return (
    <div id={`ev-${ev.id}`} className={cn('min-w-0 scroll-mt-24 rounded-lg border bg-card p-3 target:ring-2 target:ring-primary/40', wide && 'lg:col-span-2')}>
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

// ------------------------------------------------------------------------- action approval card

const ACTION_ICON: Record<ActionDraftDto['kind'], LucideIcon> = { CREATE_TRANSFER: ClipboardList, STOCK_ADJUSTMENT: PackageX, TRANSFER_ACTION: Workflow };
const ACTION_STATE: Record<ActionDraftDto['state'], { label: string; tone: 'primary' | 'success' | 'warning' | 'danger' | 'neutral' }> = {
  PENDING: { label: 'Awaiting approval', tone: 'warning' },
  EXECUTING: { label: 'Executing', tone: 'primary' },
  EXECUTED: { label: 'Approved & executed', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  FAILED: { label: 'Failed — nothing changed', tone: 'danger' },
};

const IMPACT_TONE = { danger: 'text-destructive', warning: 'text-warning', success: 'text-success' } as const;

export function ActionCard({ id }: { id: string }) {
  const qc = useQueryClient();
  const [rejecting, setRejecting] = React.useState(false);
  const [note, setNote] = React.useState('');
  const { data, error } = useQuery({
    queryKey: ['ai-action', id],
    queryFn: () => api<ActionDraftDto>(`/ai/actions/${id}`),
    refetchInterval: (q) => (q.state.data?.state === 'PENDING' || q.state.data?.state === 'EXECUTING' ? 15_000 : false),
  });
  const decide = useMutation({
    mutationFn: (kind: 'approve' | 'reject') => api<ActionDraftDto>(`/ai/actions/${id}/${kind}`, { method: 'POST', body: kind === 'approve' ? (note.trim() ? { note: note.trim() } : {}) : { reason: note.trim() } }),
    onSuccess: (d, kind) => {
      qc.setQueryData(['ai-action', id], d);
      setRejecting(false);
      setNote('');
      if (kind === 'approve') toast.success(d.result?.message ?? 'Action executed');
      else toast.message('Action rejected');
      void qc.invalidateQueries();
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      void qc.invalidateQueries({ queryKey: ['ai-action', id] });
    },
  });
  if (error) return <Callout tone="neutral">This drafted action is not visible to you.</Callout>;
  if (!data) return <div className="h-28 animate-pulse rounded-lg bg-muted" />;
  const Icon = ACTION_ICON[data.kind];
  const st = ACTION_STATE[data.state];
  const { approval } = data;
  return (
    <div className={cn('rounded-lg border p-3', data.state === 'PENDING' ? 'border-warning/40 bg-warning/5' : 'bg-card')}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="text-sm font-semibold">{data.title}</span>
        </div>
        <Pill tone={st.tone}>{st.label}</Pill>
      </div>

      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {data.details.map((r) => (
          <React.Fragment key={r.label}>
            <dt className="text-muted-foreground">{r.label}</dt>
            <dd className="min-w-0 break-words">{r.value}</dd>
          </React.Fragment>
        ))}
      </dl>

      {data.impacts.length > 0 && (
        <div className="mt-3">
          <h5 className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Impact preview</h5>
          <table className="w-full text-xs">
            <tbody>
              {data.impacts.map((i, n) => (
                <tr key={n} className="border-t first:border-t-0">
                  <td className="py-1 pr-2">
                    <span className="font-mono whitespace-nowrap">
                      {i.warehouse} · {i.material}
                    </span>
                    <span className="block text-[11px] text-muted-foreground">{i.measure}</span>
                  </td>
                  <td className="py-1 text-right font-mono whitespace-nowrap">
                    {i.before} <ArrowRight className="mx-0.5 inline size-3" /> <span className={cn(i.tone && IMPACT_TONE[i.tone])}>{i.after}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.warnings.length > 0 && (
        <Callout tone="warning" className="mt-3">
          <ul className="list-disc space-y-0.5 pl-4">
            {data.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}

      <div className="mt-3 rounded-md border bg-background/60 p-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <UserCheck className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="font-medium">{approval.mode === 'SELF' ? 'Your approval' : 'Routed for approval'}</span>
          <span className="text-muted-foreground">· {approval.rule}</span>
        </div>
        <p className="mt-1 text-muted-foreground">{approval.reason}</p>
        {approval.mode === 'ESCALATED' && <p className="mt-1">Approvers: {approval.approvers.map((a) => a.name).join(', ')}</p>}
        <p className="mt-1 text-muted-foreground">
          Drafted by the copilot for {data.requestedBy.name} · {relativeTime(data.createdAt)}
          {data.state === 'PENDING' && ` · expires ${relativeTime(data.expiresAt)}`}
        </p>
      </div>

      {data.state === 'EXECUTED' && data.result && (
        <Callout tone="success" className="mt-3" title={`Executed by ${data.decidedBy?.name ?? 'approver'}`}>
          {data.result.message}
          {data.result.href && (
            <Link href={data.result.href} className="ml-2 text-primary hover:underline">
              Open
            </Link>
          )}
        </Callout>
      )}
      {data.state === 'FAILED' && data.failure && (
        <Callout tone="danger" className="mt-3" title="The command was rejected by Veyra">
          {data.failure.message}
        </Callout>
      )}
      {data.state === 'REJECTED' && (
        <p className="mt-3 text-xs text-muted-foreground">
          {data.decidedBy?.id === data.requestedBy.id ? 'Withdrawn' : 'Rejected'} by {data.decidedBy?.name}
          {data.decisionNote ? `: “${data.decisionNote}”` : ''}
        </p>
      )}

      {(approval.canApprove || approval.canReject) && (
        <div className="mt-3 space-y-2">
          {(rejecting || approval.canApprove) && (
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder={rejecting ? 'Reason (required)' : 'Optional note for the audit trail'}
              aria-label={rejecting ? 'Reason for rejecting' : 'Approval note'}
              className="min-h-10 text-xs"
            />
          )}
          <div className="flex flex-wrap gap-2">
            {approval.canApprove && !rejecting && (
              <Button size="sm" loading={decide.isPending && decide.variables === 'approve'} onClick={() => decide.mutate('approve')}>
                <CheckCircle2 /> Approve & execute
              </Button>
            )}
            {rejecting ? (
              <>
                <Button size="sm" variant="destructive" disabled={note.trim().length < 3} loading={decide.isPending && decide.variables === 'reject'} onClick={() => decide.mutate('reject')}>
                  Confirm {approval.canApprove ? 'reject' : 'withdraw'}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
                  Back
                </Button>
              </>
            ) : (
              approval.canReject && (
                <Button size="sm" variant="outline" onClick={() => setRejecting(true)}>
                  {approval.canApprove ? 'Reject' : 'Withdraw request'}
                </Button>
              )
            )}
          </div>
          {approval.canApprove && <p className="text-[11px] text-muted-foreground">Runs as you, through the same permission, workflow and stock checks as the manual screens.</p>}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------- transparency

function ToolStepDetail({ step }: { step: AgentStepDto }) {
  const reads = step.dataAccess?.filter((d) => !d.write) ?? [];
  const writes = step.dataAccess?.filter((d) => d.write) ?? [];
  return (
    <div className="mt-1 ml-1 space-y-2 border-l-2 pl-3">
      {step.input !== undefined && (
        <div>
          <div className="text-[11px] font-medium text-muted-foreground">Parameters chosen by the model (your question, translated)</div>
          <CodeBlock>{JSON.stringify(step.input, null, 2)}</CodeBlock>
        </div>
      )}
      {(step.dataAccess?.length ?? 0) > 0 && (
        <div>
          <div className="text-[11px] font-medium text-muted-foreground">
            Database operations executed ({reads.length} read{reads.length === 1 ? '' : 's'}
            {writes.length ? `, ${writes.length} write${writes.length === 1 ? '' : 's'}` : ''}) — captured at the driver
          </div>
          <ol className="mt-1 space-y-1">
            {step.dataAccess!.map((d, i) => (
              <li key={i}>
                <div className="flex items-center gap-1.5 font-mono text-[11px]">
                  <span className={cn('rounded px-1', d.write ? 'bg-warning/15 text-warning' : 'bg-info/10 text-info')}>{d.write ? 'WRITE' : 'READ'}</span>
                  {d.collection}.{d.operation}
                </div>
                <CodeBlock>
                  {d.query}
                  {d.options ? `\n${d.options}` : ''}
                </CodeBlock>
              </li>
            ))}
          </ol>
        </div>
      )}
      {(step.records != null || (step.fieldsReturned?.length ?? 0) > 0) && (
        <p className="text-[11px] text-muted-foreground">
          Returned to the model:{step.records != null && ` ${step.records} record${step.records === 1 ? '' : 's'}`}
          {step.fieldsReturned?.length ? ` · fields ${step.fieldsReturned.join(', ')}` : ''}
          {step.evidenceIds?.length ? ` · shown to you as ${step.evidenceIds.join(', ')}` : ''}
        </p>
      )}
    </div>
  );
}

function Transparency({ run }: { run: AgentRunDto }) {
  const [open, setOpen] = React.useState(false);
  const [expanded, setExpanded] = React.useState<Set<number>>(new Set());
  const toolSteps = run.steps.filter((s) => s.kind === 'TOOL');
  const ops = toolSteps.reduce((n, s) => n + (s.dataAccess?.length ?? 0), 0);
  const toggle = (i: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  return (
    <div className="border-t pt-2">
      <button onClick={() => setOpen((t) => !t)} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground" aria-expanded={open}>
        <Route className="size-3.5" /> How this answer was built · {toolSteps.length} tool call{toolSteps.length === 1 ? '' : 's'} · {ops} database operation{ops === 1 ? '' : 's'} · {run.usage.modelCalls} model call{run.usage.modelCalls === 1 ? '' : 's'}
        {run.usage.inputTokens + run.usage.outputTokens > 0 && ` · ${(run.usage.inputTokens + run.usage.outputTokens).toLocaleString('en-IN')} tokens`}
        {run.durationMs !== undefined && ` · ${(run.durationMs / 1000).toFixed(1)}s`}
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <ol className="mt-2 space-y-1.5 text-xs">
          {run.steps.map((st) => {
            const isTool = st.kind === 'TOOL';
            const isOpen = expanded.has(st.index);
            return (
              <li key={st.index}>
                <div className="grid grid-cols-[auto_1fr_auto] items-baseline gap-2">
                  <span className={cn('rounded px-1 font-mono text-[10px]', st.status === 'OK' ? 'bg-success/10 text-success' : st.status === 'REJECTED' ? 'bg-warning/15 text-warning' : 'bg-destructive/10 text-destructive')}>{st.status}</span>
                  <span className="min-w-0">
                    {st.kind === 'ROUTE' ? (
                      <>
                        <span className="font-medium">Understood as</span> · {SPECIALIST_LABELS[st.name as keyof typeof SPECIALIST_LABELS] ?? st.name} — <span className="text-muted-foreground">{st.summary}</span>
                      </>
                    ) : (
                      <>
                        <span className="font-medium">{st.node}</span> ·{' '}
                        {isTool ? (
                          <button className="font-mono text-primary hover:underline" onClick={() => toggle(st.index)} aria-expanded={isOpen}>
                            {st.name}
                          </button>
                        ) : (
                          <span className="font-mono">{st.kind === 'MODEL' ? 'model' : st.name}</span>
                        )}{' '}
                        — <span className="text-muted-foreground">{st.summary}</span>
                        {isTool && (st.dataAccess?.length ?? 0) > 0 && !isOpen && (
                          <button className="ml-1 text-[11px] text-primary hover:underline" onClick={() => toggle(st.index)}>
                            ({st.dataAccess!.length} queries)
                          </button>
                        )}
                      </>
                    )}
                  </span>
                  <span className="font-mono text-muted-foreground">{st.durationMs}ms</span>
                </div>
                {isTool && isOpen && <ToolStepDetail step={st} />}
              </li>
            );
          })}
          <li className="pt-1 text-muted-foreground">
            Provider: {run.provider}
            {run.modelId ? ` · ${run.modelId}` : ''}. Every query is filtered to your organisation and warehouse access server-side. Hidden model reasoning is not stored or shown — only actions, queries and evidence.
          </li>
        </ol>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------- run card

const STATUS: Record<AgentRunDto['status'], { icon: LucideIcon; label: string; tone: 'primary' | 'success' | 'warning' | 'danger' | 'neutral' }> = {
  QUEUED: { icon: CircleDashed, label: 'Queued', tone: 'neutral' },
  RUNNING: { icon: Loader2, label: 'Working', tone: 'primary' },
  SUCCEEDED: { icon: CheckCircle2, label: 'Answered', tone: 'success' },
  NEEDS_CLARIFICATION: { icon: AlertTriangle, label: 'Needs clarification', tone: 'warning' },
  FAILED: { icon: XCircle, label: 'Failed', tone: 'danger' },
  TIMED_OUT: { icon: Timer, label: 'Timed out', tone: 'danger' },
};

export function RunCard({ run }: { run: AgentRunDto }) {
  const s = STATUS[run.status];
  const working = run.status === 'QUEUED' || run.status === 'RUNNING';
  const orb = orbStateForRun(run);
  const lastTool = [...run.steps].reverse().find((st) => st.kind === 'TOOL');
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm text-primary-foreground">{run.prompt}</div>
      </div>
      <div className="flex gap-3">
        <ThinkingOrb state={orb} size={34} className="mt-0.5" />
        <div className="min-w-0 flex-1 space-y-3 rounded-2xl rounded-tl-md bg-card p-4 shadow-card">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Pill tone={s.tone} icon={s.icon} className={working ? '[&_svg]:animate-spin' : ''}>
              {s.label}
            </Pill>
            {run.intent && <Pill tone="info">{run.specialist ?? SPECIALIST_LABELS[run.intent]}</Pill>}
            {run.answer?.generatedFrom === 'EVIDENCE' && (
              <Pill tone="info" icon={Database}>
                Answer assembled from evidence
              </Pill>
            )}
            {run.answer && (run.groundingIssues.length === 0 ? <Pill tone="success" icon={ShieldCheck}>Figures verified against evidence</Pill> : <Pill tone="warning" icon={ShieldX}>{run.groundingIssues.length} unverified item(s) removed</Pill>)}
            <span className="text-muted-foreground">{dateTime(run.createdAt)}</span>
          </div>

          {working && (
            <div className="flex items-center gap-2.5 rounded-xl bg-foreground/[0.035] px-3 py-2.5" aria-live="polite">
              <ThinkingOrb state={orb} size={20} />
              <span className="bg-[linear-gradient(90deg,var(--muted-foreground)_0%,var(--foreground)_50%,var(--muted-foreground)_100%)] bg-[length:200%_100%] bg-clip-text text-[13px] font-medium text-transparent [animation:shimmer_2.2s_linear_infinite]">
                {ORB_LABEL[orb]}…
              </span>
              {lastTool && <span className="truncate font-mono text-[11.5px] text-muted-foreground">{lastTool.name}</span>}
              <span className="ml-auto text-[11.5px] text-muted-foreground tabular-nums">
                {run.usage.toolCalls} tool{run.usage.toolCalls === 1 ? '' : 's'} · {run.usage.modelCalls} model call{run.usage.modelCalls === 1 ? '' : 's'}
              </span>
            </div>
          )}

          {(run.status === 'FAILED' || run.status === 'TIMED_OUT') && (
            <Callout tone="danger" title={run.failureCode?.startsWith('AI_') ? 'AI provider unavailable' : 'The run did not complete'}>
              {run.failureMessage}
              <span className="mt-2 flex flex-wrap gap-2">
                <Link className="text-primary hover:underline" href="/intelligence"><Radar className="mr-1 inline size-3.5" />Shortage radar</Link>
                <Link className="text-primary hover:underline" href="/intelligence/rebalance"><GitCompareArrows className="mr-1 inline size-3.5" />Rebalancer</Link>
                <Link className="text-primary hover:underline" href="/intelligence/simulate"><FlaskConical className="mr-1 inline size-3.5" />What-if</Link>
                <Link className="text-primary hover:underline" href="/traceability"><FileSearch className="mr-1 inline size-3.5" />Traceability</Link>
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

          {(run.actionIds ?? []).map((a) => {
            const ev = run.evidence.find((e) => e.kind === 'ACTION' && (e.data as { id?: string }).id === a);
            return (
              <div key={a} id={ev ? `ev-${ev.id}` : undefined} className="scroll-mt-24">
                <ActionCard id={a} />
              </div>
            );
          })}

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

          {run.evidence.filter((e) => e.kind !== 'ACTION').length > 0 && (
            <div>
              <h4 className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Evidence from Veyra ({run.evidence.filter((e) => e.kind !== 'ACTION').length})</h4>
              <div className="grid gap-2 lg:grid-cols-2">
                {run.evidence
                  .filter((e) => e.kind !== 'ACTION')
                  .map((e) => (
                    <EvidenceCard key={e.id} ev={e} />
                  ))}
              </div>
            </div>
          )}

          {run.steps.length > 0 && <Transparency run={run} />}
        </div>
      </div>
    </div>
  );
}

'use client';

import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, Bot, KeyRound, Pencil, Plus, RotateCcw, Save, SlidersHorizontal, Waypoints } from 'lucide-react';
import { HANDLING_CAPABILITIES, type OperationalPolicy, type RouteDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { dateTime, relativeTime, titleCase } from '@/lib/utils';
import { usePolicy, useRoutes } from '@/lib/queries';
import { Field, PageHeader, Section } from '@/components/app/page';
import { Callout, Code, LoadingRows, Money, Pill } from '@/components/app/display';
import { DataTable } from '@/components/app/data-table';
import { WarehouseSelect } from '@/components/app/pickers';
import { Button } from '@/components/ui/button';
import { Checkbox, Input, Switch, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/primitives';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/overlays';
import { useAuth } from '@/components/app/auth';

type NumField = { key: keyof OperationalPolicy; label: string; hint: string; unit?: string; scale?: number };
const FIELDS: NumField[] = [
  { key: 'projectionHorizonHours', label: 'Projection horizon', hint: 'Confirmed inbound within this window counts toward projected stock', unit: 'h' },
  { key: 'excessMultiplierBp', label: 'Excess threshold', hint: 'Available above target × this multiple is flagged as excess', unit: '× target', scale: 10_000 },
  { key: 'donorFloorOfTargetBp', label: 'Donor floor', hint: 'Donors keep at least max(safety, target × this %)', unit: '% of target', scale: 100 },
  { key: 'proposalTtlMinutes', label: 'Proposal expiry', hint: 'Unconfirmed proposals expire after this', unit: 'min' },
  { key: 'planTtlMinutes', label: 'Plan expiry', hint: 'Plans older than this cannot become proposals', unit: 'min' },
  { key: 'overdueGraceHours', label: 'Overdue grace', hint: 'Hours after needed-by before a transfer is overdue', unit: 'h' },
  { key: 'discrepancyEscalationHours', label: 'Discrepancy escalation', hint: 'Unresolved discrepancies older than this raise an alert', unit: 'h' },
  { key: 'priorityApprovalSlaHours', label: 'Priority approval SLA', hint: 'High/critical requests waiting longer raise an alert', unit: 'h' },
  { key: 'balancedLeadTimeWeightPaise', label: 'Balanced lead-time weight', hint: 'Paise per unit per hour added by the BALANCED objective', unit: 'paise' },
];

function PolicyTab() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const policy = usePolicy();
  const history = useQuery({ queryKey: ['policy', 'history'], queryFn: () => api<{ version: number; changeNote?: string; updatedAt: string; updatedBy?: { name: string } }[]>('/policy/history') });
  const [edits, setDraft] = React.useState<OperationalPolicy | null>(null);
  const draft = edits ?? policy.data?.policy ?? null;
  const [note, setNote] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api('/policy', { method: 'PUT', body: { policy: draft, expectedVersion: policy.data!.version, changeNote: note } }),
    onSuccess: () => {
      toast.success('Policy updated', { description: 'The radar re-evaluates alerts under the new policy.' });
      setNote('');
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ['policy'] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  if (!draft || !policy.data) return <LoadingRows />;
  const setNum = (f: NumField, raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    setDraft({ ...draft, [f.key]: Math.round(n * (f.scale ?? 1)) });
  };
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Section title={`Operational policy · v${policy.data.version}`} description={`Last changed ${relativeTime(policy.data.updatedAt)}${policy.data.updatedBy ? ` by ${policy.data.updatedBy.name}` : ''}. Proposals record the version they were planned under.`} className="xl:col-span-2">
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} htmlFor={`p-${f.key}`} hint={f.hint}>
              <div className="relative">
                <Input id={`p-${f.key}`} inputMode="decimal" disabled={!can.admin} defaultValue={String((draft[f.key] as number) / (f.scale ?? 1))} onChange={(e) => setNum(f, e.target.value)} className="pr-24 font-mono" />
                {f.unit && <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-muted-foreground">{f.unit}</span>}
              </div>
            </Field>
          ))}
          <div className="rounded-lg border p-3 sm:col-span-2">
            <div className="mb-3 flex items-center justify-between">
              <span className="flex items-center gap-2 text-sm font-medium"><Bot className="size-4" /> AI copilot</span>
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={draft.ai.enabled} disabled={!can.admin} onCheckedChange={(v) => setDraft({ ...draft, ai: { ...draft.ai, enabled: v } })} /> Enabled
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              {(
                [
                  ['dailyTokenBudget', 'Daily token budget'],
                  ['maxModelCalls', 'Model calls / run'],
                  ['maxToolCalls', 'Tool calls / run'],
                  ['runTimeoutSeconds', 'Run timeout (s)'],
                ] as const
              ).map(([k, label]) => (
                <Field key={k} label={label} htmlFor={`ai-${k}`}>
                  <Input id={`ai-${k}`} inputMode="numeric" disabled={!can.admin} defaultValue={String(draft.ai[k])} onChange={(e) => setDraft({ ...draft, ai: { ...draft.ai, [k]: Number(e.target.value) || 0 } })} className="font-mono" />
                </Field>
              ))}
            </div>
          </div>
        </div>
        {can.admin && (
          <div className="flex flex-col gap-2 border-t p-4 sm:flex-row sm:items-end">
            <Field label="Change note" htmlFor="p-note" className="flex-1">
              <Input id="p-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why is this changing?" />
            </Field>
            <Button onClick={() => { setError(null); save.mutate(); }} loading={save.isPending} disabled={note.trim().length < 3}>
              <Save /> Save as v{policy.data.version + 1}
            </Button>
          </div>
        )}
        {error && <Callout tone="danger" className="m-4 mt-0">{error}</Callout>}
      </Section>
      <Section title="Version history">
        <ol className="divide-y">
          {(history.data ?? []).map((h) => (
            <li key={h.version} className="px-4 py-2.5 text-sm">
              <div className="flex justify-between"><span className="font-mono font-medium">v{h.version}</span><span className="text-xs text-muted-foreground">{dateTime(h.updatedAt)}</span></div>
              <p className="text-xs text-muted-foreground">{h.changeNote}{h.updatedBy ? ` — ${h.updatedBy.name}` : ''}</p>
            </li>
          ))}
          {history.data?.length === 0 && <li className="px-4 py-4 text-sm text-muted-foreground">Default policy (v1)</li>}
        </ol>
      </Section>
    </div>
  );
}

function RouteDialog({ route, onClose }: { route: RouteDto | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const isNew = route === 'new';
  const [source, setSource] = React.useState<string | undefined>(isNew ? undefined : route.source.id);
  const [destination, setDestination] = React.useState<string | undefined>(isNew ? undefined : route.destination.id);
  const [cost, setCost] = React.useState(isNew ? '' : String(route.costPerUnitPaise / 100));
  const [lead, setLead] = React.useState(isNew ? '' : String(route.leadTimeHours));
  const [caps, setCaps] = React.useState<string[]>(isNew ? [] : route.capabilities);
  const [active, setActive] = React.useState(isNew ? true : route.active);
  const [error, setError] = React.useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => {
      const c = Number(cost);
      const l = Number(lead);
      if (!source || !destination) throw new Error('Choose both warehouses');
      if (!Number.isFinite(c) || c < 0) throw new Error('Cost must be a positive number of rupees');
      if (!Number.isInteger(l) || l < 1) throw new Error('Lead time must be a whole number of hours');
      return api('/routes', { method: 'PUT', body: { sourceWarehouseId: source, destinationWarehouseId: destination, costPerUnitPaise: Math.round(c * 100), leadTimeHours: l, capabilities: caps, active } });
    },
    onSuccess: () => {
      toast.success('Route saved');
      void qc.invalidateQueries({ queryKey: ['routes'] });
      void qc.invalidateQueries({ queryKey: ['network'] });
      onClose();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isNew ? 'New route assumption' : `${route.source.code} → ${route.destination.code}`}</DialogTitle>
          <DialogDescription>Planning assumptions used by the optimiser and simulator — not carrier quotations.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From" htmlFor="rt-s"><WarehouseSelect id="rt-s" value={source} onChange={setSource} disabled={!isNew} /></Field>
          <Field label="To" htmlFor="rt-d"><WarehouseSelect id="rt-d" value={destination} onChange={setDestination} disabled={!isNew} filter={(w) => w.id !== source} /></Field>
          <Field label="Cost per unit (₹)" htmlFor="rt-c"><Input id="rt-c" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} className="font-mono" /></Field>
          <Field label="Lead time (hours)" htmlFor="rt-l"><Input id="rt-l" inputMode="numeric" value={lead} onChange={(e) => setLead(e.target.value)} className="font-mono" /></Field>
          <fieldset className="sm:col-span-2">
            <legend className="mb-2 text-[13px] font-medium">Rated for</legend>
            <div className="flex flex-wrap gap-4">
              {HANDLING_CAPABILITIES.map((c) => (
                <label key={c} className="flex items-center gap-2 text-sm">
                  <Checkbox checked={caps.includes(c)} onCheckedChange={(on) => setCaps((s) => (on ? [...s, c] : s.filter((x) => x !== c)))} /> {titleCase(c)}
                </label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-center gap-2 text-sm"><Switch checked={active} onCheckedChange={setActive} /> Active</label>
        </div>
        {error && <Callout tone="danger">{error}</Callout>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => { setError(null); save.mutate(); }} loading={save.isPending}>Save route</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RoutesTab() {
  const { can } = useAuth();
  const routes = useRoutes();
  const [editing, setEditing] = React.useState<RouteDto | 'new' | null>(null);
  return (
    <Section title="Route assumptions" description="Cost per unit and lead time per lane, used to rank donors and estimate ETAs." actions={can.admin && <Button size="sm" onClick={() => setEditing('new')}><Plus /> Add route</Button>}>
      <DataTable
        rows={routes.data}
        loading={routes.isLoading}
        rowKey={(r) => r.id}
        columns={[
          { key: 'l', header: 'Lane', sortValue: (r) => `${r.source.code}${r.destination.code}`, cell: (r) => <span><Code>{r.source.code}</Code> → <Code>{r.destination.code}</Code></span> },
          { key: 'c', header: 'Cost / unit', align: 'right', sortValue: (r) => r.costPerUnitPaise, cell: (r) => <Money paise={r.costPerUnitPaise} /> },
          { key: 't', header: 'Lead time', align: 'right', sortValue: (r) => r.leadTimeHours, cell: (r) => <span className="font-mono">{r.leadTimeHours}h</span> },
          { key: 'cap', header: 'Rated for', hideBelow: 'md', cell: (r) => <span className="text-xs">{r.capabilities.length ? r.capabilities.map(titleCase).join(', ') : 'Standard'}</span> },
          { key: 'a', header: 'Status', cell: (r) => <Pill tone={r.active ? 'success' : 'neutral'}>{r.active ? 'Active' : 'Inactive'}</Pill> },
          { key: 'e', header: <span className="sr-only">Edit</span>, align: 'right', cell: (r) => can.admin && <Button variant="ghost" size="icon-sm" onClick={() => setEditing(r)} aria-label={`Edit ${r.source.code} to ${r.destination.code}`}><Pencil /></Button> },
        ]}
      />
      {editing && <RouteDialog route={editing} onClose={() => setEditing(null)} />}
    </Section>
  );
}

interface EventsHealth {
  counts: Record<string, number>;
  oldestPendingAgeSeconds: number;
  recentDead: { eventId: string; type: string; attempts: number; lastError: string | null; occurredAt: string }[];
  liveConnections: number;
}
interface AiStatus {
  provider: string;
  modelId: string | null;
  region: string | null;
  lastSuccessAt: string | null;
  lastError: { code: string; message: string; at: string } | null;
  tools: string[];
  enabledByPolicy: boolean;
}

function SystemTab() {
  const { can, user, features } = useAuth();
  const qc = useQueryClient();
  const events = useQuery({ queryKey: ['system', 'events'], queryFn: () => api<EventsHealth>('/system/events'), enabled: can.admin || user.role === 'AUDITOR', refetchInterval: 10_000 });
  const ai = useQuery({ queryKey: ['system', 'ai'], queryFn: () => api<AiStatus>('/ai/status') });
  const replay = useMutation({
    mutationFn: () => api<{ replayed: number }>('/system/events/replay', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      toast.success(`${r.replayed} event(s) queued for replay`);
      void qc.invalidateQueries({ queryKey: ['system'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const check = useMutation({
    mutationFn: () => api<AiStatus>('/ai/status/check', { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['system', 'ai'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Section title="Event delivery" description={`Transactional outbox → worker (${features.eventDelivery === 'sqs' ? 'Amazon SQS + DLQ' : 'local in-process delivery'})`} actions={can.admin && (events.data?.counts.DEAD ?? 0) > 0 && <Button size="sm" variant="outline" onClick={() => replay.mutate()} loading={replay.isPending}><RotateCcw /> Replay dead letters</Button>}>
        {!events.data ? (
          can.admin || user.role === 'AUDITOR' ? <LoadingRows rows={3} /> : <p className="p-4 text-sm text-muted-foreground">Visible to admins and auditors.</p>
        ) : (
          <div className="p-4">
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(['PENDING', 'PUBLISHED', 'PROCESSED', 'DEAD'] as const).map((k) => (
                <div key={k} className="rounded-lg border px-3 py-2">
                  <dt className="text-xs text-muted-foreground">{titleCase(k)}</dt>
                  <dd className={`font-mono text-lg font-semibold ${k === 'DEAD' && events.data!.counts[k] ? 'text-destructive' : ''}`}>{events.data!.counts[k] ?? 0}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">Oldest pending event: {events.data.oldestPendingAgeSeconds ? `${events.data.oldestPendingAgeSeconds}s` : 'none'} · live browser connections: {events.data.liveConnections}</p>
            {events.data.recentDead.length > 0 && (
              <ul className="mt-3 space-y-1 text-xs">
                {events.data.recentDead.map((d) => (
                  <li key={d.eventId} className="rounded border px-2 py-1.5"><span className="font-mono">{d.type}</span> · {d.attempts} attempts · {d.lastError}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Section>
      <Section title="AI provider" actions={can.admin && <Button size="sm" variant="outline" onClick={() => check.mutate()} loading={check.isPending}><Activity /> Live health check</Button>}>
        {!ai.data ? (
          <LoadingRows rows={3} />
        ) : (
          <div className="space-y-3 p-4 text-sm">
            <div className="flex flex-wrap gap-2">
              <Pill tone={ai.data.provider === 'disabled' ? 'neutral' : 'primary'}>{ai.data.provider === 'bedrock' ? 'Amazon Bedrock (Converse API)' : ai.data.provider === 'ollama' ? 'Ollama — local development model' : ai.data.provider === 'groq' ? 'Groq (OpenAI-compatible API)' : 'Disabled'}</Pill>
              <Pill tone={ai.data.enabledByPolicy ? 'success' : 'neutral'}>{ai.data.enabledByPolicy ? 'Enabled by policy' : 'Disabled by policy'}</Pill>
            </div>
            <p>Model <Code>{ai.data.modelId ?? '—'}</Code> · region <Code>{ai.data.region ?? '—'}</Code></p>
            <p className="text-xs text-muted-foreground">Last successful inference: {ai.data.lastSuccessAt ? dateTime(ai.data.lastSuccessAt) : 'none observed by this API instance'}</p>
            {ai.data.lastError && <Callout tone="warning" title={ai.data.lastError.code}>{ai.data.lastError.message} ({relativeTime(ai.data.lastError.at)})</Callout>}
            <div>
              <p className="mb-1 text-xs font-medium text-muted-foreground">Allowlisted tools ({ai.data.tools.length})</p>
              <div className="flex flex-wrap gap-1">{ai.data.tools.map((t) => <span key={t} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{t}</span>)}</div>
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}

function AccountTab() {
  const [current, setCurrent] = React.useState('');
  const [next, setNext] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const change = useMutation({
    mutationFn: () => api('/auth/password', { method: 'POST', body: { currentPassword: current, newPassword: next } }),
    onSuccess: () => {
      toast.success('Password changed; other sessions were signed out');
      setCurrent('');
      setNext('');
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Section title="Change password" className="max-w-lg">
      <div className="grid gap-3 p-4">
        <Field label="Current password" htmlFor="pw-c"><Input id="pw-c" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
        <Field label="New password" htmlFor="pw-n" hint="12+ characters with upper, lower case and a digit"><Input id="pw-n" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        {error && <Callout tone="danger">{error}</Callout>}
        <Button className="justify-self-start" onClick={() => { setError(null); change.mutate(); }} loading={change.isPending} disabled={!current || next.length < 12}>
          <KeyRound /> Update password
        </Button>
      </div>
    </Section>
  );
}

export default function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" description="Operational policy, planning assumptions, platform health and your account." />
      <Tabs defaultValue="policy">
        <TabsList className="mb-4">
          <TabsTrigger value="policy"><SlidersHorizontal className="size-3.5" /> Policy</TabsTrigger>
          <TabsTrigger value="routes"><Waypoints className="size-3.5" /> Routes</TabsTrigger>
          <TabsTrigger value="system"><Activity className="size-3.5" /> System</TabsTrigger>
          <TabsTrigger value="account"><KeyRound className="size-3.5" /> Account</TabsTrigger>
        </TabsList>
        <TabsContent value="policy"><PolicyTab /></TabsContent>
        <TabsContent value="routes"><RoutesTab /></TabsContent>
        <TabsContent value="system"><SystemTab /></TabsContent>
        <TabsContent value="account"><AccountTab /></TabsContent>
      </Tabs>
    </>
  );
}

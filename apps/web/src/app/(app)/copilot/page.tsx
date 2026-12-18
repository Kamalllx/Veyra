'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Bot, Inbox, MessageSquarePlus, ShieldCheck, Sparkles } from 'lucide-react';
import type { ActionDraftDto, AgentRunDto, AgentRunSummaryDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { cn, relativeTime } from '@/lib/utils';
import { PageHeader } from '@/components/app/page';
import { Callout, Pill } from '@/components/app/display';
import { ActionCard, RunCard } from '@/components/app/copilot-run';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/primitives';
import { useAuth } from '@/components/app/auth';

const SUGGESTIONS: { group: string; prompts: string[] }[] = [
  {
    group: 'Do something (you approve)',
    prompts: [
      'Raise a transfer request for 150 BRG-6205 from Bengaluru to Pune, high priority, to restore safety stock.',
      'Report 4 damaged BRG-6205 bearings at Pune — cartons crushed during unloading.',
      'Reject the oldest pending transfer request into Pune because the demand was cancelled.',
    ],
  },
  {
    group: 'Trace & query',
    prompts: [
      'Trace BRG-6205 across the network: where did the stock at Pune come from and who handled it?',
      'How many transfers did each warehouse send in the last 30 days?',
      'List every damage write-off posted in the last 60 days with who posted it.',
    ],
  },
  {
    group: 'Investigate & plan',
    prompts: [
      'Which warehouses are at risk of running out of industrial bearings?',
      'Find the most suitable warehouse to replenish Pune with BRG-6205.',
      'Which transfers have unresolved receipt discrepancies?',
      'Give me a briefing on what needs attention today.',
    ],
  },
];

function ApprovalsPanel() {
  const inbox = useQuery({
    queryKey: ['ai-actions', 'inbox'],
    queryFn: () => api<{ items: ActionDraftDto[] }>('/ai/actions', { query: { box: 'inbox' } }).then((r) => r.items),
    refetchInterval: 15_000,
  });
  const mine = useQuery({
    queryKey: ['ai-actions', 'mine'],
    queryFn: () => api<{ items: ActionDraftDto[] }>('/ai/actions', { query: { box: 'mine' } }).then((r) => r.items.filter((a) => a.approval.mode === 'ESCALATED')),
    refetchInterval: 15_000,
  });
  const decided = useQuery({
    queryKey: ['ai-actions', 'decided'],
    queryFn: () => api<{ items: ActionDraftDto[] }>('/ai/actions', { query: { box: 'inbox', state: 'DECIDED', limit: 5 } }).then((r) => r.items),
    refetchInterval: 30_000,
  });
  const waiting = inbox.data ?? [];
  const sent = mine.data ?? [];
  const recent = decided.data ?? [];
  return (
    <div className="space-y-3">
      <section aria-label="Awaiting your approval">
        <h3 className="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          <Inbox className="size-3.5" /> Awaiting your approval ({waiting.length})
        </h3>
        {waiting.length === 0 ? <p className="px-1 text-xs text-muted-foreground">Nothing to approve. Copilot drafts that need your authority appear here.</p> : <div className="space-y-2">{waiting.map((a) => <ActionCard key={a.id} id={a.id} />)}</div>}
      </section>
      {recent.length > 0 && (
        <section aria-label="Recently decided">
          <h3 className="mb-1.5 px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Recently decided ({recent.length})</h3>
          <div className="space-y-2">{recent.map((a) => <ActionCard key={a.id} id={a.id} />)}</div>
        </section>
      )}
      {sent.length > 0 && (
        <section aria-label="Sent for approval">
          <h3 className="mb-1.5 px-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Sent for approval ({sent.length})</h3>
          <div className="space-y-2">{sent.map((a) => <ActionCard key={a.id} id={a.id} />)}</div>
        </section>
      )}
    </div>
  );
}

function RunLoader({ id }: { id: string }) {
  const { data } = useQuery({
    queryKey: ['ai-run', id],
    queryFn: () => api<AgentRunDto>(`/ai/runs/${id}`),
    refetchInterval: (q) => (q.state.data && ['QUEUED', 'RUNNING'].includes(q.state.data.status) ? 1000 : false),
  });
  if (!data) return <div className="h-24 animate-pulse rounded-2xl bg-muted" />;
  return <RunCard run={data} />;
}

function CopilotInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const qc = useQueryClient();
  const { features, can } = useAuth();
  const [prompt, setPrompt] = React.useState(params.get('prompt') ?? '');
  const [error, setError] = React.useState<string | null>(null);
  const runParam = params.get('run');
  const actionParam = params.get('action');
  const [tab, setTab] = React.useState<'chats' | 'approvals'>(actionParam ? 'approvals' : 'chats');
  const inboxCount = useQuery({
    queryKey: ['ai-actions', 'inbox'],
    queryFn: () => api<{ items: ActionDraftDto[] }>('/ai/actions', { query: { box: 'inbox' } }).then((r) => r.items),
    refetchInterval: 15_000,
  }).data?.length;
  const context = Object.fromEntries(['alertId', 'transferId', 'materialId', 'warehouseId'].map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v));
  const history = useQuery({ queryKey: ['ai-runs'], queryFn: () => api<{ items: AgentRunSummaryDto[] }>('/ai/runs', { query: { limit: 40 } }).then((r) => r.items), refetchInterval: 10_000 });
  const linkedRun = useQuery({ queryKey: ['ai-run', runParam], queryFn: () => api<AgentRunDto>(`/ai/runs/${runParam}`), enabled: !!runParam });
  const [chosenThread, setThreadId] = React.useState<string | null | undefined>(undefined);
  const threadId = chosenThread !== undefined ? chosenThread : (linkedRun.data?.threadId ?? null);
  const thread = useQuery({
    queryKey: ['ai-runs', 'thread', threadId],
    queryFn: () => api<{ items: AgentRunSummaryDto[] }>('/ai/runs', { query: { threadId: threadId!, limit: 20 } }).then((r) => r.items),
    enabled: !!threadId,
  });
  const endRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [thread.data?.length]);

  const start = useMutation({
    mutationFn: (text: string) => api<AgentRunDto>('/ai/runs', { method: 'POST', body: { prompt: text, ...(threadId ? { threadId } : {}), context } }),
    onSuccess: (run) => {
      setPrompt('');
      setThreadId(run.threadId);
      qc.setQueryData(['ai-run', run.id], run);
      void qc.invalidateQueries({ queryKey: ['ai-runs'] });
      if (Object.keys(context).length || params.get('prompt')) router.replace(pathname);
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const send = (text = prompt) => {
    setError(null);
    if (text.trim().length < 3) return;
    start.mutate(text.trim());
  };

  const threads = React.useMemo(() => {
    const seen = new Map<string, AgentRunSummaryDto>();
    for (const r of history.data ?? []) if (!seen.has(r.threadId)) seen.set(r.threadId, r);
    return [...seen.values()];
  }, [history.data]);

  return (
    <>
      <PageHeader
        title="Operations Copilot"
        description="Ask about stock, shortages, traceability and stuck transfers — or ask it to do something. Answers are built from Veyra’s own data through scoped tools you can inspect query by query; any change becomes an approval card that runs only when an authorized person approves it."
        meta={
          <>
            <Pill tone={features.aiEnabled ? 'success' : 'neutral'} icon={Sparkles}>
              {features.aiEnabled ? `${features.aiProvider === 'ollama' ? 'Local model (Ollama)' : features.aiProvider === 'groq' ? 'Groq' : 'Amazon Bedrock'} · ${features.aiModelId}` : 'AI provider not configured'}
            </Pill>
            <Pill tone="neutral" icon={ShieldCheck}>Drafts actions · people approve</Pill>
          </>
        }
      />
      {!features.aiEnabled && (
        <Callout tone="warning" className="mb-4" title="AI is unavailable in this environment">
          The copilot needs Amazon Bedrock access (or a local Ollama model in development). Every deterministic capability — the shortage radar, rebalancer, what-if simulation and manual transfers — works without it.
        </Callout>
      )}
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <aside className="order-2 space-y-2 lg:order-1" aria-label="Conversations and approvals">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 text-xs font-medium" role="tablist">
            <button role="tab" aria-selected={tab === 'chats'} onClick={() => setTab('chats')} className={cn('rounded-md px-2 py-1.5', tab === 'chats' ? 'bg-background shadow-xs' : 'text-muted-foreground hover:text-foreground')}>
              Conversations
            </button>
            <button role="tab" aria-selected={tab === 'approvals'} onClick={() => setTab('approvals')} className={cn('flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5', tab === 'approvals' ? 'bg-background shadow-xs' : 'text-muted-foreground hover:text-foreground')}>
              Approvals
              {!!inboxCount && <span className="rounded-full bg-warning px-1.5 text-[10px] leading-4 font-semibold text-white">{inboxCount}</span>}
            </button>
          </div>
          {tab === 'approvals' ? (
            <div className="max-h-[75vh] overflow-y-auto pr-1">
              <ApprovalsPanel />
            </div>
          ) : (
          <>
          <Button variant="outline" className="w-full justify-start" onClick={() => { setThreadId(null); router.replace(pathname); }}>
            <MessageSquarePlus /> New conversation
          </Button>
          <div className="max-h-[70vh] space-y-1 overflow-y-auto">
            {threads.length === 0 && <p className="px-2 py-4 text-xs text-muted-foreground">Your runs will appear here.</p>}
            {threads.map((t) => (
              <button
                key={t.threadId}
                onClick={() => setThreadId(t.threadId)}
                className={cn('w-full rounded-lg px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40', threadId === t.threadId && 'bg-muted')}
              >
                <p className="line-clamp-2 text-[13px]">{t.prompt}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {relativeTime(t.createdAt)} · {t.status.toLowerCase().replace('_', ' ')}
                  {t.proposalCount ? ` · ${t.proposalCount} proposal` : ''}
                  {t.actionCount ? ` · ${t.actionCount} action${t.actionCount > 1 ? 's' : ''}` : ''}
                </p>
              </button>
            ))}
          </div>
          </>
          )}
        </aside>
        <div className="order-1 flex min-h-[60vh] flex-col rounded-xl border bg-background lg:order-2">
          <div className="flex-1 space-y-6 p-4 sm:p-6" aria-live="polite">
            {actionParam && (
              <div className="mx-auto max-w-2xl">
                <ActionCard id={actionParam} />
              </div>
            )}
            {!threadId ? (
              <div className="mx-auto max-w-2xl py-8 text-center">
                <div className="mx-auto mb-3 flex size-11 items-center justify-center app-icon rounded-full bg-[linear-gradient(135deg,#5e7bff_0%,#a855f7_55%,#ec4899_100%)] text-white">
                  <Bot className="size-5" />
                </div>
                <h2 className="text-lg font-semibold">How can I help with operations?</h2>
                <p className="mt-1 text-sm text-muted-foreground">I investigate with tools scoped to your access and show every query I run. When you ask me to do something — raise a transfer, report damage, record a receipt — I draft it with an impact preview and route it to whoever is allowed to approve it. Nothing changes until a person approves.</p>
                <div className="mt-6 space-y-4 text-left">
                  {SUGGESTIONS.map((g) => (
                    <div key={g.group}>
                      <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{g.group}</h3>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {g.prompts.map((s) => (
                          <button key={s} onClick={() => setPrompt(s)} className="rounded-lg border bg-card px-3 py-2.5 text-[13px] outline-none hover:border-primary/40 hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring/40">
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              (thread.data ?? []).map((r) => <RunLoader key={r.id} id={r.id} />)
            )}
            <div ref={endRef} />
          </div>
          <div className="sticky bottom-0 border-t bg-background/95 p-3 backdrop-blur">
            {Object.keys(context).length > 0 && <p className="mb-2 text-xs text-muted-foreground">Context attached from the page you came from: {Object.keys(context).map((k) => k.replace('Id', '')).join(', ')}</p>}
            {error && <Callout tone="danger" className="mb-2">{error}</Callout>}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
              className="flex items-end gap-2"
            >
              <Textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder={can.write ? 'Ask a question, or ask me to raise a transfer, report damage, record a receipt…' : 'Auditors cannot run the copilot'}
                rows={2}
                maxLength={2000}
                disabled={!can.write}
                aria-label="Message the Operations Copilot"
                className="min-h-12 resize-none"
              />
              <Button type="submit" size="icon" loading={start.isPending} disabled={!can.write || prompt.trim().length < 3} aria-label="Send">
                {!start.isPending && <ArrowUp />}
              </Button>
            </form>
          </div>
        </div>
      </div>
    </>
  );
}

export default function CopilotPage() {
  return (
    <Suspense>
      <CopilotInner />
    </Suspense>
  );
}

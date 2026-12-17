'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Bot, MessageSquarePlus, ShieldCheck, Sparkles } from 'lucide-react';
import type { AgentRunDto, AgentRunSummaryDto } from '@veyra/contracts';
import { api, errorMessage } from '@/lib/api';
import { cn, relativeTime } from '@/lib/utils';
import { PageHeader } from '@/components/app/page';
import { Callout, Pill } from '@/components/app/display';
import { RunCard } from '@/components/app/copilot-run';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/primitives';
import { useAuth } from '@/components/app/auth';

const SUGGESTIONS = [
  'Which warehouses are at risk of running out of industrial bearings?',
  'Find the most suitable warehouse to replenish Pune with BRG-6205.',
  'Compare the cheapest and fastest feasible replenishment options for BRG-6205 at Pune.',
  'Show the impact of transferring 200 BRG-6205 from Bengaluru to Pune before I approve it.',
  'Which transfers have unresolved receipt discrepancies?',
  'Give me a briefing on what needs attention today.',
];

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
        description="Ask about stock, shortages, replenishment and stuck transfers. Answers are built from Veyra’s own data through scoped tools; figures come from deterministic services, and any action becomes a proposal you confirm."
        meta={
          <>
            <Pill tone={features.aiEnabled ? 'success' : 'neutral'} icon={Sparkles}>
              {features.aiEnabled ? `Amazon Bedrock · ${features.aiModelId}` : 'AI provider not configured'}
            </Pill>
            <Pill tone="neutral" icon={ShieldCheck}>Read-only tools + human-confirmed proposals</Pill>
          </>
        }
      />
      {!features.aiEnabled && (
        <Callout tone="warning" className="mb-4" title="AI is unavailable in this environment">
          The copilot needs Amazon Bedrock access. Every deterministic capability — the shortage radar, rebalancer, what-if simulation and manual transfers — works without it.
        </Callout>
      )}
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <aside className="order-2 space-y-2 lg:order-1" aria-label="Conversation history">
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
                </p>
              </button>
            ))}
          </div>
        </aside>
        <div className="order-1 flex min-h-[60vh] flex-col rounded-xl border bg-background lg:order-2">
          <div className="flex-1 space-y-6 p-4 sm:p-6" aria-live="polite">
            {!threadId ? (
              <div className="mx-auto max-w-2xl py-8 text-center">
                <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full bg-sidebar text-sidebar-primary">
                  <Bot className="size-5" />
                </div>
                <h2 className="text-lg font-semibold">How can I help with operations?</h2>
                <p className="mt-1 text-sm text-muted-foreground">I investigate with read-only tools scoped to your access, run the optimiser and simulations, and prepare proposals. I can’t approve, dispatch, receive or complete transfers.</p>
                <div className="mt-6 grid gap-2 text-left sm:grid-cols-2">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} onClick={() => setPrompt(s)} className="rounded-lg border bg-card px-3 py-2.5 text-[13px] outline-none hover:border-primary/40 hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring/40">
                      {s}
                    </button>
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
                placeholder={can.write ? 'Ask about stock, shortages, replenishment or a transfer…' : 'Auditors cannot run the copilot'}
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

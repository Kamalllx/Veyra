import * as React from 'react';
import type { AgentRunDto } from '@veyra/contracts';
import { cn } from '@/lib/utils';

/**
 * Thinking orb: a glossy sphere of blurred colour fields whose palette and tempo encode what the
 * copilot is doing. Pure CSS (transform/opacity/filter on composited layers), no dependencies;
 * motion stops under prefers-reduced-motion and the state is always also given as text.
 */
export type OrbState = 'breathing' | 'connecting' | 'searching' | 'solving' | 'composing' | 'resting';

const PALETTE: Record<OrbState, [string, string, string]> = {
  breathing: ['#4f8bff', '#8b5cf6', '#ec4899'],
  connecting: ['#0ea5e9', '#4f46e5', '#22d3ee'],
  searching: ['#14b8a6', '#2563eb', '#34d399'],
  solving: ['#f59e0b', '#ea580c', '#ec4899'],
  composing: ['#9333ea', '#db2777', '#6366f1'],
  resting: ['#3b82f6', '#8b5cf6', '#f472b6'],
};

/** Base cycle in seconds; lower is busier. */
const TEMPO: Record<OrbState, number> = { breathing: 7, connecting: 3.2, searching: 2.2, solving: 2.8, composing: 3.6, resting: 14 };

export const ORB_LABEL: Record<OrbState, string> = {
  breathing: 'Ready',
  connecting: 'Understanding your request',
  searching: 'Searching Veyra',
  solving: 'Running the optimiser',
  composing: 'Composing the answer',
  resting: 'Done',
};

export function ThinkingOrb({ state = 'breathing', size = 32, className, label }: { state?: OrbState; size?: number; className?: string; label?: string }) {
  const [a, b, c] = PALETTE[state];
  const style = { width: size, height: size, '--orb-a': a, '--orb-b': b, '--orb-c': c, '--orb-dur': `${TEMPO[state]}s`, '--orb-size': `${size}px` } as React.CSSProperties;
  return (
    <span role="img" aria-label={label ?? ORB_LABEL[state]} data-state={state} className={cn('thinking-orb', className)} style={style}>
      <span className="orb-field" />
      <span className="orb-blob orb-blob-1" />
      <span className="orb-blob orb-blob-2" />
      <span className="orb-blob orb-blob-3" />
      <span className="orb-gloss" />
    </span>
  );
}

const SOLVING_TOOLS = /simulate|compare|rebalance|prepare_transfer_proposal/;

/** Maps a copilot run's latest step to an orb state. */
export function orbStateForRun(run: Pick<AgentRunDto, 'status' | 'steps'>): OrbState {
  if (run.status === 'QUEUED') return 'connecting';
  if (run.status !== 'RUNNING') return 'resting';
  const last = run.steps[run.steps.length - 1];
  if (!last || last.node === 'supervisor' || last.kind === 'ROUTE') return 'connecting';
  if (last.node === 'presenter' || last.node === 'validator' || last.name === 'present_findings') return 'composing';
  if (last.kind === 'TOOL') return SOLVING_TOOLS.test(last.name) ? 'solving' : 'searching';
  // A model step just finished: the next thing is either another tool or the answer.
  return run.steps.some((s) => s.kind === 'TOOL') ? 'composing' : 'searching';
}

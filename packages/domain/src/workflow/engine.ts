/**
 * A small, generic, configuration-driven finite state machine definition.
 *
 * Definitions are data (states, transitions, actor relations, declared effects). Execution is
 * performed by compiled, allowlisted command handlers on the server that look up the transition
 * for (action, currentState) — clients can never submit arbitrary target states.
 */

export interface TransitionDefinition<S extends string, A extends string, R extends string, E extends string> {
  action: A;
  from: readonly S[];
  /** Possible destination states. Multi-target transitions (e.g. receive) are resolved by the handler. */
  to: readonly S[];
  actors: readonly R[];
  /** Fine-grained option restrictions, e.g. only ADMIN may accept a variance. */
  optionActors?: Readonly<Record<string, readonly R[]>>;
  requiredFields: readonly string[];
  preconditions: readonly string[];
  stockEffect: 'NONE' | 'RESERVE' | 'RELEASE' | 'RECONCILE';
  stockEffectDescription: string;
  events: readonly E[];
  label: string;
  description: string;
  tone: 'primary' | 'neutral' | 'danger';
  requiresReason: boolean;
}

export interface WorkflowDefinition<S extends string, A extends string, R extends string, E extends string> {
  id: string;
  version: number;
  initial: S;
  states: readonly S[];
  terminal: readonly S[];
  transitions: readonly TransitionDefinition<S, A, R, E>[];
}

export function findTransition<S extends string, A extends string, R extends string, E extends string>(
  def: WorkflowDefinition<S, A, R, E>,
  action: A,
  from: S,
): TransitionDefinition<S, A, R, E> | undefined {
  return def.transitions.find((t) => t.action === action && t.from.includes(from));
}

export function allowedTransitions<S extends string, A extends string, R extends string, E extends string>(
  def: WorkflowDefinition<S, A, R, E>,
  from: S,
  relations: ReadonlySet<R>,
): TransitionDefinition<S, A, R, E>[] {
  return def.transitions.filter(
    (t) => t.from.includes(from) && t.actors.some((r) => relations.has(r)),
  );
}

/** Structural validation used by unit tests and at module load. */
export function validateWorkflow<S extends string, A extends string, R extends string, E extends string>(
  def: WorkflowDefinition<S, A, R, E>,
): string[] {
  const problems: string[] = [];
  const states = new Set(def.states);
  if (!states.has(def.initial)) problems.push(`initial state ${def.initial} not declared`);
  for (const t of def.transitions) {
    for (const s of [...t.from, ...t.to]) {
      if (!states.has(s)) problems.push(`${t.action}: unknown state ${s}`);
    }
    for (const s of t.from) {
      if (def.terminal.includes(s)) problems.push(`${t.action}: leaves terminal state ${s}`);
    }
    if (t.actors.length === 0) problems.push(`${t.action}: no authorized actors`);
  }
  const pairs = new Set<string>();
  for (const t of def.transitions) {
    for (const s of t.from) {
      const key = `${t.action}@${s}`;
      if (pairs.has(key)) problems.push(`ambiguous transition ${key}`);
      pairs.add(key);
    }
  }
  // Every non-terminal state must be reachable from the initial state.
  const reachable = new Set<S>([def.initial]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of def.transitions) {
      if (t.from.some((s) => reachable.has(s))) {
        for (const s of t.to) {
          if (!reachable.has(s)) {
            reachable.add(s);
            grew = true;
          }
        }
      }
    }
  }
  for (const s of def.states) if (!reachable.has(s)) problems.push(`unreachable state ${s}`);
  return problems;
}

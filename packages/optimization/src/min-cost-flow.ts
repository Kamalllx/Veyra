/**
 * Min-cost max-flow via successive shortest paths with Bellman-Ford (queue-based) potentials-free
 * search. Supports negative arc costs as long as the graph has no negative cycles (the rebalancing
 * graph is a DAG, so this holds). Integer capacities and costs only.
 *
 * For a single commodity with linear arc costs this returns a flow that is maximum and, among
 * maximum flows, of minimum total cost — i.e. optimal for the stated cost model.
 */
interface Arc {
  to: number;
  rev: number;
  cap: number;
  cost: number;
  original: number;
}

export class MinCostFlow {
  private readonly graph: Arc[][];

  constructor(private readonly nodeCount: number) {
    this.graph = Array.from({ length: nodeCount }, () => []);
  }

  /** Returns a handle used to read the flow on this arc after solving. */
  addEdge(from: number, to: number, capacity: number, cost: number): { from: number; index: number } {
    if (!Number.isSafeInteger(capacity) || capacity < 0) throw new RangeError('Invalid capacity');
    if (!Number.isSafeInteger(cost)) throw new RangeError('Invalid cost');
    const fwd: Arc = { to, rev: this.graph[to]!.length, cap: capacity, cost, original: capacity };
    const back: Arc = { to: from, rev: this.graph[from]!.length, cap: 0, cost: -cost, original: 0 };
    this.graph[from]!.push(fwd);
    this.graph[to]!.push(back);
    return { from, index: this.graph[from]!.length - 1 };
  }

  flowOn(handle: { from: number; index: number }): number {
    const arc = this.graph[handle.from]![handle.index]!;
    return arc.original - arc.cap;
  }

  solve(source: number, sink: number, maxFlow = Number.MAX_SAFE_INTEGER): { flow: number; cost: number; augmentations: number } {
    let flow = 0;
    let cost = 0;
    let augmentations = 0;
    const n = this.nodeCount;
    while (flow < maxFlow) {
      const dist = new Array<number>(n).fill(Number.POSITIVE_INFINITY);
      const inQueue = new Array<boolean>(n).fill(false);
      const prevNode = new Array<number>(n).fill(-1);
      const prevArc = new Array<number>(n).fill(-1);
      const relaxCount = new Array<number>(n).fill(0);
      dist[source] = 0;
      const queue: number[] = [source];
      inQueue[source] = true;
      while (queue.length > 0) {
        const u = queue.shift()!;
        inQueue[u] = false;
        const arcs = this.graph[u]!;
        for (let i = 0; i < arcs.length; i++) {
          const a = arcs[i]!;
          if (a.cap <= 0) continue;
          const nd = dist[u]! + a.cost;
          if (nd < dist[a.to]!) {
            dist[a.to] = nd;
            prevNode[a.to] = u;
            prevArc[a.to] = i;
            if (!inQueue[a.to]) {
              relaxCount[a.to]! += 1;
              if (relaxCount[a.to]! > n) throw new Error('Negative cycle detected in flow network');
              queue.push(a.to);
              inQueue[a.to] = true;
            }
          }
        }
      }
      if (dist[sink] === Number.POSITIVE_INFINITY) break;
      let push = maxFlow - flow;
      for (let v = sink; v !== source; v = prevNode[v]!) {
        push = Math.min(push, this.graph[prevNode[v]!]![prevArc[v]!]!.cap);
      }
      for (let v = sink; v !== source; v = prevNode[v]!) {
        const arc = this.graph[prevNode[v]!]![prevArc[v]!]!;
        arc.cap -= push;
        this.graph[v]![arc.rev]!.cap += push;
      }
      flow += push;
      cost += push * dist[sink]!;
      augmentations += 1;
      if (!Number.isSafeInteger(cost)) throw new RangeError('Cost overflow');
    }
    return { flow, cost, augmentations };
  }
}

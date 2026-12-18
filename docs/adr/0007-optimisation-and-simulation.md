# ADR 0007 — Deterministic optimiser: greedy single-destination and min-cost max-flow; no forecast claims

- Status: Accepted

## Decision

- **Risk model** (`packages/domain/src/stock.ts`, `packages/optimization`): `available = onHand − reserved`; `projected = available + confirmed inbound within horizon − demand`, where demand is **0** because no consumption history exists. Donor floor = `max(safety, target × floor%)`; donors never lend against unreceived inbound.
- **Single destination:** candidates are filtered with explicit, user-visible reasons (archived, excluded, no route, route not rated for handling class, source not rated, deadline exceeded, no surplus above floor) and filled greedily by the objective's per-unit score. For the `COST` objective with linear lane costs and independent donor capacities this is optimal for the stated cost model (a single-sink transportation problem); `SPEED` and `BALANCED` are documented heuristics and labelled so in the UI.
- **Network:** min-cost **max**-flow via successive shortest paths (Bellman–Ford/SPFA, negative arcs allowed, no negative cycles in this DAG). Shortfalls below safety stock are served first through a bonus arc that exceeds any lane-score difference. Verified against brute force on 60 random instances.
- **Simulation** reuses the same classification, floor and reservation rules, is read-only, and reports before/after per site, ERROR/WARNING/INFO violations and network conservation.
- Route costs/lead times are **configured planning assumptions, not carrier quotes**; every plan carries this assumption text.
- Plans are stored briefly with the inventory versions and policy version they were computed from, so proposals can be revalidated.

## Not done (deliberately)

No ML forecasting, no multi-commodity capacity model, no "savings" claims against an unspecified baseline. Recommendation performance is reported only from measured proposal outcomes.

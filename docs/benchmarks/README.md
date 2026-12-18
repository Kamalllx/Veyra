# Performance measurements

Measured with `pnpm --filter @veyra/api bench` (`apps/api/src/scripts/benchmark.ts`) on 2026-12-18. Raw output: [`results.json`](results.json).

**Environment:** Windows 11 developer laptop; Node 24.18; MongoDB 8 single-node replica set on the same machine; requests executed in-process through the complete Express stack (session auth, CSRF, Zod validation, MongoDB) via supertest — **no network hop**, so add network latency for real deployments.

**Dataset:** seeded demo (8 warehouses, 30 materials, ~160 positions, ~215 transfers with full ledger) plus **10,000 bulk historical transfers** inserted directly to load list/search queries.

| Operation | Samples | p50 (ms) | p95 (ms) | p99 (ms) |
|---|---:|---:|---:|---:|
| GET /transfers (admin, first page of 25, newest) | 150 | 9.4 | 15.7 | 20.4 |
| GET /transfers (manager-scoped, status filter) | 150 | 8.0 | 12.8 | 18.4 |
| GET /transfers (search by SKU prefix) | 150 | 40.1 | 55.1 | 64.8 |
| GET /transfers (page 5 via keyset cursor, 5 requests) | 40 | 39.6 | 48.2 | 52.7 |
| GET /inventory (network, 200 positions) | 150 | 7.2 | 12.6 | 15.7 |
| GET /dashboard (30-day KPIs) | 150 | 30.8 | 59.5 | 84.7 |
| GET /alerts (active) | 150 | 4.9 | 7.1 | 8.7 |
| POST /intelligence/rebalance (single destination) | 150 | 7.8 | 11.4 | 22.0 |
| POST /intelligence/rebalance (network min-cost flow) | 150 | 7.5 | 16.4 | 22.7 |
| POST /intelligence/simulate (one move) | 150 | 4.2 | 6.0 | 8.8 |
| POST transfer create (transaction) | 60 | 15.5 | 25.7 | 25.9 |
| POST transfer approve (transaction, reservation) | 60 | 15.8 | 25.3 | 27.9 |
| POST transfer dispatch | 60 | 12.8 | 18.8 | 22.1 |
| POST transfer receive | 60 | 11.6 | 19.5 | 28.4 |
| POST transfer complete (transaction, reconciliation) | 60 | 14.8 | 25.8 | 32.3 |

**Contention:** 40 approvals issued in parallel against the same stock position all committed correctly in 1.79 s wall-clock (write conflicts are resolved by transaction retries; reserved never exceeded on-hand). Over-reservation races are covered separately by the concurrency tests.

**Observations:** the SKU search uses a prefix regex across several fields and the dashboard aggregates several collections — both remain well under the 500 ms p95 target set in the plan. A text index or Atlas Search would be the next step for free-text search at larger scale.

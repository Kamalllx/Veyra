# ADR 0012 — pnpm monorepo with four shared packages that have real consumers

- Status: Accepted

## Decision

| Package | Purpose | Consumers |
|---|---|---|
| `@veyra/contracts` | Zod schemas, DTO types, enums, events, exact quantity/money formatting | web, api, worker, domain, optimization, ai-orchestration |
| `@veyra/domain` | Framework-free rules: actor permissions, workflow engine + transfer workflow v1, stock invariants and health, receipt evaluation | api, optimization |
| `@veyra/optimization` | Greedy allocator, min-cost flow, network planner, what-if simulator | api |
| `@veyra/ai-orchestration` | Provider port, Bedrock adapter, scripted provider, tool registry, orchestration graph, grounding | api |

- Packages export TypeScript sources; apps bundle them (`tsup` for api/worker, Next `transpilePackages` for web). No package build step is needed.
- Business logic in `domain`/`optimization` has no dependency on Express, Mongoose, React or AWS (hexagonal core). Mongoose models and HTTP routes are adapters inside `apps/api/src/modules/*`.
- A separate UI package was not created: there is one UI consumer, so components live in `apps/web/src/components`.
- Pragmatic layering: repositories are thin (Mongoose models + ledger/outbox/idempotency helpers) rather than an interface per collection — the domain rules that matter are already isolated and unit-tested.

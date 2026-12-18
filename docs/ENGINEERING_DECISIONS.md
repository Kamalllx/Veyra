# Engineering decisions

Architecture Decision Records live in [`docs/adr`](adr/). Summary:

| ADR | Decision |
|---|---|
| [0001](adr/0001-consistency-boundary.md) | One transactional API owns inventory + transfers; web and worker are separate deployables; worker uses a private internal API |
| [0002](adr/0002-book-stock-semantics.md) | Approval reserves; book stock moves only on completion; physical states shown separately |
| [0003](adr/0003-transactions-and-unit-of-work.md) | Snapshot transactions, side-effect-free callbacks, conditional updates, CAS, bounded position-creation retry |
| [0004](adr/0004-ledger-and-idempotency.md) | Append-only ledger with deterministic movement keys; transactional idempotency keys; integer base units |
| [0005](adr/0005-outbox-and-event-delivery.md) | Transactional outbox, leased delivery (local or SQS), idempotent consumers, DLQ and replay, CQRS-lite projection |
| [0006](adr/0006-discrepancy-handling.md) | Discrepancies hold the transfer; recount or admin-accepted variance written off at completion |
| [0007](adr/0007-optimisation-and-simulation.md) | Greedy single-destination (optimal for linear cost), min-cost max-flow for the network, demand-free projections |
| [0008](adr/0008-bounded-ai-authority.md) | Custom typed supervisor/specialist graph on Bedrock Converse; read-only tools; proposals only; numeric grounding |
| [0009](adr/0009-identity-and-authorization.md) | Server sessions, synchronizer CSRF, Argon2id, warehouse-scoped RBAC; shared network availability, scoped ledgers |
| [0010](adr/0010-aws-topology.md) | ECS Fargate + ALB behind CloudFront with origin secret; Atlas on AWS; CDK; OIDC CI |
| [0011](adr/0011-live-updates.md) | SSE invalidation hints sourced from outbox change streams |
| [0012](adr/0012-monorepo-and-package-boundaries.md) | pnpm monorepo; four packages with real consumers; framework-free domain core |
| [0013](adr/0013-scope-and-deviations.md) | Deviations from the plan and what was intentionally not built |

## Technology versions (verified at install time)

Node 24 · pnpm 10 · TypeScript 6.0 (typescript-eslint supports < 6.1; TypeScript 7 not adopted yet) · Next.js 16.5 · React 19.3 · Express 5.3 · Mongoose 9 · MongoDB 8 · Zod 4 · Vitest 5 · Playwright 1.66 · TanStack Query 5 · Tailwind CSS 4 · Radix UI · Recharts 3 · React Flow 13 · AWS SDK v3 · aws-cdk-lib 2.279.

## Notable implementation findings

- Turbopack does not resolve `.js`-suffixed relative imports inside transpiled workspace packages, so `@veyra/contracts` uses extensionless imports (valid under `moduleResolution: Bundler`).
- Mongoose `sanitizeFilter` would wrap the application's own `$in`/`$expr` filters; operator injection is instead blocked at the boundary (Zod + key rejection).
- Mongoose 9 deprecates `new: true`; `returnDocument: 'after'` is used throughout.
- React Compiler lint rules led to derived state and remount-on-open dialogs instead of effect-driven state syncing.

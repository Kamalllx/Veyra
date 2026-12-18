# Testing

| Suite | Command | Tests | Result (2026-12-18) |
|---|---|---:|---|
| Contracts (quantities, money, request schemas) | `pnpm --filter @veyra/contracts test` | 13 | pass |
| Domain (workflow definition, authorization, stock math, receipts) | `pnpm --filter @veyra/domain test` | 22 | pass |
| Optimization (spec scenario, min-cost flow vs brute force, simulation) | `pnpm --filter @veyra/optimization test` | 16 | pass |
| AI orchestration (graph, budgets, grounding, provider errors) | `pnpm --filter @veyra/ai-orchestration test` | 11 | pass |
| Worker (local/SQS delivery loops) | `pnpm --filter @veyra/worker test` | 4 | pass |
| Infrastructure (CDK assertions) | `pnpm --filter @veyra/infrastructure-aws test` | 8 | pass |
| API integration — lifecycle, failures, idempotency, security | `apps/api/test/transfer-lifecycle.test.ts` | 24 | pass |
| API integration — concurrency | `apps/api/test/concurrency.test.ts` | 8 | pass |
| API integration — radar, optimiser, simulation, proposals, analytics | `apps/api/test/intelligence.test.ts` | 13 | pass |
| API integration — outbox, leasing, consumers, DLQ, replay | `apps/api/test/events.test.ts` | 6 | pass |
| AI evaluation (scripted model, real tools + DB) | `apps/api/test/ai-evaluation.test.ts` | 13 | pass |
| **Total automated** | `pnpm test` | **138** | **pass** |
| End-to-end (Playwright, real UI) | `pnpm test:e2e` | 2 | pass — against dev servers **and** the production Docker Compose stack |

**GitHub Actions** (run 50218166668, ubuntu-latest): verify job (lint, typecheck, all tests, builds, `cdk synth`) ✓ · image builds api/web/worker ✓ · Docker Compose + Playwright E2E ✓. The deploy job is skipped until `DEPLOY_ENABLED=true`.

Integration tests run against a real MongoDB **replica set** (mongodb-memory-server, or `TEST_MONGODB_URI`), one isolated database per test file.

## What the critical tests prove

- **Atomicity:** a fault injected after the source debit leaves balances, ledger, status and outbox untouched; the same command then succeeds.
- **No double effects:** duplicate/concurrent approvals and completions apply once; idempotent replays return the stored response; key reuse with a different payload is rejected.
- **No over-reservation:** competing approvals never reserve more than is available (pair and burst of 10).
- **Invariant sweep:** after every scenario, `0 ≤ reserved ≤ onHand`, active reservations sum to `reserved`, and ledger replay equals book balance for every position.
- **Authorization:** operators/auditors/out-of-scope managers cannot adjust, approve, complete, accept variance, confirm others' proposals or read others' transfers (404).
- **AI safety envelope:** see `architecture/agent-orchestration.md`; report in `benchmarks/ai-evaluation.json`.

## Not covered by automation

- Live Amazon Bedrock inference (requires account access; use Settings → System → Live health check after deployment).
- Live AWS deployment smoke tests (implemented in `.github/workflows/deploy.yml`, not yet executed).
- Load beyond the measured benchmark; visual regression; automated accessibility scans (keyboard navigation, focus states and labelled controls were checked manually and via lint rules).

# Testing

| Suite | Command | Tests | Result (2026-12-18) |
|---|---|---:|---|
| Contracts (quantities, money, request schemas) | `pnpm --filter @veyra/contracts test` | 13 | pass |
| Domain (workflow definition, authorization, stock math, receipts) | `pnpm --filter @veyra/domain test` | 22 | pass |
| Optimization (spec scenario, min-cost flow vs brute force, simulation) | `pnpm --filter @veyra/optimization test` | 16 | pass |
| AI orchestration (graph, budgets, grounding, provider errors, output repair, Ollama and Groq adapters, rate-limit fallback) | `pnpm --filter @veyra/ai-orchestration test` | 18 | pass |
| Worker (local/SQS delivery loops) | `pnpm --filter @veyra/worker test` | 4 | pass |
| Infrastructure (CDK assertions: Fargate stack and both lite TLS modes) | `pnpm --filter @veyra/infrastructure-aws test` | 14 | pass |
| API integration — lifecycle, failures, idempotency, security | `apps/api/test/transfer-lifecycle.test.ts` | 24 | pass |
| API integration — concurrency | `apps/api/test/concurrency.test.ts` | 8 | pass |
| API integration — radar, optimiser, simulation, proposals, analytics | `apps/api/test/intelligence.test.ts` | 13 | pass |
| API integration — outbox, leasing, consumers, DLQ, replay | `apps/api/test/events.test.ts` | 6 | pass |
| AI evaluation (scripted model, real tools + DB) | `apps/api/test/ai-evaluation.test.ts` | 13 | pass |
| Copilot actions — drafts, approval routing, execution as approver, stale/expired/withdrawn drafts, query transparency, scoped NL queries, traceability | `apps/api/test/ai-actions.test.ts` | 14 | pass |
| **Total automated** | `pnpm test` | **165** | **pass** |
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

## Live inference checks (local model)

Bedrock could not be exercised: every model in every region returns `ValidationException: Operation not allowed` for this AWS account (`get-foundation-model-availability` reports `NOT_AUTHORIZED`). Live runs were therefore made against **Ollama `qwen3.5:9b`** on the build machine (RTX 5070 Laptop, 8 GB), through the Docker Compose stack, on 2026-12-18:

| Prompt (user) | Outcome |
|---|---|
| "Report 4 damaged BRG-6205 bearings at Pune…" (pune.operator) | Task Desk → find_materials, list_warehouses, draft_stock_adjustment; draft routed to Pune manager / admin; approved in the browser by the manager; ledger −4 by the manager |
| "Raise a transfer request for 150 BRG-6205 from Bengaluru to Pune, high priority…" (pune.manager) | Task Desk → inventory checks → self-approvable draft → approved in the browser → `REQUESTED` transfer |
| "Trace BRG-6205 at Pune…" (admin) | Traceability → one invalid tool input rejected by validation, model self-corrected, correct origin and handler |
| "How many transfers did each warehouse send in the last 30 days?" (admin) | `query_records` with `lastDays: 30`, grouped by warehouse; a total the model computed itself was redacted as unverified |

Typical run time 25–65 s on this hardware. Earlier live runs exposed three defects that are now fixed and covered by tests: approver roles mislabelled by the model, `present_findings` sent with string findings, and relative dates without a reference date.

## Production checks (https://veyra-16-4-83-154.sslip.io)

After `pnpm deploy:aws` on 2026-12-18: all five containers healthy; `GET /api/health/ready` 200 and `/login` 200 through Caddy; certificate issued by Let's Encrypt (valid to 2027-03-18); login, transfer list and the server-sent event stream verified over HTTPS; live copilot runs on Groq — an operator's damage report drafted and routed to the Pune manager/admin (4.2 s), a traceability question answered from the ledger (14.4 s).

## Not covered by automation

- Live Amazon Bedrock inference (blocked for the available AWS account, see above; use Settings → System → Live health check after deployment).
- Live AWS deployment smoke tests (implemented in `.github/workflows/deploy.yml`, not yet executed).
- Load beyond the measured benchmark; visual regression; automated accessibility scans (keyboard navigation, focus states and labelled controls were checked manually and via lint rules).

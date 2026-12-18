# Requirements traceability

## Assignment C — Stock Transfer Management

| # | Requirement | Implementation | UI | Verification |
|---|---|---|---|---|
| 1 | Create warehouses & maintain stock levels | `warehouse.module.ts` (create/edit/archive/reactivate, unique codes, archive guards); `inventory.module.ts` (opening balance, receipt, issue, damage, cycle count, correction; safety/target levels) | Warehouses, Warehouse detail, Inventory, Adjust stock dialog | `transfer-lifecycle.test.ts` › stock adjustments, warehouse lifecycle; E2E lifecycle |
| 2 | Create stock transfer request | `transfer.commands.ts › createTransferInTx` (multi-line, scope, active sites, handling, availability, lots, duplicate lines) | Transfers → New transfer | lifecycle tests; E2E |
| 3 | Transfer status management | Versioned workflow (`packages/domain/src/workflow`), allowlisted commands `POST /transfers/:id/actions/:action`, CAS + expected version | Transfer detail action buttons & dialogs | domain tests (22), lifecycle + concurrency tests, E2E |
| 4 | Update warehouse stock on completion | `complete` handler: atomic debit + reservation release + credit + ledger + audit + outbox | Complete & reconcile dialog (debit/credit preview) | fault-injection test, ledger replay, concurrency, E2E balance checks |
| 5 | Display transfer list/history | `transfer.queries.ts` (search, filters, sort, keyset pagination, CSV), timeline, movements, audit | Transfers list, transfer timeline/ledger/audit tabs | lifecycle › history views; E2E |
| D1 | Live application URL | CDK + deploy workflow + runbook | — | **Not yet deployed** (credentials); see PROGRESS |
| D2 | GitHub repository | `origin = github.com/Kamalllx/Veyra` | — | committed history |
| D3 | README with setup and sample flow | `README.md`, `docs/DEMO.md` | — | — |
| D4 | Production-grade code | strict TS, lint, 138 tests + E2E, CI | — | `pnpm verify` |

## Master instructions (selected)

| Instruction section | Where |
|---|---|
| §11 warehouse permissions, material specs, batch/lot tracking, search | `catalog.module.ts`, `material.models.ts` (lots), warehouse-scoped RBAC |
| §11 on-hand / reserved / available / incoming / physical status | `inventory.module.ts › activeFlows, toInventoryRows`; ADR 0002 |
| §12 configuration-driven FSM with actors, effects, events, versioning | `transfer-workflow.ts`, `GET /workflows/transfer` |
| §13 transactions, reservations, CAS, idempotency, invariants | ADRs 0003–0004; concurrency tests |
| §13 discrepancy handling | ADR 0006; discrepancy inbox |
| §14 traceability & immutable ledger | `analytics.module.ts › traceability`, Traceability page |
| §15 shortage detection, rebalancing, min-cost flow, simulation | `radar.ts`, `planning.ts`, `@veyra/optimization`; ADR 0007 |
| §16–17 agentic AI with tools, governance, HITL, AI desk | `@veyra/ai-orchestration`, `ai.tools.ts`, `ai.module.ts`, Copilot page; ADR 0008 |
| §18 outbox, SQS, DLQ, dedup, replay, schema versioning | `events/*`, `apps/worker`; ADR 0005 |
| §19 control tower, network visualisation, live updates | Dashboard, `network-map.tsx`, SSE (ADR 0011) |
| §20–21 22 screens | all routes under `apps/web/src/app/(app)` (see README screen list) |
| §22 versioned REST, errors, pagination, rate limits, request ids, OpenAPI, health | `platform/http/*`, `/api/docs`, `/health/*` |
| §23 security controls | `architecture/security.md` |
| §24 AWS IaC, Fargate, ECR, ALB, SQS, CloudWatch, Secrets, IAM, OIDC CI | `infrastructure/aws`, `.github/workflows` |
| §25 unit/integration/concurrency/AI/E2E tests | `docs/TESTING.md` |
| §26 observability, synthetic data, measured performance | metrics endpoint, CloudWatch alarms, `seed/`, `docs/benchmarks` |
| §28 documentation set | `docs/` |

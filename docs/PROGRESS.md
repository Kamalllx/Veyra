# Progress report

_Last updated: 2026-12-18_

## Implemented and verified

| Capability | Verification |
|---|---|
| Warehouses, materials (lots, handling classes, decimal units), controlled stock adjustments, safety/target levels | integration tests, E2E |
| Multi-line transfers with versioned workflow: request → approve (reserve) → dispatch → receive → complete; reject; cancel with release; discrepancy hold + recount/variance | 24 lifecycle + 8 concurrency tests, E2E |
| Atomic completion, idempotency keys, CAS, deterministic ledger keys, ledger replay | fault injection, replay and invariant sweeps |
| Transfer history: search, filters, sort, keyset pagination, CSV; timeline, ledger and audit per transfer | tests + E2E |
| Traceability, discrepancy inbox, audit log with export, access management, policy settings with history | UI exercised; API tests |
| Shortage radar (9 alert types, fingerprint de-dup, auto-resolve), rebalancer (greedy + min-cost flow), comparison, what-if simulation, proposals with human confirmation | 16 optimisation + 13 intelligence tests, E2E golden path |
| Agentic AI orchestration on Bedrock Converse with scoped tools, budgets, grounding, run history, copilot desk | 11 orchestration tests + 13 evaluation scenarios (scripted model) |
| Outbox, worker (local + SQS modes), idempotent consumers, DLQ/replay, analytics projection, SSE live updates | 6 event tests, 4 worker tests, SSE checked through the web proxy |
| Control tower, analytics, network map | UI review via Playwright screenshots |
| Production Docker images, Compose stack | all images built; **E2E passed against the Compose stack** |
| AWS CDK infrastructure, GitHub Actions CI and OIDC deploy | `cdk synth`, 8 infrastructure assertions |
| Performance | measured benchmark on 10k transfers (`benchmarks/README.md`) |
| Continuous integration | first GitHub Actions run green on all jobs, including Compose E2E on Linux |

## Implemented, not verified live (blocked externally)

| Item | Blocker | What is ready |
|---|---|---|
| Live AWS deployment / public URL | AWS CLI session expired on the build machine; provisioning billable resources needs owner approval | CDK stacks, deploy workflow, runbook (`deployment/DEPLOYMENT.md`) |
| Live Amazon Bedrock inference | same credentials | adapter, least-privilege IAM, health check endpoint, failure handling verified (runs report `AI_NOT_CONFIGURED` honestly) |
| SQS mode end-to-end | requires AWS | worker SQS loops unit-tested; local mode exercised end-to-end |

## Not built (by decision)

Demand forecasting/ML, partial receipts, QR/OCR receipt, multi-tenant administration UI, SSO/MFA, cryptographic audit chaining. See ADR 0013.

## Environment notes

- A pre-existing Windows MongoDB service occupies port 27017 on the build machine; the dev replica set therefore defaults to **27018** and Compose maps Mongo to 27018 on the host.

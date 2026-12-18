# Implementation plan and backlog

The plan was executed as dependency-ordered vertical slices. Each slice closed only after its tests, typecheck and lint passed and its behaviour was exercised through the API or UI.

```mermaid
flowchart LR
  P1["1 Foundation<br/>monorepo · contracts · tooling"] --> P2["2 Transactional core<br/>warehouses · materials · inventory · ledger"]
  P2 --> P3["3 Transfer orchestration<br/>FSM · commands · audit · concurrency"]
  P3 --> P5["5 Intelligence<br/>radar · optimiser · simulation · proposals"]
  P5 --> P6["6 Agentic AI<br/>Bedrock · tools · graph · HITL"]
  P3 --> P7["7 Async<br/>outbox · worker · SQS · SSE · analytics"]
  P5 & P6 & P7 --> P4["4/8 Product UI<br/>22 screens · control tower"]
  P4 --> P9["9 Hardening<br/>E2E · lint · benchmarks"]
  P9 --> P10["10 Delivery<br/>Docker · CDK · CI/CD · docs"]
```

| Epic | Acceptance criteria | Status |
|---|---|---|
| Foundation | strict TS across packages; shared Zod contracts; exact quantity conversion tested | Done |
| Transactional core | create/edit/archive warehouses with guards; materials with lots and handling; controlled adjustments with ledger; invariants enforced conditionally | Done |
| Transfer orchestration | versioned FSM; approve reserves atomically; complete reconciles atomically; discrepancy hold/resolve; idempotent commands; race tests | Done |
| Intelligence | spec scenario reproduces 220 from BLR at ₹1,760; min-cost flow equals brute force; simulator conserves stock; proposals hash-bound, expiring, revalidated | Done |
| Agentic AI | 14 scoped tools; supervisor + 5 specialists; budgets/timeouts; grounding; 13-scenario evaluation; honest provider failure | Done (live Bedrock unverified — credentials) |
| Async | outbox leasing, local + SQS delivery, idempotent consumers, DLQ + replay, projection freshness, SSE | Done |
| Product UI | all 22 screens functional with loading/empty/error states, responsive, keyboard accessible, live updates | Done |
| Hardening | E2E for both golden flows; lint clean; measured benchmarks | Done |
| Delivery | images, compose, CDK synth + tests, CI + OIDC deploy workflows, runbooks | Done (not deployed — credentials/approval) |

## External prerequisites (owner action)

1. AWS credentials with CDK bootstrap rights and approval for running costs.
2. MongoDB Atlas cluster on AWS and its connection string.
3. Bedrock model access for a tool-capable model in the chosen region.
4. GitHub repository secret/variables for the deploy workflow.

# Veyra — High-level system design

Veyra is a material operations platform: a transactional core for warehouses, materials, inventory and stock transfers, wrapped in a deterministic intelligence layer (radar, optimiser, simulator) and a bounded AI copilot that can only *propose*. This document is the entry point; detailed designs are linked at the end.

## Containers

```mermaid
flowchart LR
  U["Warehouse users<br/>(browser)"] -->|HTTPS| CF["CloudFront<br/>(TLS, origin secret header)"]
  CF --> ALB["Application Load Balancer<br/>default 403"]
  ALB -->|"/api/*"| API["Domain API<br/>Express + TypeScript"]
  ALB -->|"everything else"| WEB["Web<br/>Next.js (presentation only)"]
  API -->|"ACID transactions<br/>change streams"| DB[("MongoDB Atlas<br/>replica set")]
  W["Worker"] -->|"private :4001<br/>service token"| API
  W <-->|"publish / consume"| Q["SQS events queue"]
  Q -. "5 failed receives" .-> DLQ["Dead-letter queue"]
  API -->|"Converse API<br/>one model, scoped tools"| BR["Amazon Bedrock"]
  API --> CW["CloudWatch<br/>logs · metrics · alarms"]
  W --> CW
  WEB --> CW
```

| Service | Responsibility | Scales | Failure impact |
|---|---|---|---|
| `web` | Server-renders the React app, proxies `/api` only in single-host setups | Stateless, horizontal | UI unavailable; API unaffected |
| `api` | **Single business authority**: all commands, queries, authorization, transactions, outbox, AI orchestration, SSE | Stateless, horizontal (sessions and live-event source in MongoDB) | Platform unavailable |
| `worker` | Outbox publication/consumption, idempotent consumers, scheduled radar scans and maintenance | Horizontal (leases prevent double claims) | Derived views lag; transactions unaffected |
| MongoDB | System of record; transactions, unique invariants, TTL, change streams | Atlas tiers | Platform unavailable |
| SQS + DLQ | At-least-once event transport with redrive | Managed | Events accumulate in the outbox until delivery resumes |
| Bedrock | Model inference for the copilot | Managed | Copilot shows "unavailable"; every deterministic feature still works |

## Bounded contexts inside the API

```mermaid
flowchart TB
  ID["Identity & access<br/>users · sessions · RBAC"] -.-> ALL["(all contexts)"]
  WH["Warehouse<br/>sites · routes"] --> INV
  CAT["Catalog<br/>materials · lots"] --> INV["Inventory<br/>balances · reservations · ledger"]
  WH --> TR["Transfer<br/>workflow · commands"]
  CAT --> TR
  TR <-->|"same transaction"| INV
  TR --> OB["Outbox"]
  INV --> OB
  TR --> AU["Audit"]
  INV --> AU
  OB --> EV["Events & consumers"]
  EV --> AN["Analytics read model"]
  EV --> RA["Shortage radar"]
  RA --> INT["Intelligence<br/>plans · simulations · proposals"]
  AI["AI orchestration<br/>scoped read tools"] --> INT
  INT -->|"confirmed proposal → normal create command"| TR
```

Ownership and communication rules:

- **Inventory + Transfer** form one consistency boundary (ADR 0001). Completion debits, releases, credits, writes ledger, audit and outbox in one transaction.
- Every other context consumes facts through **outbox events** or read-only queries; none writes balances.
- **Intelligence and AI never mutate stock.** The only path from a recommendation to stock movement is: proposal → human confirmation → normal `create transfer` → source-manager approval → dispatch → receipt → completion.

## Key flows

```mermaid
sequenceDiagram
  autonumber
  actor R as Requester
  actor S as Source manager
  actor D as Destination manager
  participant API
  participant DB as MongoDB
  R->>API: POST /transfers (Idempotency-Key)
  API->>DB: tx: validate scope, stock, handling → insert REQUESTED + audit + outbox
  S->>API: POST /transfers/:id/actions/approve
  API->>DB: tx: CAS status/version → reserve every line conditionally → ledger + audit + outbox
  S->>API: dispatch
  D->>API: receive (counts per line)
  API->>DB: tx: matched → RECEIVED · mismatch/damage → DISCREPANCY
  D->>API: complete
  API->>DB: tx: debit source + release reservation + credit destination + OUT/IN ledger + audit + outbox
```

## Quality attributes and how they are met

| Attribute | Mechanism |
|---|---|
| Inventory correctness | Snapshot transactions, conditional updates, CAS on status/version, deterministic movement keys, idempotency keys, ledger replay checks (ADRs 0002–0004) |
| Security | Server-side sessions, CSRF tokens, scoped RBAC, Zod everywhere, operator-key rejection, private internal listener, least-privilege IAM (ADR 0009, `architecture/security.md`) |
| Reliability | Outbox + idempotent consumers + DLQ + replay; circuit-breaker deployments; graceful degradation without worker or AI (ADR 0005) |
| Explainability | Plans list every candidate with rejection reasons, constraints and assumptions; AI answers cite evidence and redact unverified figures |
| Observability | Structured JSON logs with request/correlation ids, in-process metrics endpoint, CloudWatch filters and alarms |
| Performance | Indexed keyset pagination; measured p95 ≤ 60 ms in-process on 10k transfers (`benchmarks/README.md`) |

## Detailed designs

- [Low-level design](architecture/low-level-design.md) — modules, layering, request pipeline, workflow engine
- [Database schema](architecture/database-schema.md) — collections, invariants, indexes
- [Transfer sequences](architecture/transfer-sequences.md) — approve, complete, discrepancy, cancellation, races
- [Agent orchestration](architecture/agent-orchestration.md) — graph, tools, guardrails, evaluation
- [Event-driven architecture](architecture/event-driven.md) — outbox, delivery modes, consumers, replay
- [Security architecture](architecture/security.md)
- [Infrastructure architecture](architecture/infrastructure.md)
- [Deployment guide](deployment/DEPLOYMENT.md) · [Demo walkthrough](DEMO.md) · [ADRs](adr/)

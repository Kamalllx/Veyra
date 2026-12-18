# Low-level design

## Repository layout

```text
apps/
  api/      Express 5 domain API (single business authority)
    src/platform/      config-free infrastructure: uow, outbox, audit, idempotency, pagination, metrics, http/*
    src/modules/       bounded contexts: identity, warehouse, catalog, inventory, transfer, policy,
                       intelligence (radar, planning, proposals), events (consumers, outbox service, live hub),
                       analytics, ai (models, tools, service), audit, shared/refs
    src/seed/          deterministic synthetic dataset
    src/scripts/       dev replica set, benchmark
    test/              integration, concurrency, intelligence, events, AI evaluation
  worker/   outbox delivery (local | SQS), scheduled jobs, DLQ replay
  web/      Next.js 16 App Router UI
packages/
  contracts/         Zod DTOs, enums, events, quantity/money formatting
  domain/            actor permissions, workflow engine, stock rules, receipt evaluation
  optimization/      greedy allocator, min-cost flow, network planner, simulator
  ai-orchestration/  provider port, Bedrock adapter, scripted provider, tools, graph, grounding
infrastructure/aws/  CDK app (Veyra, VeyraCi stacks) + assertions
tests/e2e/           Playwright end-to-end flows
```

## Layering (hexagonal, pragmatic)

```mermaid
flowchart TB
  subgraph Adapters_in["Inbound adapters"]
    HTTP["ApiRouter routes<br/>(Zod-validated)"]
    INT["Internal service API"]
    SSE["SSE stream"]
  end
  subgraph App["Application services (modules/*)"]
    CMD["Commands: createTransfer, executeTransferAction,<br/>adjustStock, confirmProposal …"]
    QRY["Queries: listTransfers, inventory rows,<br/>dashboard, traceability …"]
  end
  subgraph Core["Domain core (packages)"]
    WF["Workflow engine + transfer workflow v1"]
    ST["Stock invariants, health, floors"]
    OPT["Optimiser + simulator"]
    PERM["Permissions"]
  end
  subgraph Adapters_out["Outbound adapters"]
    MDB["Mongoose models + ledger helpers"]
    OUTB["Outbox / audit writers"]
    BED["Bedrock Converse adapter"]
  end
  HTTP --> CMD & QRY
  INT --> CMD
  CMD --> WF & ST & PERM
  QRY --> OPT
  CMD --> MDB & OUTB
  QRY --> MDB
  CMD -. AI runs .-> BED
```

The core packages import nothing from Express, Mongoose, React or AWS.

## HTTP request pipeline

`requestId → pino-http → health routes → helmet → json(256kb) → cookies → rejectOperatorKeys → originGuard → rate limit → [ApiRouter route: requireSession → requireCsrf (mutations) → route middleware → Zod parse body/query/params → Idempotency-Key check → handler] → 404 → errorHandler`

`ApiRouter.route(spec)` registers the Express handler **and** the OpenAPI operation from the same Zod schemas (`/api/openapi.json`, Swagger UI at `/api/docs`). Errors are mapped to `{ error: { code, message, requestId, details? } }` with stable codes (`VALIDATION_FAILED`, `FORBIDDEN`, `VERSION_CONFLICT`, `INVALID_TRANSITION`, `INSUFFICIENT_STOCK`, `IDEMPOTENCY_KEY_REUSED`, `PROPOSAL_STALE`, `AI_UNAVAILABLE`, …).

## Workflow engine

`WorkflowDefinition` is data: states, terminal states, and transitions `{ action, from[], to[], actors[], optionActors?, requiredFields, preconditions, stockEffect, events, label, tone }`. `validateWorkflow` checks unknown states, transitions out of terminal states, ambiguous `(action, from)` pairs and unreachable states — it runs at module load and in tests.

`executeTransferAction(ctx, id, action, input)`:

1. Inside `executeIdempotent` (transaction + idempotency record).
2. Load transfer; hide it (404) if the actor cannot read either warehouse.
3. `authorizeTransition(workflowVersion, action, status, actor, parties, option)` → `INVALID_TRANSITION` (409) or `FORBIDDEN` (403).
4. `expectedVersion` must equal the stored version → else `VERSION_CONFLICT`.
5. Compare-and-set `{status, version}` → `version+1`.
6. Run the allowlisted handler (`approve`, `reject`, `cancel`, `dispatch`, `receive`, `resolve`, `complete`) which applies stock effects and returns the target state.
7. Persist status, history entry, milestone; write audit and outbox; return the DTO with server-computed `allowedActions`.

Transfers store `workflowVersion`; `getTransferWorkflow(version)` resolves the definition, so future versions do not break in-flight transfers.

## Frontend architecture

- App Router with a client-side `AuthGate` (session via `/auth/me`, CSRF token held in memory), `LiveEventsProvider` (SSE → query invalidation) and `AppShell` (sidebar, command palette, notifications, user menu).
- Server state only through TanStack Query; forms with React Hook Form + Zod; tables via a typed `DataTable` with server or client sorting.
- All quantities are entered as human decimals and converted to base units with `parseQuantity` from `@veyra/contracts`; they are displayed with `formatQuantity` and the unit label — never summed across units.
- Action buttons on a transfer are rendered **only** from the server's `allowedActions`; every dialog sends `expectedVersion` and an idempotency key generated when the dialog opens.

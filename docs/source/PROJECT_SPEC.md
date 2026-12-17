# RELAY — Intelligent Material Transfer & Inventory Control Tower

**ZETWERK Assignment C | Engineering blueprint | 18 December 2026**  
Proposed independent product, not an official ZETWERK application.  
Stack: **MongoDB · Express · React/Next.js · Node.js · TypeScript · AWS**

## 1. Executive summary

Build a working stock transfer system first, then turn it into an intelligent operations control tower. RELAY manages physical materials moving between warehouses, protects inventory consistency under concurrent requests, and gives operators an auditable, AI-assisted decision layer. The flagship experience is **Detect → Optimize → Explain → Propose → Approve → Execute → Verify**: identify a shortage, compute a feasible network rebalancing, explain its trade-offs, generate a draft transfer, and route that draft through normal authorization and stock reconciliation.

The assignment requires five functions: (1) create warehouses and maintain stock, (2) create transfer requests, (3) manage transfer statuses, (4) update warehouse stock on completion, and (5) show transfer history. Deliver a functional deployed URL, GitHub repository, README with setup and sample test flow, within 24 hours; AI tools are permitted and production-grade code is expected.

**Non-negotiable:** manual operations work without AI; source and destination balances reconcile atomically on completion; retries and concurrent actions cannot duplicate stock movement. Novelty follows reliability, not the reverse.

### Evidence and design boundaries

| Research finding | Design response |
|---|---|
| ZETWERK's RHP identifies ZINTO as a material traceability and inventory module for warehouses, factories and supplier sites [1]. | Original product focused on material identity, location, reservation, movements and lineage. |
| ZETWERK OS connects execution, shipping, quality, customer visibility and analytics [1,2]. | Domain boundaries and events link inventory, transfer, traceability, exceptions and analytics. |
| Platform recruitment describes reusable libraries, config-driven workflows, monorepos, logging and monitoring [3]. | Shared contracts, config-driven workflow, typed UI, service abstractions, structured logs. |
| SDE hiring emphasizes Node frameworks, MongoDB modelling, clean code and tests; historical listings discuss service-oriented design [4,5]. | MERN as requested, with TypeScript, REST, bounded services, integration tests and ADRs. |
| Public founder interview describes AI tools integrated with internal systems [6]. | AI calls scoped application tools instead of generating unverified operational answers. |
| Inventory management references focus on availability and proactive response [7]. | Shortage radar, safety buffers and actionable recommendations. |
| Dynamics/ERPNext demonstrate shipment and receipt documentation and separated transit operations [8,9]. | Receipt evidence, discrepancy review and transit visibility. |

No official ZINTO source code, live internal UI or full deployment topology was verified. DDD, event sourcing-like ledger, microservices, optimization and agent roles below are our proposed designs, not claims about ZETWERK's private implementation. MERN replaces Angular deliberately at the user's request.

## 2. Product scope and release gates

| Priority | Deliverable | Acceptance |
|---|---|---|
| P0 Required | Warehouse CRUD (archive rather than destructive delete), material master, opening stock and controlled adjustments | Reviewer creates two warehouses, SKU and stock with valid quantities |
| P0 Required | Multi-line transfer request, status actions, transfer list/detail/history | Reviewer requests, approves, dispatches, receives and completes |
| P0 Correctness | MongoDB transaction, reservation, idempotency, validation, audit/ledger, tests | Failed/repeated/concurrent operations preserve invariants |
| P0 Delivery | AWS deployment, seed/demo accounts, README, API docs | Fresh reviewer login and end-to-end test on live URL |
| P1 Signature | Network radar, deterministic rebalancer, what-if preview, proposal drawer | Computes source/destination/quantity and exposes assumptions |
| P1 Signature | Bedrock tool-calling assistant with read tools and human-approved drafts | User requests a transfer conversationally and reviews a validated plan |
| P1 Polish | Material timeline, exception inbox, role-scoped permissions, event worker/realtime | Warehouse managers can see actionable activity; unauthorized actions fail |
| P2 Stretch | Multi-source planning, batch-specific allocation, QR receipt, document OCR, scenario comparison | Only after live P0 and P1 smoke tests |
| Future | Full multi-tenancy, ERP posting, forecasting, Step Functions, split write services, external carrier feeds | ADR and documented interfaces rather than unfinished features |

## 3. Product experience

### Actors

- **Operations admin:** warehouse/material configuration, all permitted transfers and stock adjustment.
- **Source manager:** approve, reserve, dispatch from assigned locations.
- **Destination manager:** request inbound materials, confirm actual receipt, complete eligible transfers for assigned locations.
- **Operator:** request transfers and inspect permitted status; optionally record receipt if permission granted.
- **Auditor:** read-only history and movement ledger.
- **AI orchestrator:** scoped tools acting on behalf of a signed-in user; cannot bypass any role or perform approval/dispatch/receipt/completion.

Single demo organization with warehouse-scoped roles is P0/P1. Keep orgId in collections and indexes for future tenant isolation; never trust tenant IDs passed in model text or request body. A true multi-tenant release requires cross-tenant negative tests, per-tenant data lifecycle and operational controls.

### Application sitemap

| Page | Top-level components | Purpose |
|---|---|---|
| /dashboard | KPI cards, network stock graph, alerts, active transfers, recent events | Control tower |
| /warehouses | DataTable, WarehouseForm, WarehouseDetail | Manage warehouse locations |
| /materials | MaterialMaster, SKU search, UOM and reorder settings | Standardize identity |
| /inventory | StockTable, StockAdjustmentDialog, availability breakdown | On-hand, reserved, available, incoming, physical dispatch |
| /transfers | TransferTable, filters, new-transfer sheet, bulk read-only selection | Create and track requests |
| /transfers/[id] | Stepper, line items, availability preview, action panel, timeline, discrepancy dialog | Workflow |
| /traceability/[sku] | Movement timeline, lot filter if enabled, warehouse balances | Provenance |
| /intelligence | Shortage radar, recommendation cards, scenarios, proposal review, run history | Signature innovation |
| /audit | Immutable action history, filters, CSV export | Accountability |
| /settings | Role mappings, safety-stock config, feature flags | Administration |

Design an original industrial UI: slate/navy navigation, off-white canvas, restrained teal accent, red/amber for actionable exceptions, dense legible tables. Status always uses text and icon, not color alone. Responsive table/card layouts; loading, empty, failure, offline/retry states; keyboard navigation and focus restoration after dialogs. No marketing landing page required. Show one SKU/unit at a time for quantities: never sum kilograms, meters and pieces into a meaningless aggregate.

### Golden demo

Seed a shortage of BRG-6205 at Pune, sufficient excess in Bengaluru, and a less attractive source in Chennai. Open radar, run rebalancer, inspect before/after scenario, ask assistant to explain, confirm proposal, approve as source manager, dispatch, receive and complete as destination manager. Open movement ledger and verify balances; replay completion request to show idempotency. Switch to a discrepancy case, then demonstrate cancellation/reservation release. Finish by showing test output and service logs rather than only UI.

## 4. Architecture: domain-driven services, not distributed transaction theater

Build a monorepo with a **transactional domain API plus independently deployable asynchronous intelligence worker**. The API contains tightly coupled Inventory and Transfer bounded contexts because consistency crosses both. Stateless Next.js is a separate deployable frontend. The worker uses an authenticated internal API for scoped system operations, and handles event-driven analytics, rule scans and optional model jobs. This is a coarse-grained service architecture with meaningful deployment separation; it is not a fully independent database-per-microservice system.

The intended long-term architecture extracts analytics/notifications and AI orchestration first, then warehouse/material catalog interfaces if warranted. Inventory + transfer remain a consistency boundary until there is a justified distributed workflow with compensating transactions. Avoid introducing eventual consistency into balance reconciliation merely to claim microservices.

### 4.1 System context and containers

```mermaid
flowchart LR
  U["Warehouse users and reviewers"] --> W["Next.js React web"]
  W -->|HTTPS REST| A["Express domain API"]
  A -->|ACID transactions| DB[("MongoDB Atlas on AWS")]
  A -->|persist outbox| DB
  P["Outbox publisher"] -->|claim events via internal API| A
  P --> Q["SQS event queue"]
  Q --> K["Intelligence worker"]
  Q -. exhausted attempts .-> D["Dead-letter queue"]
  K -->|scoped event processing API| A
  K --> B["Amazon Bedrock"]
  A -->|scoped tools and inference| B
  A --> O["CloudWatch logs and metrics"]
  K --> O
  X["Future ERP or carrier integrations"] -. adapters .-> A
```

P0 can run publisher and consumer as one worker process that polls the database-backed outbox via API; enable SQS as P1 if provisioned. No unimplemented queue is required for manual completion. Keep event handler interfaces identical across local polling and SQS mode, with one selected delivery mechanism per environment. Run AI chat in API with bounded tool calls; slow radar jobs are async through worker.

### 4.2 Bounded contexts and ownership

```mermaid
flowchart TB
  CAT["Catalog: SKU, units, lots"] --> INV["Inventory: balances, reservations, ledger"]
  WH["Warehouse: sites and role scopes"] --> INV
  WH --> TR["Transfer: lifecycle and commands"]
  CAT --> TR
  TR -->|same transaction boundary| INV
  TR --> EV["Transactional outbox"]
  INV --> EV
  TR --> AU["Audit"]
  EV --> AN["Analytics read models"]
  EV --> EX["Exception radar"]
  AN --> AI["Intelligence and proposals"]
  EX --> AI
  AI -->|validated draft command after confirmation| TR
```

| Context | Aggregate/entity | Public port | Owns |
|---|---|---|---|
| Warehouse | Warehouse | WarehouseQuery, SitePolicy | Location metadata, active status |
| Catalog | Material, optionally Lot | MaterialCatalog | UOM, SKU, minimum/target stock policy references |
| Inventory | InventoryBalance, Reservation | reserve, release, reconcile, adjust | Quantity integrity, append-only ledger |
| Transfer | StockTransfer | create, approve, dispatch, receive, complete, cancel | State machine and workflow version |
| Audit | AuditEvent | append/query | Actor/action/version/request evidence |
| Intelligence | Proposal, AgentRun, Alert | runScan, simulate, createProposal, confirm | Derived insight, never balances |
| Analytics | View projections | getKpis, getRisk, getHistory | Derived data, not source of truth |

### 4.3 Hexagonal architecture (within API)

```mermaid
flowchart TB
  HTTP["Controllers and request validation"] --> UC["Use cases / command handlers"]
  JOB["Internal event endpoints"] --> UC
  UC --> DOM["Domain aggregates, state rules, inventory policy"]
  UC --> PORT["Repository / event / model ports"]
  PORT --> MON["Mongoose adapter"]
  PORT --> OUT["Outbox adapter"]
  PORT --> BED["Bedrock adapter"]
  MON --> DB[("MongoDB")]
  DOM -. no dependency .-> EXT["HTTP, DB or LLM implementation"]
```

Apply SOLID where useful: controllers translate HTTP; use cases coordinate transactions; domain functions express invariants; repositories own persistence; adapters encapsulate Bedrock, SQS and future ERP. Prefer plain typed functions for small policies rather than excessive inheritance. Use State/Command for transitions, Strategy for allocation policies, Repository and Unit of Work for persistence, Adapter for cloud tools, and Observer/outbox consumers for derived effects. Keep read and write paths logically separate (CQRS-lite), not a second database for P0.

## 5. Stack and implementation conventions

| Component | Choice | Reason |
|---|---|---|
| Monorepo | pnpm workspaces, optional Turborepo if useful | Shared contracts and reproducible builds |
| UI | Next.js App Router, React, TypeScript, Tailwind, shadcn/Radix | MERN, original enterprise UI |
| State | TanStack Query for server state; React local state; React Hook Form + Zod | Server authoritative; schema validation |
| Charts and graph | Recharts, React Flow or SVG for warehouse graph | Visualize actual data, avoid API map dependencies |
| API | Express, TypeScript, Zod, OpenAPI | Explicitly aligns with researched Node stack |
| Database | MongoDB Atlas deployed on AWS, Mongoose | Genuine MongoDB transaction semantics/replica set |
| AI | AWS SDK v3 Bedrock Runtime Converse, supported tool-capable model ID in env | AWS-native, validated tool orchestration |
| Worker | Node.js, AWS SDK v3 SQS; scheduled scan optional EventBridge | Event processing and radar |
| Auth | Password hashing with Argon2id or bcrypt, server-side session cookie + CSRF protection; optional Cognito later | Reviewer-friendly login and real authorization |
| Test | Vitest, Supertest, replica-set integration DB, Playwright | Prove failure cases |
| Ops | Docker, ECR, ECS Fargate, ALB, CloudWatch, Secrets Manager/SSM, IAM | AWS-hosted deployment |
| CI/CD | GitHub Actions + OIDC role + ECR + ECS task revisions | No long-lived AWS keys in repo |

Use a supported Node LTS, compatible package versions and committed lockfile. Next.js is frontend only, except server rendering/proxy utilities; Express is the single business authority. Do not use Next Server Actions as a second mutation path.

## 6. Domain model, physical vs book stock

### 6.1 Transfer lifecycle

```mermaid
stateDiagram-v2
  [*] --> REQUESTED
  REQUESTED --> APPROVED: reserve
  REQUESTED --> REJECTED: reason
  REQUESTED --> CANCELLED
  APPROVED --> DISPATCHED: dispatch evidence
  APPROVED --> CANCELLED: release
  DISPATCHED --> RECEIVED: quantity matches
  DISPATCHED --> DISCREPANCY: mismatch
  DISCREPANCY --> RECEIVED: corrected receipt or verified return
  RECEIVED --> COMPLETED: atomic reconcile
  COMPLETED --> [*]
  CANCELLED --> [*]
  REJECTED --> [*]
```

No direct status patch. P0 uses full receipt and completion only; on mismatch hold the transfer and retain reservation until verified correction or documented return/receipt. No cancellation after dispatch. For real loss/damage, future explicit quarantine or write-off command with authorized adjustment ledger; never invent missing inventory or silently complete. Avoid partial receipts unless the extension is fully tested.

| Transition | Authorized scope | Stock effect |
|---|---|---|
| create | source/destination requester or admin | none; validate source != destination, active resources, quantity and SKU |
| approve | source manager/admin | reserve full multi-line quantity atomically |
| reject | source manager/admin | none; reason required |
| cancel REQUESTED | requester with permission/admin | none |
| cancel APPROVED | source manager/admin | release reservations |
| dispatch | source manager/admin | book unchanged, record dispatched quantities and timestamp |
| receive | destination manager/admin | book unchanged, record receipt; mismatch enters DISCREPANCY |
| resolve | destination manager/admin with evidence | corrected receipt must equal dispatched qty for P0 |
| complete | destination manager/admin | debit source, release reservation, credit destination, write ledger and event atomically |

Assignment explicitly requires stock update on completion. **Book onHand** stays at source until completion; physical source quantity decreases at dispatch, destination physical receipt appears as pending reconciliation. Available = onHand - reserved - other unavailable stock (P0 no quality holds). Incoming/outgoing are derived from active transfers and mutually exclusive state buckets; incoming is not available until completion. After dispatch: source physical = source book minus unreconciled dispatched quantities (including received-but-uncompleted); goods physically in transit = dispatched not yet received, with mismatches separately flagged; destination physical pending = received quantity not reconciled. Do not treat reserved source stock and incoming stock as two independently owned units. Display book, reserved and available prominently and distinguish physical status from book balance.

### 6.2 Data model

```mermaid
erDiagram
  WAREHOUSE ||--o{ INVENTORY : holds
  MATERIAL ||--o{ INVENTORY : identifies
  MATERIAL ||--o{ LOT : has
  LOT o|--o{ INVENTORY : optional_tracking
  WAREHOUSE ||--o{ TRANSFER : source
  WAREHOUSE ||--o{ TRANSFER : destination
  TRANSFER ||--|{ TRANSFER_LINE : embeds
  MATERIAL ||--o{ TRANSFER_LINE : specifies
  TRANSFER ||--o{ RESERVATION : allocates
  INVENTORY ||--o{ RESERVATION : reserves
  TRANSFER ||--o{ MOVEMENT : produces
  INVENTORY ||--o{ MOVEMENT : affects
  TRANSFER ||--o{ AUDIT_EVENT : records
  TRANSFER ||--o{ OUTBOX_EVENT : publishes
  PROPOSAL o|--o{ TRANSFER : generates
```

Mongo collections (embedded line arrays are logical entities, not standalone collections):

| Collection | Fields and constraints |
|---|---|
| warehouses | orgId, code, name, city, type, active, createdAt; unique(orgId,code) |
| materials | orgId, sku, name, category, uom, scale, trackingMode, active; unique(orgId,sku) |
| inventory | orgId, warehouseId, materialId, lotKey (default "UNTRACKED"), onHand, reserved, safetyStock, targetStock, version; unique compound(orgId,warehouseId,materialId,lotKey) |
| lots (optional) | orgId, materialId, lotNumber, expiry, qualityStatus; unique(orgId,materialId,lotNumber) |
| transfers | orgId, number, sourceId, destinationId, status, lines[{lineId,materialId,lotKey,qty,receivedQty}], workflowVersion, requestBy, actor metadata, reason, dueAt, etag/version, timestamps; unique(orgId,number); index(orgId,status,createdAt,_id), source/destination history indexes |
| reservations | orgId, transferId, inventoryId, quantity, status; unique(orgId,transferId,inventoryId); aggregate duplicate lines before reservation |
| movements | orgId, movementKey, transferId or adjustmentId, warehouseId, materialId, lotKey, delta, balanceAfter, actorId, createdAt; unique(orgId,movementKey); history index(orgId,materialId,createdAt,_id) |
| auditEvents | orgId, entityId, action, from,to, actorId, requestId, redacted metadata, timestamp; indexed by entity/time |
| idempotency | orgId, actorId, operation, key, payloadHash, committed response, expiresAt; unique key scope; TTL exceeds client retry window; movement/state constraints remain after expiry |
| outbox | eventId unique, type, schemaVersion, aggregateId, orgId, payload, status, leaseUntil, attempts, nextAttemptAt |
| processedEvents | consumerName + eventId unique; consumer dedup records |
| proposals | orgId, actorId, inputSnapshot, quantities, expectedVersions, expiresAt, planHash, state, appliedTransferIds, unique confirmation key |
| alerts | orgId, warehouseId, materialId, alertType, severity, evidence, state, fingerprint unique per active alert |
| agentRuns | orgId, actorId, inputRedacted, status, toolsUsed summary, evidenceRefs, proposalIds, modelId, usage, duration, failureCode |
| users/sessions | orgId, role, warehouseIds, passwordHash, active; session token hashes, expiry (TTL) |

Quantities use nonnegative safe integers in smallest supported unit; reject overflow, fractions incompatible with material scale, mixed UOM and duplicate line ambiguity. Ledger delta may be signed. Stock adjustment is a separate, permissioned command with reason and corresponding movement, not a PUT to onHand. Archive only if no active transfer and no stock; don't delete ledger-linked entities.

## 7. Transactional correctness

Invariants: onHand >= 0; 0 <= reserved <= onHand; active reservations match reserved; each completed transfer has exactly one debit and credit per consolidated line; net transfer delta per SKU/lot = 0; initial stock + adjustments + movements = current book stock. All inventory mutations use server-side authorization and validated schemas. Complete cannot succeed twice.

Use MongoDB replica set (local Docker single-node replset initialization for integration; actual Atlas for AWS). Use explicit Mongoose sessions in repository operations, or verified AsyncLocalStorage support with one transaction boundary, never nested independent transactions. Do sequential transaction operations; no Promise.all on one transaction session. Do not call network services within retryable transaction callbacks. MongoDB transaction retry behavior can rerun the function; IDs and external side effects must be safe.

### Approval concurrency

1. Validate request/actor, canonicalize lines and sort inventory IDs.
2. In transaction, compare-and-set transfer REQUESTED/version to APPROVED.
3. For each line conditional update where onHand - reserved >= requested quantity; use atomic increment reserved and version.
4. Insert reservation, audit and outbox; commit all together. If any failure, roll back entire multi-item request and return 409.

### Completion sequence

```mermaid
sequenceDiagram
  actor M as Destination manager
  participant A as Express command handler
  participant D as MongoDB transaction
  participant W as Worker
  M->>A: POST complete with idempotency key
  A->>A: Authorize and validate
  A->>D: Start transaction and check prior key
  alt Already completed with same operation
    D-->>A: Prior result
  else Eligible RECEIVED transfer and matching version
    A->>D: CAS state and verify active reservations
    A->>D: Debit source and release reserved
    A->>D: Credit destination with safe upsert
    A->>D: Insert balanced movements, audit, outbox and idempotency result
    alt All writes succeed
      A->>D: Commit
      A-->>M: Completed with ledger references
    else Any write fails
      A->>D: Abort transaction
      A-->>M: Error, no partial movement
    end
  end
  W->>D: Obtain outbox indirectly through API
  W-->>W: Process derived effects idempotently
```

If destination record is absent, upsert under unique index with bounded retry on concurrent creation; initialize quantities without conflicting update operators. Compare-and-set status/version inside the same transaction prevents duplicate completion even if caller uses a different idempotency key. Return 409 for invalid transition; repeat matching key/payload returns stored result. Different payload with same key returns 409. Revalidate actor/session on replay.

### Example

Bengaluru has 1,000 bearings, Pune 200. Request 300; approval reserves 300 so source available is 700. Dispatch and receipt do not alter book counts. Completion produces -300 and +300 ledger entries, source 700, destination 500, reserved 0. Network sum = 1,200. Cancel before dispatch restores availability without movement. A second concurrent request for 800 units cannot allocate against the 700 available.

## 8. REST contract and reusable workflow

All routes prefixed /api/v1; Zod validation, OpenAPI example responses, error codes and requestId. Session is HttpOnly Secure SameSite=Lax cookie; CSRF token or same-origin + token validation for mutation; enforce content type and authorization. Same-origin deployment avoids broad CORS. Password rate limits, payload limits, mass assignment protection, and generic auth errors. Read responses are private/no-store.

| Route | Intent |
|---|---|
| POST /auth/login; POST /auth/logout; GET /auth/me | auth |
| GET/POST /warehouses; PATCH /warehouses/:id | list/create/configure/archive |
| GET/POST /materials; GET /inventory | catalog and stock |
| POST /inventory/adjustments | stock initialization/adjustment |
| GET/POST /transfers; GET /transfers/:id | history and request |
| POST /transfers/:id/actions/:action | explicit allowlisted approve/reject/cancel/dispatch/receive/resolve/complete |
| GET /transfers/:id/timeline; GET /movements | traceability |
| GET /dashboard; GET /alerts | metrics and radar |
| POST /intelligence/simulate | deterministic read-only scenario |
| POST /intelligence/runs; GET /intelligence/runs/:id | launch and inspect AI run |
| POST /proposals; GET /proposals/:id; POST /proposals/:id/confirm | persist, review and create transfer drafts via normal request command |
| GET /events?cursor=... (optional SSE) | authorized invalidation hints; polling fallback |
| GET /health/live; GET /health/ready | liveness, dependency readiness |
| /internal/v1/... | service-authenticated outbox claim/ack, event process, scheduled scan; inaccessible via public ALB routing |

List APIs use cursor pagination on stable createdAt + _id, bounded limit (50 default/100 max), indexed filters, SKU search with escaped text or appropriate prefix index. Error envelope: { error: { code, message, requestId, details? } }; 400 invalid input, 401 unauthenticated, 403 unauthorized, 404 absent/not visible, 409 rule/version/idempotency, 429 rate limit, 503 temporary dependency. Include allowedActions per transfer from server-side policy to drive UI (still validate on action).

Reusable workflow config defines states and transitions, roles, required fields, handler ID and version. Server executes compiled allowlisted handler, not arbitrary JSON code or client-provided state changes. UI renders permitted action buttons and confirmation dialog from action metadata. Snapshot workflowVersion on transfer to avoid breaking old requests.

Shared UI: DataTable, FilterBar, StatusBadge, MetricCard, FormField, WarehousePicker, MaterialAutocomplete, QuantityInput, TransferTimeline, ConfirmAction, ErrorState, EvidencePanel, ProposalDiff, JobProgress. Use shared Zod types only for DTOs, not expose DB schemas or secrets.


## 9. Novelty: the intelligent stock rebalancing engine

### 9.1 Why this is more than a chatbot

A user shouldn't have to know which warehouse has excess stock. Detect risk automatically, compute feasible options, preview operational effects and allow approval with one click. Use math for quantities, policies for constraints, event processing for proactive detection, and AI for interpreting goals, investigating context and explaining options. This is an original combination tailored to this assessment, not a claim of patent-level novelty.

| Innovation | Real value | P1 implementation |
|---|---|---|
| Shortage radar | Discover risk before manual transfer | Scheduled/on-event scan using configured safety and targets |
| Network rebalancer | Redistribute excess without creating new risk | Deterministic feasible allocation |
| Digital what-if | See projected balances and remaining shortage before commit | Read-only simulation using same policies |
| Agentic transfer desk | Convert plain language goal into reviewed proposal | Bedrock scoped tool-calling |
| Exception investigator | Surface causes of stalled or mismatched transfers | Read only timeline, ledger, alerts and proposed actions |
| Explainable evidence | Reviewer sees why a source was selected | Machine-computed facts + AI explanation linked to actual records |
| Transfer traceability | Track materials across network | Ledger + transfer timeline |
| Policy-driven guardrails | Prevent bad suggestions and dangerous execution | Versioned reserve floor, permissions, proposal expiry, audit |

### 9.2 Risk model (honest about available data)

For warehouse w and SKU s:
- available = onHand - reserved.
- inboundConfirmed = approved/dispatched/received active quantity expected within horizon (exclude requested/cancelled/completed, mismatches flagged). Inbound is forecast only, never sellable.
- projected = available + inboundConfirmed - demandWithinHorizon. If no consumption history, demand = configured demo forecast or zero and label accordingly.
- deficit = max(0, targetStock - projected); show immediate critical alert when available < safetyStock.
- eligible donor quantity = max(0, available - max(safetyStock, demandWithinHorizon + targetRemainingBuffer)). Do not lend against unreceived inbound.
- rank severity by remaining safety shortfall and due date; use configured demo route costs and lead times, not fabricated live logistics.

MVP use per-warehouse SKU safetyStock and targetStock, no ML forecasting claim. Stretch: seeded daily demand series, moving average or EWMA evaluated against held-out days; display error and uncertainty. Avoid describing deterministic scenario projection as learned prediction.

### 9.3 Allocation algorithm

Input: organization/user scopes, SKU, destination, target quantity, candidate balances/versions, route config (cost per unit, lead time, optional capacity), due time and policy. Eliminate identical source/destination, inactive sites, unauthorized sources, insufficient eligible surplus, incompatible lot/UOM and routes beyond deadline. Sort feasible donors by a deterministic score, e.g. ascending cost in paise per unit plus lead-time weight, then warehouse code. Allocate min(remaining deficit, donor surplus, route capacity); decrement working surplus so no double allocation in the simulation. Expose quantity unmet and excluded reasons. Single destination greedy is easy to implement; do not call a greedy multi-destination plan globally optimal.

For multi-warehouse/multi-destination stretch use a min-cost flow formulation [10]:

- directed edges from donor to receiver with capacity and unit cost; supply = eligible donor excess; demand = shortage; add unmet demand arcs with a high explicit penalty; capacity and costs integer.
- minimize sum(flow * route cost) + shortage penalty, subject to flow conservation, donor limits, receiver demand and feasible lead time.
- Node-compatible LP/min-cost flow implementation or small JS successive-shortest-path solver (unit-test it); do not introduce Python merely to cite OR-Tools. Multi-SKU capacity shared across commodities requires a more complex optimizer; defer.
- Return feasibility and unmet quantities, not forced complete plans. Lead time and cost weights documented; never claim savings vs unspecified baseline.

```mermaid
flowchart LR
  S["Inventory and route snapshot"] --> C["Constraints and deficit calculation"]
  C --> F["Feasible donors"]
  F --> G["Greedy allocator or future min-cost flow"]
  G --> P["Plan plus unmet demand"]
  P --> V["Simulation: before / after / route cost / deadline"]
  V --> H["Human review"]
  H -->|confirm current version| R["Normal transfer request"]
  R -->|source approval| I["Atomic reservation"]
```

### 9.4 Concrete seeded scenario

BRG-6205, all units pieces; no incoming or demand within demonstration horizon. Pune has 80, safety 150, target 300, shortage-to-target 220. Bengaluru has 650 available and donor floor 350 (surplus 300); Chennai has 400 and floor 300 (surplus 100). Configured Bangalore→Pune cost ₹8/unit ETA 2 days, Chennai→Pune ₹12/unit ETA 3 days. Choose 220 from Bengaluru, estimated transport ₹1,760; projected Bengaluru 430, Pune 300. Chennai alternative could supply up to 100 but can't fulfill total alone. Mixed alternative 120 from Bengaluru and 100 from Chennai would cost ₹2,160, a ₹400 difference under these assumptions. Not a real logistics quote.

What-if slider sets quantity, destination target and deadline. Display donor remaining vs floor, destination projected stock, shortages remaining, estimated cost and ETA assumptions. Proposal stores exact quantities, sources, snapshot versions, policy version and expiry. Simulation changes nothing.

MVP one proposal = one draft transfer (one source/destination, multi-line optional). If optimizer yields multiple legs, P1 displays all but confirm the selected leg; stretch atomic batch draft creation using one transaction, then each transfer is independently approved. Recompute each pending leg to account for intervening reservations. Never present proposal as inventory reservation before approval.

## 10. AI orchestration architecture

### 10.1 Choose bounded tool-calling, not uncontrolled swarm

Use Bedrock Converse API with client-controlled tool execution and a typed finite-state orchestrator [11]. One orchestrator, distinct specialist capabilities, deterministic policy/optimizer, and explicit approval. Multiple LLMs passing messages to one another would add latency, cost, nondeterminism and debugging difficulty for this deadline. A specialist is a role/node, not necessarily a separately deployed agent. Reuse data and tools rather than calling the model repeatedly.

```mermaid
flowchart TB
  UI["AI desk or shortage event"] --> OR["Orchestrator: intent, actor, budget"]
  OR --> ROUTE{"Intent"}
  ROUTE -->|lookup| Q["Inventory investigator"]
  ROUTE -->|rebalance| OPT["Deterministic stock optimizer"]
  ROUTE -->|exception| E["Timeline and exception investigator"]
  Q --> EV["Evidence pack and source IDs"]
  OPT --> EV
  E --> EV
  EV --> LL["Bedrock explanation and typed proposal intent"]
  LL --> POL{"Schema and policy validation"}
  POL -->|invalid or no evidence| STOP["Clarification or safe failure"]
  POL -->|read only| RES["Answer with facts and records"]
  POL -->|proposal| P["Persist draft proposal, expiry, hash"]
  P --> H["Human review and confirm"]
  H -->|deny or expire| END["Closed without stock effect"]
  H -->|approve proposal creation| RE["Reauthorize and revalidate versions"]
  RE -->|stale| STOP
  RE -->|valid| API["Transfer request command"]
  API --> FSM["Normal role-based lifecycle"]
```

Note: confirm proposal creates REQUESTED only. A manager's explicit business approval is still required to reserve stock. Model lacks tools for approve/dispatch/receive/complete or arbitrary database queries. Forecast scan does not contact Bedrock unless insight explanation is requested. It can create an alert or recommendation (derived data), but not a transfer silently.

### 10.2 Tool catalog

| Tool | Inputs (validated, bounded) | Output |
|---|---|---|
| find_materials | phrase, maxResults | accessible SKU candidates or clarification |
| list_warehouses | search | scoped active IDs/names |
| get_inventory_snapshot | materialId, optional warehouseId | balance, reservation, version, timestamp, floor |
| list_active_transfers | materialId or warehouseId, cursor | scoped statuses/dates/quantities |
| get_transfer_timeline | transferId | ordered timeline, audit references |
| get_shortage_alerts | severity, warehouseId | risk facts, evidence timestamps |
| simulate_rebalance | SKU, destination, target qty, due time | computed plan, unmet demand, projected balances, route assumptions |
| get_policy | policy key | rule version and applied limits |
| prepare_proposal | validated simulationId and selected leg | server-created proposal bound to actor/org and snapshot, not a transfer |
| lookup_run | runId | result state and evidence refs (scoped) |

Each tool is a narrow function with Zod schema, allowlist, authorization context injected from authenticated session, scoped result size, timeout and stable structured errors. No dynamic tool names, shell, external browsing, raw Mongo query, arbitrary URL, or direct db credentials. Treat warehouse names, notes, uploaded documents and tool outputs as untrusted data rather than instructions. Do not trust model-calculated quantities; render authoritative numeric cards from optimizer output. Model can suggest a rationale but cannot substitute a modified plan.

### 10.3 Orchestrator pseudocode and job lifecycle

```typescript
for (let round = 0; round < MAX_ROUNDS; round++) {
  const response = await model.converse({
    modelId, messages, tools: allowedToolSchemas(actor),
    // include model-compatible guardrail configuration if enabled
  });
  if (response.isFinal) {
    return validateAnswerAndEvidence(response, evidence);
  }
  for (const call of response.toolCalls.slice(0, MAX_TOOLS_PER_ROUND)) {
    const parsed = toolRegistry[call.name]?.schema.safeParse(call.input);
    if (!parsed?.success) {
      appendToolError(call.id, "INVALID_TOOL");
      continue;
    }
    const result = await executeScopedTool(actor, call.name, parsed.data);
    appendToolResult(call.id, result);
    recordEvidence(result);
  }
}
return { status: "NEEDS_CLARIFICATION", reason: "Run budget exhausted" };
```

Illustrative pseudocode, not exact SDK response shapes. Bedrock client adapter handles message roles, toolUseId correlation, stopReason, tool results, structured output or JSON validation, streaming if supported. Max four inference rounds, six total tools (enforce globally), 20-30s soft limit and provider timeout, bounded tokens; queue large jobs. Read tools may run in bounded parallel only outside transactions. Cache read-only static policy metadata, not live stock authorization or mutation results. Record usage and elapsed time; redact secrets and sensitive logs. Support model throttling/unavailability via deterministic radar and manual forms. No fake AI answers; feature flag clearly reports provider unavailable.

Agent runs: QUEUED → RUNNING → SUCCEEDED / NEEDS_CLARIFICATION / FAILED / TIMED_OUT; proposal states PROPOSED → CONFIRMED / EXPIRED / REJECTED / STALE. Persist durable result and proposal before response; retry read-only work, dedup proposal creation. User can reload run and review. Model inference is never inside business transaction. Use logical role prompts: analyst, planner, investigator, presenter, but only invoke model for interpretation or explanation.

### 10.4 Human-in-the-loop

1. Server computes plan from a snapshot; stores immutable canonical hash and actor, expiry (e.g. 10 min), versions.
2. UI shows exact source, destination, items, quantities, projected balances, costs and assumptions, approval wording.
3. User confirms stored proposal by ID/hash with idempotency key; no arbitrary edited JSON. For edits, rerun simulation and create new proposal.
4. In transaction reauthorize actor, check expiry/policy/version/fresh feasibility; mark proposal confirmed and create REQUESTED transfer atomically. If stale, regenerate and require new confirmation.
5. Source manager approves through normal reserve command; current stock is checked again. Completion never automatic.
6. Record auditable proposal lineage, tool names, candidate evidence and outcome, not hidden model reasoning.

```mermaid
sequenceDiagram
  actor U as Operator
  participant O as AI orchestrator
  participant M as Bedrock
  participant T as Scoped tools
  participant A as Domain API
  U->>O: Rebalance bearings for Pune by Friday
  O->>M: Intent and allowed tool schemas
  M-->>O: Tool requests
  O->>T: Resolve IDs and inspect stock
  T-->>O: Current scoped records with versions
  O->>T: Simulate feasible allocation
  T-->>O: Computed plan and constraints
  O->>M: Evidence for explanation
  M-->>O: Explanation with references
  O->>A: Save immutable proposal
  O-->>U: Show proposed transfer and trade-offs
  U->>A: Confirm proposal ID + hash
  A->>A: Check actor, expiry, stock versions and idempotency
  A-->>U: REQUESTED transfer or stale-plan warning
```

### 10.5 What about LangGraph, Bedrock Agents, AgentCore or Step Functions?

| Option | When to use | Decision |
|---|---|---|
| Typed Node graph + Converse tool calling | Limited workflow, 24h, TypeScript and precise permissions | P1 recommended |
| LangGraph.js | Durable multi-node graph/checkpoints if complex repeated investigation is required | Optional replacement for custom graph; do not run both |
| Bedrock Agents/AgentCore | Managed agent/tool infrastructure at larger scale | Future; verify region/model/access, integrate via same scoped API |
| Step Functions Standard | Durable multi-day approvals and external integrations with callback/resumption | Future; approval belongs to transfer DB state, not only state machine |
| ML demand predictor | Real consumption history and evaluation | Future; don't claim prediction without data |

### 10.6 Evidence-grounded UI and evaluation

Answer displays tool result timestamps and actual record links (warehouse, SKU, transfer, simulation). Tool errors trigger "insufficient evidence" rather than guessing. Guardrails may filter sensitive or malicious input [12] but are not an authorization mechanism. Verify supported model/region and permissions before building UI; choose low-cost tool-capable model available in account. Use model routing only if needed; no vector database for structured operational data. Optional RAG for SOP documents later, with tenant-scoped retrieval and grounded citations, not balance computations.

Test: ambiguity ("move bearings" with two SKUs), unauthorized warehouse, stale plan, insufficient supply, deadline impossible, prompt injection in note, repeated confirmation, malformed tool request, model timeout. Mock provider using canned tool-call transport for deterministic CI; live smoke test actual Bedrock separately. Track tool success, valid proposals, zero unauthorized calls, zero ungrounded numeric claims on curated eval cases; report sample size and real results.

## 11. Event-driven reliability and real-time UX

Write outbox records within stock transaction. Worker claims with lease via internal API; publisher sends to SQS only after commit and marks sent after successful publish. Crash between publish and mark can duplicate events. SQS standard is at-least-once; consumer uses unique consumer+event ID and commits dedup marker with projection update. For order-sensitive projections compare aggregate version or recompute authoritative current state; do not assume queue ordering. Delete message only after success; retry transient failures with backoff, use redrive DLQ after bounded attempts. Manual replay after fixing cause. Audit/ledger already synchronous, never depends on worker. No external notifications within transaction.

```mermaid
flowchart LR
  TX["Domain transaction"] --> O[("Outbox event")]
  O --> P["Lease and publish"]
  P --> Q["SQS"]
  Q --> C["Idempotent consumer"]
  C --> R["Analytics / risk projection"]
  C --> I["Client invalidation"]
  C -. repeated failure .-> D["DLQ"]
  D -. reviewed replay .-> Q
```

Event envelope: eventId, orgId, aggregateType/id, aggregateVersion, eventType, schemaVersion, occurredAt, requestId, payload. Examples TransferRequested, StockReserved, TransferDispatched, TransferReceived, TransferCompleted, ReservationReleased, StockAdjusted, DiscrepancyOpened, ProposalConfirmed. Do not put sensitive data in events. Realtime P1: TanStack Query polling every 5–10 sec on active detail and dashboard; optionally authenticated SSE with reconnect + heartbeat, cursor and event ID dedup. Multiple API replicas need shared event source, not an in-memory emitter as sole delivery. UI refetches authoritative state on event. Do not claim websocket/SSE unless shipped.

## 12. AWS deployment — practical and scalable

Primary design: AWS ECS Fargate separate web and API services plus worker task; ECR images; ALB routes /api/* to API and remaining paths to Next.js; same hostname; AWS-managed logs; Atlas on AWS for genuine MongoDB. Start with one task per service for demo, not production HA. Use a registered domain + ACM certificate with HTTPS ALB when available. ECS tasks use private subnets across AZs, SGs restrict ingress from ALB, outbound via NAT or appropriate endpoints. Atlas IP allowlist stable NAT EIP for MVP, TLS and least-privilege db user; private endpoint if cluster/tier and network support. No 0.0.0.0/0 database rule. Document DB backup/recovery tier choices.

If no domain: CloudFront default HTTPS hostname in front of ALB; forward all required headers/cookies/query and methods, disable cache for application/API. Restrict ALB to CloudFront managed origin-facing prefix list and secret origin header; default action 403 [13]. Without matching origin cert, HTTP between CloudFront and ALB is demo trade-off only (never represent it as end-to-end TLS); use owned domain + HTTPS origin for production. Consider CloudFront VPC origin if supported and configured. ALB listener does not publicly route /internal; internal worker reaches private API target via service discovery, separate internal listener/SG or private service endpoint; use service token/IAM-signed auth even on private path. For simple deployment worker can be colocated with API process using local adapters, and still maintain code/service boundary. Choose one validated path and avoid spending deadline chasing all AWS services.

```mermaid
flowchart TB
  U["Reviewer browser"] -->|HTTPS| E["Route 53 + ACM or CloudFront default domain"]
  E --> L["Application Load Balancer"]
  subgraph VPC["AWS VPC"]
    L -->|UI paths| W["Fargate: Next.js"]
    L -->|API paths| A["Fargate: Express"]
    K["Fargate worker"] -->|private service route| A
    W -->|internal SSR API when needed| A
    A --> N["NAT or supported private endpoints"]
    K --> N
  end
  N --> M[("MongoDB Atlas on AWS")]
  N --> B["Bedrock Runtime"]
  N --> Q["SQS and DLQ"]
  CI["GitHub Actions OIDC"] --> R["ECR images"]
  R --> W
  R --> A
  R --> K
  SEC["Secrets Manager / SSM and IAM"] --> A
  SEC --> K
  A --> CW["CloudWatch"]
  W --> CW
  K --> CW
```

Deployment checklist:
- Hour 0: verify account, budget alarms, AWS region and Bedrock permissions/model, ECR/ECS/ALB quotas, Atlas tier/connection and DNS/certificate choice. Bedrock model availability is region/account-specific; configure separate AI region only if approved and appropriate.
- Docker compose local: web, API, worker, Mongo replica set. Health checks, seeded fictional inventory and demo accounts; don't ship passwords in source or build layers. Demo login credentials in README according to assessment; scope them to synthetic data and rotate/disable after review. Never expose operational secrets.
- Docker builds: multi-stage Next standalone output, Express compiled JS, worker; non-root; env injection runtime, no secret in NEXT_PUBLIC variables.
- IaC: AWS CDK TypeScript or minimal Terraform/CloudFormation. Create VPC/subnets/SG, ECR, IAM execution/task roles, ALB target groups/health, ECS services, log groups, SQS/DLQ, secrets references; keep Atlas provisioning documented separately.
- IAM role per workload; web no Bedrock/DB perms, API Bedrock invocation on chosen model and relevant queue operations only, worker limited queues and internal scoped API, execution role ECR and logs/secrets. No production admin IAM policy.
- GitHub Actions: lint/typecheck, unit, replica-set integration, build; OIDC deploy from protected branch, push immutable commit SHA images, deploy and wait for healthy ECS service; smoke test live URL and rollback previous task revision on broken health.
- Health: /health/live trivial; /health/ready DB connectivity; AI outage does not mark domain API unhealthy. CloudWatch metrics API errors, p95 latency, active queue depth, oldest message, DLQ, worker errors and AI token usage. Correlation requestId/eventId/transferId, redact secrets/PII.
- Budget: ECS/ALB/NAT/Atlas/Bedrock may incur charges even when idle. Review AWS calculator, quotas and billing alarms; budget alarms are not hard caps. Scale down and later delete after evaluation, preserving repo and data exports. Do not promise free tier or cost without account/region details.
- Backup: seed repeatable demo; snapshot or export before destructive migration; restore rehearsal if possible. No test scripts destructive against live demo. Keep AWS data access private and credentials rotated.

If full Fargate provisioning is blocked by access/time, fallback AWS single EC2 with Docker Compose, reverse proxy, HTTPS certificate/domain (or restricted CloudFront frontend with documented origin limitations), Atlas on AWS, logs and same Docker image. Not HA, document topology. Deploy a simple working version by hour 16–18 at latest; not an excuse to substitute Vercel/Render unless user explicitly changes AWS requirement.

## 13. Security and correctness checklist

- Reject user-supplied role/organization/warehouse access bypass; enforce permissions in all queries and mutations, internal and AI tools included. No public internal endpoints.
- Set Secure HttpOnly cookie, rotate login session, logout revocation, CSRF check; no JWT/localStorage by default. Use Helmet, body limits, rate limits, input validation, same-origin URL policy, sanitized rendering.
- Strict schema and allowlist for Mongo operators, no arbitrary model-generated filters; escape search input. No eval or generated application code execution.
- No risky inventory mutation without validated human intent and explicit authorization. Require dispatched/received evidence, validate status/version.
- No untrusted markdown HTML rendering, no prompt-injected note actions. Bedrock guardrails supplement, not replace, business logic.
- Store only operational demo data; no actual ZETWERK credentials, suppliers, logos or confidential documents. Audit log append-only application permissions; not cryptographically tamper-proof. Restrict DB app roles and backups.
- Rate limit AI per actor, cap inference rounds/usage, fail gracefully, persist redacted evidence. Use secrets management and rotate keys.
- Verify AWS isolation and GitHub secret scanning; commit env.example only. No provider access keys in browser.
- Concurrency and error paths are acceptance criteria, not stretch.

## 14. Test strategy and measurable acceptance

| Test | Expected |
|---|---|
| Warehouse create and valid opening adjustment | stock and ledger created; positive quantity validated |
| Multi-line requested transfer | no change to onHand/reserved |
| Approve 80 of 100, concurrent approve another 80 | one success only; available 20 |
| Multi-line approval with one insufficient line | no reservation for any line |
| Unauthorized/mismatched warehouse actor | 403; no writes |
| Dispatch before approval or completion before receipt | 409; no writes |
| Cancel approved, retry cancel | release once; no stock move |
| Discrepancy receipt | hold status and reservation; no reconciliation until resolved |
| Complete 300 from 1000 to 200 | 700 and 500, balanced ledger, reserved cleared |
| Duplicate completion same/different key | previous success or 409; never another debit |
| Inject failure after debit | source/dest/status/ledger all rolled back |
| Concurrent destination upserts | one unique balance, correct total |
| Ledger replay property | initial+adjustments+movements equals current balance |
| Transfer CSV/history filter and pagination | scoped correct ordered results |
| Proposal stale on concurrent reservation | confirm rejected and refresh offered |
| AI unauthorized read/write or prompt injection | no extra permissions; no hidden writes |
| Bedrock timeout | explicit unavailable; manual route operational |
| Duplicate event delivery or crash after publish | one projection effect; retry safe |
| Live deployed E2E | reviewer can complete flow from clean session |

Use unit tests for FSM, policy, optimizer and invariants; API integration against real replica set; Playwright end-to-end for all five assignment features. Seed 10k historical transfers optionally; measure p50/p95 latency and list paging under stated environment, not fictional benchmark. Suggested demo targets: no invariant failures, no duplicate ledger, p95 scoped list < 500 ms on seeded dataset if measured, AI response < 30 s or asynchronous result. These are targets, not achieved benchmarks.

## 15. Repository and ownership

```text
relay/
  apps/
    web/src/app/{dashboard,warehouses,materials,inventory,transfers,intelligence,audit}
    web/src/components/{ui,forms,tables,workflow,intelligence}
    api/src/
      modules/{warehouse,catalog,inventory,transfer,audit,identity,analytics,intelligence}
      modules/transfer/{domain,application,infrastructure,http}
      platform/{workflow,uow,events,authorization,logging,errors}
      integrations/{bedrock,sqs}
    worker/src/{publisher,consumers,scans}
  packages/
    contracts/        # DTOs, events, Zod schemas, workflow metadata
    policies/         # deterministic shared server-side pure functions
    config/           # lint/tsconfig; env validation
  infra/              # AWS IaC, deployment docs
  tests/{unit,integration,e2e,ai-eval}
  docs/{HLD.md,LLD.md,API.md,ADR/,DEMO.md}
  docker-compose.yml
  .github/workflows/{ci.yml,deploy.yml}
  .env.example
  README.md
```

Architecture decision records (ADR): 001 consistency boundary vs split microservices; 002 completion-only book semantics; 003 transaction/session strategy; 004 ledger+idempotency; 005 event delivery and CQRS-lite; 006 stock optimizer and forecast assumptions; 007 bounded AI authority; 008 AWS deployment/cost trade-offs; 009 MONGODB Atlas vs DocumentDB compatibility; 010 deadline scope and deviations.

## 16. Build order: 24-hour deadline

Treat phases as hard gates and prioritize manual deployed flow over optional AI. Plan assumes developer familiarity with MERN, AWS account and model access; timing is an estimate.

| Hours | Epic | Exit criterion |
|---|---|---|
| 0–1 | Repository, env, AWS/Atlas/Bedrock preflight, Docker seed | lint/build, DB replset and cloud credentials verified; choose deployment path |
| 1–4 | Domain API: warehouse/material/inventory/adjustments, auth | create warehouses and stocks from API; ledger and permissions |
| 4–7 | Transfer FSM, reservations, Mongo atomic completion, audit | all core API tests including race and retry pass |
| 7–11 | Next.js UI for warehouses, inventory, requests, detail/history | reviewer completes mandatory flow locally |
| 11–13 | Traceability dashboard and seed; polish error states | stock ledger and status timeline visible |
| 13–16 | AWS deploy baseline, CI, smoke, README draft | functional HTTPS live URL, repo with setup and seed |
| 16–18 | Shortage radar + deterministic optimizer + scenario preview | sample seeded Pune rebalancing demonstrable |
| 18–20 | Bedrock orchestrator + scoped tools + reviewed proposal | live demo or feature-flagged graceful fallback; tests |
| 20–21 | Event worker, analytics invalidation or optional SSE | only if baseline stable; outbox retry test |
| 21–23 | QA, concurrency, authorization, AI eval and demo recording | verify deployed flow and actual test output |
| 23–24 | Submission freeze, README links and final review | URL, repo, test flow, architecture, trade-offs and limitations |

Cut line: if hour 13 is missed, simplify dashboard/roles/polish but preserve correctness; if hour 18 cloud is not live, stop innovation until deployed. If Bedrock access fails, ship deterministic rebalancer and clearly label AI unavailable, with documented integration/eval (do not claim working agent). Keep outbox local if SQS provisioning fails. No partial receipt, full tenant UI, OCR, Kubernetes, Kafka or vector DB unless all core gates pass.

## 17. Final submission checklist

- Live AWS URL with secure login and synthetic demo credentials that reviewer can use.
- Public/accessible GitHub repository only if assessment requires; ensure no secrets or proprietary code.
- README: overview, requirements mapping, screenshots, architecture Mermaid, local setup with exact commands, seed/demo roles, API docs, test commands and actual results, AI provider configuration, deployment and known limitations.
- Demo flow: create 2 warehouses + material; opening quantity; create request; approve; dispatch; receive; complete; view balances and history; run race/replay; open intelligence preview and confirm proposed draft; show human approvals.
- HLD and LLD, ADRs, indexes and cloud deployment; seed data marked synthetic. No claim that ZETWERK uses our precise architecture.
- If time permits 2–3 minute screen recording: mandatory features first, then intelligence and tests. Clearly label implemented vs planned.
- Final check: transfer list updates, stock only updates on completion, no double-stock, browser reload works, no process depends on AI API for required flow, logs sanitized.

## 18. Research references

Company and workflow:
1. ZETWERK Red Herring Prospectus, glossary, PDF page 23: https://www.morganstanley.com/content/dam/msdotcom/en/indiaofferdocuments/pdfs/Zetwerk_Manufacturing_Businesses_Limited_Red_Herring_Prospectus.pdf#page=23
2. Official technology overview: https://www.zetwerk.com/technology/
3. Platform Engineer JD, third-party job-board copy: https://devsunite.com/jobs/zetwerk-software-development-engineer-1-platform-bangalore-jul2026
4. SDE-1 recruitment via Accel job board: https://jobs.accel.com/companies/zetwerk/jobs/56290806-software-development-engineer-1
5. Historical SDE-1 architecture requirements: https://cutshort.io/job/SDE-1-Bellandur-Bengaluru-Bangalore-Zetwerk-Manufacturing-Businesses-3SqAfwOf
6. Founder interview, AI and internal integration: https://www.tigerfeathers.in/p/zetwerk-built-different
7. ZETWERK managed inventory: https://www.zetwerk.com/capabilities/
8. Microsoft Dynamics transfer orders: https://learn.microsoft.com/en-us/dynamics365/intelligent-order-management/integrate-transfer-orders
9. ERPNext goods in transit: https://docs.frappe.io/erpnext/how-to-manage-material-transfers-and-goods-in-transit

Implementation:
10. Google OR-Tools minimum cost flow explanation (algorithm reference, not required dependency): https://developers.google.com/optimization/flow/mincostflow
11. Bedrock tool use: https://docs.aws.amazon.com/bedrock/latest/userguide/tool-use.html
12. Bedrock Guardrails: https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-how.html
13. CloudFront restrict ALB access: https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/restrict-access-to-load-balancer.html
14. ECS load balancing: https://docs.aws.amazon.com/AmazonECS/latest/developerguide/service-load-balancing.html
15. Fargate architecture: https://docs.aws.amazon.com/AmazonECS/latest/developerguide/AWS_Fargate.html
16. Next.js self-hosting: https://nextjs.org/docs/app/guides/self-hosting
17. Mongoose transactions: https://mongoosejs.com/docs/transactions.html
18. ERPNext stock-entry source (GPLv3; architectural reference, no copying): https://github.com/frappe/erpnext/blob/develop/erpnext/stock/doctype/stock_entry/stock_entry.py

This document is an implementation plan, not a deployed application, completed security audit or performance report. Cloud service availability, charges, model access and package compatibility must be verified in the actual account. All sample data, costs, warehouse names and projections are fictional demonstration inputs.


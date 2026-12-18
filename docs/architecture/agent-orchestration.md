# Agent orchestration

## Graph

```mermaid
flowchart TB
  IN["User request + server-derived context<br/>(alert / transfer / material / warehouse)"] --> RED["Redact emails, phones, secrets"]
  RED --> BUD{"Policy: AI enabled?<br/>daily token budget?<br/>per-user rate limit?"}
  BUD -->|no| REF["503 AI_UNAVAILABLE / 429"]
  BUD -->|yes| SUP["ROUTE · Supervisor<br/>forced tool: route_request"]
  SUP -->|UNSUPPORTED| DET["Deterministic refusal<br/>(no tools)"]
  SUP --> SPEC["SPECIALIST loop<br/>role prompt + allowlisted tools"]
  SPEC -->|"tool_use"| GATE{"Tool allowed for this specialist?<br/>Zod input valid?<br/>tool budget left?"}
  GATE -->|no| ERR["toolResult error · step REJECTED/ERROR"]
  GATE -->|yes| RUN["Execute with user's scope<br/>(AGENT channel) · timeout"]
  RUN --> EVD["Evidence E1..En<br/>(authoritative data)"]
  ERR --> SPEC
  EVD --> SPEC
  SPEC -->|"present_findings or budget reached"| PRES["PRESENT · forced present_findings"]
  PRES --> VAL["VALIDATE<br/>citations exist · numbers grounded · redact unverified"]
  VAL --> OUT["Run: SUCCEEDED / NEEDS_CLARIFICATION<br/>answer · evidence · proposals · trace"]
  SPEC -. "provider error / timeout" .-> FAIL["FAILED / TIMED_OUT with reason"]
```

Budgets (policy-controlled): model calls per run (default 6), tool calls (10), run timeout (60 s), tool timeout (15 s), tokens per call (1,500), daily org token budget.

## Specialists and tools

| Specialist | Tools |
|---|---|
| Inventory Intelligence | find_materials, list_warehouses, get_inventory_snapshot, get_shortage_alerts, list_active_transfers, get_transfer_policy |
| Optimization | find_materials, list_warehouses, get_inventory_snapshot, simulate_rebalance, compare_transfer_options, get_transfer_policy, prepare_transfer_proposal |
| Transfer Planning | find_materials, list_warehouses, get_inventory_snapshot, simulate_transfer, simulate_rebalance, get_transfer_policy, prepare_transfer_proposal |
| Exception Investigation | list_active_transfers, get_transfer_timeline, list_discrepancies, get_shortage_alerts, query_records, find_materials, list_warehouses, draft_transfer_action |
| Traceability | find_materials, list_warehouses, trace_material, get_transfer_timeline, query_records, list_active_transfers |
| Task Desk | find_materials, list_warehouses, get_inventory_snapshot, list_active_transfers, get_transfer_timeline, get_transfer_policy, draft_transfer_request, draft_stock_adjustment, draft_transfer_action |
| Operations Copilot | get_operations_overview, get_shortage_alerts, list_active_transfers, list_discrepancies, query_records, get_agent_run |

(Inventory Intelligence also has `query_records`; Transfer Planning also has `draft_transfer_request`.)

Every tool: Zod input schema (sent to the model as JSON Schema), validation before execution, the signed-in user's role and warehouse scope, bounded result sizes, structured output with `display` strings, stable error codes (`NOT_FOUND`, `INSUFFICIENT_STOCK`, …), per-call timeout, a trace step, and **driver-level capture of every database operation it performs**. No tool can mutate stock or workflow state: `prepare_transfer_proposal` references a stored plan, and `draft_*` tools only store an action draft for human approval.

## Drafted actions and dynamic approval (ADR 0014)

```mermaid
sequenceDiagram
  actor OP as Operator (PNQ-01)
  participant O as Orchestrator
  participant M as Model
  participant D as Draft service
  actor MG as Pune manager
  participant C as adjustStock (unchanged use case)
  OP->>O: "Report 4 damaged BRG-6205 at Pune"
  O->>M: route_request → TASK_EXECUTION
  M-->>O: find_materials, list_warehouses
  M-->>O: draft_stock_adjustment(PNQ-01, BRG-6205, DAMAGE_WRITE_OFF, 4)
  O->>D: validate payload (same Zod contract) · preview 80 → 76 · route
  D->>D: permissions.adjustStock(operator) = false → ESCALATED to users who pass it
  D-->>O: draft PENDING (no stock change) · audit ai.action.drafted (AGENT)
  O-->>OP: answer + approval card "Routed for approval"
  MG->>D: Approve & execute (sidebar badge → Approvals inbox)
  D->>D: CAS PENDING→EXECUTING · payload hash · expiry
  D->>C: run as Pune manager (USER channel, idempotency key = draft id)
  C-->>D: ledger −4 by manager, audit, outbox
  D-->>MG: EXECUTED · "PNQ-01 now 76 on hand"
```

Routing rules: `SELF` when the requester passes the permission check (only they approve, 30 min); otherwise `ESCALATED` to every active user who passes it (24 h); removals above 20 % of on-hand require an operations admin; transfer steps use `authorizeTransition`. Stale drafts (transfer version moved) fail with `VERSION_CONFLICT` and change nothing.

## Query transparency and natural-language queries

- Tool runs execute inside an `AsyncLocalStorage` scope; Mongoose's collection debug hook appends `{collection, operation, query, options, write}` for each operation. Runs persist, per tool step, the model's parameters, these operations, the returned fields and record count; the UI shows them under *How this answer was built*.
- `query_records` is a typed query language (entity, allowlisted filters incl. `lastDays`, optional `groupBy` + `count|quantity`). The server resolves codes/SKUs, rejects unknown values, injects org and warehouse scope, caps results, refuses cross-unit sums, and returns the compiled query with the rows.
- `trace_material` returns origin, ledger movements with actors and transfer numbers, dispatch/receipt custody events and discrepancies.

## Providers

Bedrock Converse (production), Ollama `/api/chat` (local development, `AI_PROVIDER=ollama`, labelled as local in the UI and run records), Scripted (tests only).

## Human-confirmed execution

```mermaid
sequenceDiagram
  actor U as Operator
  participant O as Orchestrator
  participant M as Bedrock
  participant T as Scoped tools
  participant P as Proposal service
  participant TR as Transfer command
  U->>O: "Find the most suitable warehouse to replenish Pune"
  O->>M: route_request
  M-->>O: REBALANCE
  O->>M: specialist turn (tools)
  M-->>O: find_materials + list_warehouses
  O->>T: execute (user scope)
  T-->>O: evidence E1, E2
  M-->>O: simulate_rebalance(materialId, destination)
  O->>T: deterministic optimiser → plan (stored with inventory versions)
  M-->>O: prepare_transfer_proposal(planId, [0])
  O->>P: proposal (hash, expiry, rationale) — no transfer, no reservation
  M-->>O: present_findings (cites E3, E4)
  O-->>U: verified answer + proposal card
  U->>P: Confirm (planHash, Idempotency-Key)
  P->>P: re-authorise · expiry · fresh availability vs floor · policy
  P->>TR: createTransferInTx → REQUESTED (same transaction)
  Note over TR: source manager approval still required
```

## Guardrails against prompt injection and hallucination

- The tool surface has **no mutation capability**: the most a compromised model can do is create a draft, which a person with authority must approve after seeing its impact.
- Free text from records is bounded, control characters stripped, and labelled `untrustedNote`/`untrustedNotes`; prompts say tool data are not instructions.
- Unknown tool names (e.g. `approve_transfer`) are rejected without execution and visible in the run trace.
- Numbers in model prose that are not present in evidence are redacted (`‹unverified›`) and listed as grounding issues; the UI shows a verification badge.
- Context passed from the page is **server-derived** from ids, never client-supplied text.

## Evaluation

| Suite | Scope | Result |
|---|---|---|
| `packages/ai-orchestration/src/orchestrator.test.ts` | graph behaviour with fake tools: routing, citations, grounding, disallowed tools, invalid input, tool/run budgets, tool timeout, provider failure, unsupported goals, Bedrock error mapping, output repair, Ollama adapter | 14/14 pass |
| `apps/api/test/ai-actions.test.ts` | drafts change nothing; escalation to the right approvers; large write-off → admin; execution as approver; double approval; stale, expired and withdrawn drafts; receipt with damage → DISCREPANCY; execution-claim headline correction; scoped compiled queries; driver-captured operations; traceability | 14/14 pass |
| `apps/api/test/ai-evaluation.test.ts` | 13 scenarios with **real tools, authorization and database**: golden rebalance, human confirmation, ambiguous SKU, out-of-scope transfer, insufficient stock + fabricated plan, prompt injection in notes, hallucinated numbers, invalid tool input, unsupported goal, provider failure (+ deterministic fallback works), expired proposal + duplicate confirmation, permissions/disabled provider, prompt redaction | 13/13 pass — `docs/benchmarks/ai-evaluation.json` |

All automated evaluation uses deterministic scripted model turns. It proves the safety envelope, not live model quality. Live Bedrock verification steps are in the deployment guide (`POST /api/v1/ai/status/check`, then the demo prompts).

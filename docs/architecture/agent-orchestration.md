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
| Exception Investigation | list_active_transfers, get_transfer_timeline, list_discrepancies, get_shortage_alerts, find_materials, list_warehouses |
| Operations Copilot | get_operations_overview, get_shortage_alerts, list_active_transfers, list_discrepancies, get_agent_run |

Every tool: Zod input schema (sent to the model as JSON Schema), validation before execution, the signed-in user's role and warehouse scope, bounded result sizes, structured output with `display` strings, stable error codes (`NOT_FOUND`, `INSUFFICIENT_STOCK`, …), per-call timeout, and a trace step. None can mutate stock or workflow state; `prepare_transfer_proposal` only references a stored plan by id and leg index.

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

- The tool surface has **no mutation capability**, so a compromised model cannot cause stock movement.
- Free text from records is bounded, control characters stripped, and labelled `untrustedNote`/`untrustedNotes`; prompts say tool data are not instructions.
- Unknown tool names (e.g. `approve_transfer`) are rejected without execution and visible in the run trace.
- Numbers in model prose that are not present in evidence are redacted (`‹unverified›`) and listed as grounding issues; the UI shows a verification badge.
- Context passed from the page is **server-derived** from ids, never client-supplied text.

## Evaluation

| Suite | Scope | Result |
|---|---|---|
| `packages/ai-orchestration/src/orchestrator.test.ts` | graph behaviour with fake tools: routing, citations, grounding, disallowed tools, invalid input, tool/run budgets, tool timeout, provider failure, unsupported goals, Bedrock error mapping | 11/11 pass |
| `apps/api/test/ai-evaluation.test.ts` | 13 scenarios with **real tools, authorization and database**: golden rebalance, human confirmation, ambiguous SKU, out-of-scope transfer, insufficient stock + fabricated plan, prompt injection in notes, hallucinated numbers, invalid tool input, unsupported goal, provider failure (+ deterministic fallback works), expired proposal + duplicate confirmation, permissions/disabled provider, prompt redaction | 13/13 pass — `docs/benchmarks/ai-evaluation.json` |

All automated evaluation uses deterministic scripted model turns. It proves the safety envelope, not live model quality. Live Bedrock verification steps are in the deployment guide (`POST /api/v1/ai/status/check`, then the demo prompts).

# ADR 0014 — Copilot actions with human approval, query transparency, local inference

- Status: Accepted (extends ADR 0008)

## Context

Operators asked for the copilot to *do* routine work from the chat — raise a transfer request, report damaged stock, record a receipt with damaged units, take workflow steps — with approval in the conversation itself, and to show exactly what data an answer was built from. The build machine's AWS account cannot invoke Bedrock models (`ValidationException: Operation not allowed` on every model and region; model authorization `NOT_AUTHORIZED`), so live inference needed a second, honest option for development.

## Decision

**Action drafts, never actions.** Three tools — `draft_transfer_request`, `draft_stock_adjustment`, `draft_transfer_action` — validate the exact command payload against the same Zod contract the HTTP API uses, preview stock impact (before → after, safety-stock warnings), and store an `ai_action_drafts` record. They change no inventory or workflow state. A person approves the draft; the server then runs the **existing use case** (`createTransfer`, `adjustStock`, `executeTransferAction`) **as that person** (`USER` channel), with the draft id as idempotency key. Permissions, workflow transitions, stock checks, CAS versions, transactions, ledger, audit and outbox behave exactly as on the manual screens.

**Dynamic approval routing** is computed from the domain's own authorization functions, not from prompt text:

| Situation | Routing |
|---|---|
| Requester may perform the action | `SELF` — only the requester can approve (30-minute window) |
| Requester may not (e.g. operator reporting damage) | `ESCALATED` — every active user for whom the permission check passes, excluding the requester (24-hour window); shown in their *Approvals* inbox and sidebar badge |
| Write-off or issue removing > 20 % of on-hand | `ESCALATED` to operations admins only, even when a manager asks |
| Transfer workflow step | whoever `authorizeTransition` allows (e.g. source manager for approve, destination for receive) |

Drafts are optimistic: a transfer action stores `expectedVersion`; if the transfer moved on, approval fails with `VERSION_CONFLICT` and the draft is marked `FAILED` — nothing changes. Drafts carry a payload hash checked at approval, expire, can be withdrawn by the requester or rejected by an approver, and every transition is audited (`ai.action.drafted` on the `AGENT` channel, `ai.action.approved|rejected|withdrawn|failed` on the person's).

**Query transparency.** Every tool runs inside an `AsyncLocalStorage` scope; Mongoose's collection-level debug hook records each operation (collection, method, filter/pipeline, options, read/write) into that scope. Runs store, per tool step: the model-chosen parameters, the captured operations, the fields and record count returned to the model. The UI's *How this answer was built* panel renders them. This is captured at the driver boundary, so it shows what actually ran — including the server-injected organisation and warehouse-scope filters — not the model's description.

**Natural language → query, safely.** `query_records` exposes a small typed query language (entity ∈ transfers, movements, inventory, alerts, audit; allowlisted filters; optional group-by and count/quantity metric). The server resolves codes/SKUs to ids, rejects unknown enum values instead of guessing, always adds organisation and warehouse scope, caps results, refuses to sum quantities across different units, and returns the compiled query alongside the rows. The model never writes MongoDB syntax. `trace_material` returns chain of custody (origin, ledger movements with actors, dispatch/receipt events, discrepancies) from the existing traceability service. A dedicated **Traceability** specialist and a **Task Desk** specialist were added to the supervisor's routes.

**Validator additions.** Numbers in the user's own prompt and in tool parameters count as grounded (so "last 30 days" is not redacted). If a run produced drafts and the headline claims execution ("approved", "created", "written off" …) without pending wording, the headline is rewritten to "Awaiting approval — …" and the correction is listed as a grounding issue. Structural slips from smaller models (findings as a string, evidence ids as one string) are normalised before strict schema validation; no content or citations are invented.

**Local inference adapter.** `OllamaProvider` (Ollama `/api/chat`, native tool calling, `think: false`) is selectable with `AI_PROVIDER=ollama` for development. Runs are labelled `provider=ollama` with the local model id; the UI says "Local model (Ollama)". Ollama has no `tool_choice`, so forced tools are emulated by offering only that tool plus an instruction, accepting a JSON object from text as a last resort (still schema-validated). Run time budgets have a 240 s floor for this provider and the model is preloaded at API start. Bedrock remains the production adapter; nothing in the deployment path uses Ollama.

## Consequences

- The copilot can now cause state changes, but only through a person's click, under that person's authority, through the unchanged command layer. "An LLM never approves, dispatches, receives or completes a transfer" still holds: it can only describe the step.
- Approval cards are the single place the impact is shown before execution; impacts are computed server-side from current balances, and the command re-checks everything at execution time.
- Query capture adds one function call per database operation inside tool runs only; outside a tool scope the hook returns immediately.
- Evidence: `apps/api/test/ai-actions.test.ts` (14 tests), orchestration unit tests for repair and the Ollama adapter, and live runs against `qwen3.5:9b` recorded in `docs/TESTING.md`.

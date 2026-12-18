# ADR 0008 — Bounded agentic AI: typed supervisor/specialist graph over the Bedrock Converse API

- Status: Accepted

## Decision

- **One orchestrator, logical specialists.** A small typed state machine (`packages/ai-orchestration/src/orchestrator.ts`): `ROUTE` (supervisor forced to call `route_request`) → `SPECIALIST` (Inventory Intelligence, Optimization, Transfer Planning, Exception Investigation or Operations Copilot, each with its own role prompt and **allowlisted tool subset**) → forced `PRESENT` (`present_findings` structured output) → deterministic `VALIDATE`. Specialists are graph nodes, not separate deployments. LangGraph.js was not adopted: the graph is linear and short, and a 300-line typed implementation keeps every transition, budget and failure explicit and testable. Only one orchestration approach exists in the codebase.
- **Provider port** with two adapters: `BedrockConverseProvider` (client-side tool execution, toolChoice, timeouts, error mapping) and `ScriptedProvider` (tests/evaluation only; not selectable by configuration; runs are labelled `scripted`).
- **Tools** (14) are narrow functions with Zod input schemas (JSON Schema generated for the model), run with the **signed-in user's role and warehouse scope on an `AGENT` channel**. No tool can approve, dispatch, receive, complete, cancel, adjust stock or change permissions; unknown/disallowed tool names are rejected and logged as `REJECTED` steps; invalid inputs are returned to the model as errors without execution.
- **Budgets:** max model calls, tool calls, per-tool and per-run timeouts and a daily org token budget come from the versioned policy; per-user rate limiting on run creation.
- **Grounding:** every number ≥ 10 in the model's text must appear in tool evidence (raw, display-formatted or paise→rupee converted); unverified figures are **redacted** and listed. Findings must cite evidence ids that exist. The UI renders authoritative numbers from evidence cards, never from model prose.
- **Human in the loop:** the model can only call `prepare_transfer_proposal(planId, legIndexes)`; quantities come from a stored deterministic plan. A signed-in person confirms with the plan hash; the server re-authorises, checks expiry and fresh feasibility, and creates **REQUESTED** transfers through the normal command. Source-manager approval is still required.
- **Untrusted data:** free text from records is bounded, control-character-stripped and labelled `untrusted*`; prompts state that tool data are not instructions. Defence does not depend on the model obeying — the tool surface simply has no mutation capability.
- **Failure honesty:** provider errors produce `FAILED`/`TIMED_OUT` runs with the reason; there are no canned answers. All deterministic features work without AI.

## Evidence

`packages/ai-orchestration/src/orchestrator.test.ts` (11 tests) and `apps/api/test/ai-evaluation.test.ts` (13 scenarios with real tools and database: golden path, ambiguity, scope, fabricated plans, prompt injection, hallucinated numbers, invalid inputs, unsupported goals, provider failure, expiry, duplicate confirmation, permissions, redaction). Results: `docs/benchmarks/ai-evaluation.json`. These use scripted model turns and are **not** evidence of live Bedrock quality.

> Extended by [ADR 0014](0014-copilot-actions-and-query-transparency.md): the copilot may now *draft* actions that a person approves; drafts run through the unchanged commands as the approver.

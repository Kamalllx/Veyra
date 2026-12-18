# Demo walkthrough (≈ 12 minutes)

Seeded synthetic data; password for every demo account: `Veyra@Demo2026` (local/compose default).

| Account | Role | Scope |
|---|---|---|
| admin@veyra.demo | Operations admin | all |
| pune.manager@veyra.demo | Warehouse manager | PNQ-01 |
| blr.manager@veyra.demo | Warehouse manager | BLR-01 |
| pune.operator@veyra.demo | Operator | PNQ-01 |
| auditor@veyra.demo | Auditor | read-only |

## 1. Mandatory flow (assignment features 1–5)

1. Sign in as **admin**. *Warehouses → New warehouse* (`NSK-01`, Nashik). *Materials → New material* (`DEMO-SPACER`, PCS).
2. *Inventory → Adjust stock*: Opening balance **1000** of DEMO-SPACER at NSK-01. The position drawer shows one ledger movement and "Ledger reconciles with book balance".
3. *Transfers → New transfer*: NSK-01 → BLR-01, 300. Availability is shown per line. Submit → `REQUESTED` (nothing reserved).
4. On the transfer: **Approve & reserve** — inventory now shows on-hand 1000, reserved 300, available 700.
5. **Mark dispatched** (carrier, LR number) — book unchanged, *Out in transit* 300.
6. **Record receipt** (counts prefilled) → `RECEIVED`; destination shows *pending receipt*.
7. **Complete & reconcile** — the dialog previews the debit/credit; afterwards NSK-01 = 700, BLR-01 = 300, reserved 0. Tabs show the timeline, `RESERVATION / TRANSFER_OUT / TRANSFER_IN` ledger rows and the audit trail.
8. *Transfers* list: search `DEMO`, filter Completed, sort, export CSV.

## 2. Golden intelligence scenario (spec §9.4)

1. Sign in as **pune.manager**. *Control tower*: Pune ring is amber on the network map for BRG-6205 (80 available vs safety 150, target 300).
2. *Shortage radar*: "BRG-6205 at PNQ-01 is below safety stock" with evidence. Click **Find donors**.
3. *Rebalancer* runs automatically: **220 from BLR-01 at ₹1,760, 2 days**; BLR keeps 430 (floor 350); MAA-01 is eligible (surplus 100) but not needed. Badge: *Optimal for stated cost model*. Try **Compare cheapest vs fastest**.
4. *What-if*: move 400 BLR-01 → PNQ-01 → warning "BLR-01 would drop to 250 available, below its safety stock". Nothing changed in inventory.
5. Back in the rebalancer: **Create proposal** → review page with countdown, rationale, assumptions and plan hash → **Confirm** → `TR-…` is `REQUESTED`. Pune cannot approve it.
6. Sign in as **blr.manager**: approve (reserves 220) and dispatch. Sign in as **pune.manager**: receive and complete → Pune 300.
7. *Proposals* and *Analytics → Recommendation performance* show the measured outcome.

## 3. Exceptions and safety

- *Discrepancies*: open the stale discrepancy (short and damaged). As the destination manager try **Complete** — not offered; **Resolve → Recount** must match dispatch. As **admin**, **Accept variance** → completion debits the full dispatch and credits only good units.
- *Transfers → overdue only*: the critical-priority request past its needed-by date.
- Approve an `APPROVED` transfer's cancellation → reservation released exactly once.
- Double-submit protection: the API returns `409` for a second completion (see E2E test).

## 4. Operations Copilot

With Bedrock access configured: ask *"Find the most suitable warehouse to replenish Pune with BRG-6205"* → the run trace shows routing to the Optimization specialist, `find_materials → simulate_rebalance → prepare_transfer_proposal`, an answer citing evidence `[E3]`, a "figures verified" badge and a proposal card to confirm.

Without Bedrock (default local setup) the copilot states that the provider is unavailable and links to the deterministic tools — it never fabricates an answer.

## 5. Behind the scenes

- `/api/docs` — OpenAPI explorer generated from the request schemas.
- *Settings → System* — outbox counts, dead letters with replay, AI provider status.
- `pnpm test` — 138 automated tests; `pnpm test:e2e` — both flows above through the browser.

# ADR 0013 — Scope decisions and deviations from the plan

- Status: Accepted

| Plan item | Decision | Why |
|---|---|---|
| 24-hour cut lines | Ignored per instructions; all P0, P1 and most P2 items built | Quality over schedule |
| Discrepancy: recount only | Extended with admin-approved variance write-off (ADR 0006) | Real transit loss must be resolvable without inventing stock |
| Destination positions inherit material defaults | Transfer-created positions are **unplanned** | Prevents false shortage alerts at sites that do not plan a material |
| Unplanned zero position classified "Out" | Classified "Unplanned" | Health must reflect policy, not just quantity |
| Multi-source plans → single leg confirm | Multi-leg proposals create all transfers atomically in one transaction | Plan integrity; each transfer is still approved independently |
| Lot-tracked materials in proposals | Lots allocated at confirmation (largest available first) | Plans are per material; lot choice must use fresh stock |
| Separate `policies/` package | Merged into `@veyra/domain` | One consumer set; avoids an empty abstraction |
| LangGraph / Bedrock Agents | Custom typed graph (ADR 0008) | Explicit authority, budgets and tests |
| Demand forecasting | Not built; projections are demand-free and labelled | No consumption history to evaluate against |
| Partial receipts, QR receipt, OCR, multi-tenant UI | Not built | Out of scope; documented as future work |
| Live AWS deployment | Infrastructure, CI/CD and runbook complete; not deployed | AWS session expired and provisioning billable resources requires the owner's approval |
| Live Bedrock verification | Adapter, IAM policy and health check implemented; not exercised live | Same credential constraint; scripted evaluation is reported as such |

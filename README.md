<div align="center">

# Veyra

**Intelligent Material Operations Platform**

*Every movement. Accounted for.*

[**Explore the live demo**](https://veyra-16-4-83-154.sslip.io) | [Get started](#run-locally) | [Try a transfer](#sample-test-flow) | [Architecture](#architecture)

</div>

> **Demo access:** `admin@veyra.demo` / `Veyra@Demo2026`. The demo uses synthetic data and offers quick sign-in. The configured password may differ if it has been changed; see [demo accounts](#demo-accounts).

Veyra manages warehouses, materials, inventory and stock transfers with financial-grade consistency, then layers a deterministic intelligence engine (shortage radar, network optimiser, what-if simulator) and a bounded AI copilot on top. The copilot investigates with scoped, read-only tools and can only *propose*; every stock movement still goes through the audited human workflow.

> Built for ZETWERK's Assignment C (Stock Transfer Management). Veyra is an independent product inspired by ZETWERK's publicly described manufacturing-technology direction (material traceability, operational visibility, reusable platforms, workflow automation). It does not reproduce any ZETWERK interface, asset or private architecture. All data is synthetic.

![Control tower](docs/screenshots/02-control-tower.png)

## Contents

[Run locally](#run-locally) | [Demo accounts](#demo-accounts) | [Sample test flow](#sample-test-flow) | [Problem](#problem) | [Assignment coverage](#assignment-coverage) | [Architecture](#architecture) | [Stack](#technology-stack) | [Testing](#testing-and-results) | [CI/CD](#cicd-pipeline) | [Deployment](#deployment) | [Docs](#documentation)

## Run locally

You can [try the hosted demo](https://veyra-16-4-83-154.sslip.io) without installing anything. To run Veyra locally, first clone the repository and open its root directory:

```bash
git clone https://github.com/Kamalllx/Veyra.git
cd Veyra
```

### Option A — Docker Compose

Install and start Docker Desktop or Docker Engine with the Compose plugin. From the repository root, build and start the services, then populate them with synthetic demo data:

```bash
docker compose up -d --build --wait
docker compose run --rm api node dist/seed.js --reset
```

Open [http://localhost:3000](http://localhost:3000) and sign in as `admin@veyra.demo` with password `Veyra@Demo2026`. The first build may take several minutes. Run `docker compose down` to stop the services.

> The seed command with `--reset` clears existing application data before recreating the demo dataset. Use it only when you want to replace that data.

Ports are configurable (`WEB_PORT`, `API_PORT`, `MONGO_PORT`). The copilot uses Amazon Bedrock when AWS credentials with model access are available to the API container (see the commented volume in `docker-compose.yml`). For local development without Bedrock, install [Ollama](https://ollama.com), `ollama pull qwen3.5:9b`, and put `AI_PROVIDER=ollama` in `.env` before `docker compose up` — runs are then labelled *Local model (Ollama)*. With `AI_PROVIDER=disabled` everything except the copilot works.

### Option B — Dev servers (hot reload)

Requirements: Node ≥ 22.12 (24 recommended) and pnpm 10. No separate MongoDB installation is needed: `pnpm dev:db` starts a local replica set.

Install dependencies and create the environment file:

```bash
pnpm install
cp .env.example .env              # optional; defaults work for local development
```

Start the database in a terminal and leave it running:

```bash
pnpm dev:db
```

In a second terminal, from the repository root, seed the database and start the app:

```bash
pnpm seed -- --reset
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in with the demo admin account above. Stop each process with `Ctrl+C` in its terminal. The reset warning above also applies to `pnpm seed -- --reset`.

- App: http://localhost:3000 · API docs: http://localhost:4000/api/docs · OpenAPI: `/api/openapi.json`
- Health: `/health/live`, `/health/ready`

### Environment variables

See [.env.example](.env.example). Key ones: `MONGODB_URI` (replica set required), `INTERNAL_SERVICE_TOKEN` (strong secret in production — the API refuses the dev default), `ALLOWED_ORIGINS`, `COOKIE_SECURE`, `AI_PROVIDER` (`bedrock`|`ollama`|`groq`|`disabled`), `AWS_REGION`, `BEDROCK_MODEL_ID`, `EVENT_DELIVERY` (`local`|`sqs`), `SQS_QUEUE_URL`, `SEED_DEMO_PASSWORD`.

### Seed data

`pnpm seed -- --reset` creates a deterministic synthetic network: 8 Indian warehouse sites, 52 route assumptions, 30 industrial materials (bearings, fasteners, lot-tracked steel coils in kg, hazmat chemicals in litres, cables in metres), ~160 stock positions, 140 historical and 14 in-flight transfers (overdue, delayed in transit, discrepancies), proposal history, and the golden **BRG-6205 Pune shortage**. History is produced by the real command handlers (so every balance has ledger, audit and event trails) and then shifted into the past.

## Demo accounts

Synthetic data only. The default seed password is **`Veyra@Demo2026`**. The lite deployment script initializes the same default in SSM if no password is already configured; an existing or rotated password can differ. The public demo also offers quick sign-in.

| Email | Role | Scope |
|---|---|---|
| admin@veyra.demo | Operations admin | all sites |
| pune.manager@veyra.demo | Warehouse manager | PNQ-01 |
| blr.manager@veyra.demo | Warehouse manager | BLR-01 |
| chennai.manager@veyra.demo | Warehouse manager | MAA-01 |
| west.manager@veyra.demo / north.manager@veyra.demo / hyd.manager@veyra.demo | Warehouse managers | BOM+AMD / DEL+CCU / HYD |
| pune.operator@veyra.demo | Operator | PNQ-01 |
| auditor@veyra.demo | Auditor | read-only |

## Sample test flow

Try this transfer on a freshly seeded local installation or in the hosted demo. Sign in as **admin** first. On the shared demo, use unique warehouse and material codes in place of the examples below.

1. **Create a warehouse and material.** Open *Warehouses* and create `NSK-01` (Nashik). Open *Materials* and create `DEMO-SPACER` with unit `PCS`.
2. **Add stock.** Open *Inventory*, choose *Adjust stock*, and record an opening balance of **1,000** `DEMO-SPACER` units at `NSK-01`. The position should show 1,000 on hand.
3. **Request a transfer.** Open *Transfers* and create a transfer from `NSK-01` to the seeded warehouse `BLR-01`, with **300** `DEMO-SPACER` units. Submit it: the transfer is `REQUESTED` and no stock is reserved yet.
4. **Approve and dispatch.** Open the transfer and select **Approve & reserve**. The source still has 1,000 on hand, but 300 are reserved and 700 are available. Select **Mark dispatched** and enter the requested shipping details.
5. **Receive and complete.** Select **Record receipt**, confirm the received quantity, then select **Complete & reconcile**. The transfer becomes `COMPLETED`.
6. **Verify the result.** In *Inventory*, `NSK-01` now has **700** units and `BLR-01` has **300**. Open the transfer timeline, ledger and audit tabs to inspect the reservation and source and destination movements. The transfer also appears in the completed transfer list.

### Try the shortage radar

On a freshly seeded dataset, sign in as `pune.manager@veyra.demo` using the same default password. Open *Shortage radar*, find the `BRG-6205` shortage at `PNQ-01`, and select **Find donors**. Review the suggested transfer from `BLR-01`, create a proposal and confirm it. Sign in as `blr.manager@veyra.demo` to approve and dispatch, then return as the Pune manager to receive and complete it. Seeded quantities and suggestions may differ on the shared demo as other people use it.

On a shared demo, use unique warehouse and material codes for the first flow; seeded quantities in the second flow can change as others use the app. Both flows are automated in Playwright (`pnpm test:e2e`). Full script: [docs/DEMO.md](docs/DEMO.md).

## Problem

Moving material between warehouses looks simple until two requests compete for the same stock, a completion is retried, a truck arrives short, or nobody notices a plant running below safety stock while another site holds excess. Veyra treats inventory like money — every change is transactional, idempotent and on a ledger — and turns network-wide stock data into explainable, reviewable actions.

## Assignment coverage

| Required feature | Where | How it is proven |
|---|---|---|
| Create warehouses & maintain stock levels | Warehouses, Inventory (opening balance, receipts, issues, damage, cycle counts, corrections, safety/target levels) | integration tests, E2E |
| Create stock transfer request | Transfers → New (multi-line, live availability, lots, priority, needed-by) | integration tests, E2E |
| Transfer status management | Versioned workflow: Requested → Approved (reserved) → Dispatched → Received/Discrepancy → Completed; Reject; Cancel | 22 domain tests, 32 lifecycle/concurrency tests |
| Update warehouse stock on completion | One transaction: debit source + release reservation + credit destination + ledger + audit + event | fault-injection rollback test, ledger replay |
| Transfer list/history | Search, filters, sort, cursor pagination, CSV export, timeline, ledger and audit per transfer | tests, E2E |
| Live URL · repo · README | **https://veyra-16-4-83-154.sslip.io** (AWS, see [Deployment](#deployment)) · this repository · this file | smoke test in `pnpm deploy:aws` |

Full mapping: [docs/REQUIREMENTS_TRACEABILITY.md](docs/REQUIREMENTS_TRACEABILITY.md).

## What makes it different

1. **Correct under concurrency.** Snapshot transactions, conditional reservations, compare-and-set state transitions, idempotency keys and deterministic ledger keys. Racing approvals never over-reserve; a completion can never apply twice; a crash mid-completion leaves nothing behind.
2. **Book vs physical stock.** Book stock moves only on completion (as the assignment requires), while operators still see reserved, incoming, in-transit and received-pending quantities and a physical estimate.
3. **Discrepancies are first-class.** Short or damaged receipts hold the transfer; resolution is a verified recount or an admin-approved variance written off at completion — never silent.
4. **Shortage radar → optimiser → simulation → proposal → approval.** Deterministic detection; greedy single-destination allocation (optimal for the linear cost model) and min-cost max-flow for the network, verified against brute force; read-only what-if scenarios; hash-bound, expiring proposals that are revalidated on confirmation and only create `REQUESTED` transfers.
5. **Agentic AI with a hard safety envelope.** A supervisor and specialist agents across supported model providers, typed and scoped investigation and draft tools, budgets and timeouts, numeric grounding that redacts figures absent from evidence, and honest failure when the model is unavailable.
6. **Reliable events.** Transactional outbox, leased delivery (local or SQS), idempotent consumers, dead-letter queue and replay, event-driven analytics projection, and Server-Sent Events for live UI updates.
7. **Material traceability.** Origin, lots, every ledger movement, reservations, physical handovers and quality exceptions on one journey timeline.

## Architecture

```mermaid
flowchart LR
  U["Users"] -->|HTTPS| C["Caddy"]
  subgraph EC2["VeyraLite - EC2 / Docker Compose"]
    C --> WEB["Web - Next.js"]
    C -->|"/api/*"| API["API - Express"]
    WEB --> API
    API --> DB[("MongoDB replica set")]
    W["Worker"] -->|"private :4001"| API
  end
  API --> AI["Configured AI provider"]
```

- **web** — presentation only; **api** — the single business authority (inventory and transfers share one transaction boundary); **worker** — outbox delivery, consumers, scheduled radar scans and maintenance through a private, token-authenticated listener.
- The live single-host deployment uses local event delivery. The scale-out design adds CloudFront, an ALB, ECS Fargate, MongoDB Atlas, and SQS with a dead-letter queue.
- Framework-free core packages: `@veyra/domain` (workflow engine, permissions, stock rules), `@veyra/optimization`, `@veyra/ai-orchestration`, shared `@veyra/contracts`.

Details: [High-level design](docs/ARCHITECTURE.md) · [Low-level design](docs/architecture/low-level-design.md) · [Database schema](docs/architecture/database-schema.md) · [Transfer sequences](docs/architecture/transfer-sequences.md) · [ADRs](docs/ENGINEERING_DECISIONS.md)

## Technology stack

| Layer | Choices |
|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript (strict), Tailwind CSS 4, Radix UI (shadcn-style components), TanStack Query, React Hook Form + Zod, Recharts, React Flow, cmdk, Lucide |
| Backend | Node 24, Express 5, TypeScript, Mongoose 9 / MongoDB 8 (replica set), Zod 4, Pino, Helmet, express-rate-limit, Argon2id, OpenAPI 3.1 (generated from Zod) |
| AI | Amazon Bedrock Runtime (Converse API, client-side tool use), custom typed orchestration graph |
| Async | Transactional outbox, worker service, Amazon SQS + DLQ, MongoDB change streams → SSE |
| Infra | Docker (multi-stage, non-root), Docker Compose, AWS CDK (ECS Fargate, ECR, ALB, CloudFront, SQS, Cloud Map, Secrets Manager, CloudWatch, IAM), GitHub Actions with OIDC |
| Quality | Vitest, Supertest, mongodb-memory-server replica sets, Playwright, ESLint 10 (flat), Prettier, `aws-cdk-lib/assertions` |

## Screens

| | |
|---|---|
| ![Transfers](docs/screenshots/03-transfers.png) | ![Transfer detail](docs/screenshots/19-transfer-detail.png) |
| ![Inventory](docs/screenshots/05-inventory.png) | ![Shortage radar](docs/screenshots/08-shortage-radar.png) |
| ![Rebalancer](docs/screenshots/09-rebalancer.png) | ![Copilot](docs/screenshots/12-copilot.png) |
| ![Traceability](docs/screenshots/14-traceability.png) | ![Analytics](docs/screenshots/15-analytics.png) |

The interface takes its cues from macOS: a menu bar with working menus, a windowed workspace with traffic lights (close → Control tower, minimise → sidebar, zoom → full window), a System Settings-style sidebar, a Dock with magnification, Spotlight search (⌘/Ctrl K), translucent materials, critically damped page and dialog transitions, a lock-screen sign-in with a user switcher, and full light/dark appearance that follows the system. Motion and transparency respect `prefers-reduced-motion` / `prefers-reduced-transparency`.

All 22 screens: sign-in · control tower · warehouses · warehouse detail · materials · inventory explorer · stock adjustment · transfer creation · transfer history · transfer detail & timeline · traceability · discrepancies · shortage radar · rebalancer · what-if simulation · Operations Copilot · proposal review · agent run history · analytics · audit log · users & warehouse access · settings (policy, routes, system health, account). Plus a command palette (Ctrl/⌘ K), notification centre, live-update indicator, light/dark themes ([dark](docs/screenshots/22-dark-dashboard.png)) and responsive layouts ([mobile](docs/screenshots/21-mobile-dashboard.png), [all screenshots](docs/screenshots/)).

## Inventory consistency guarantees

- `0 ≤ reserved ≤ onHand` on every position, enforced by conditional updates inside transactions.
- Approval reserves **all lines or none**; two approvals can never claim the same available stock.
- Completion debits the source, releases the reservation, credits the destination and writes balanced ledger rows, audit and an outbox event **atomically**; any failure rolls everything back.
- A transfer cannot complete twice (state CAS, idempotency keys, unique `OUT:/IN:` movement keys).
- Ledger replay equals the book balance for every position (visible in the UI, asserted in tests).
- Quantities are integers in each material's smallest unit; decimal conversion is exact; money is integer paise.
- Unauthorized commands produce no writes; stale clients get `409 VERSION_CONFLICT`.

## AI orchestration

Supervisor → specialist (Inventory Intelligence · Optimization · Transfer Planning · Exception Investigation · Traceability · Task Desk · Operations Copilot) → forced structured presentation → deterministic validation. 19 tools, including `query_records` (typed natural-language → database query, always scoped), `trace_material` (chain of custody) and three **draft** tools: `draft_transfer_request`, `draft_stock_adjustment` (e.g. damaged goods), `draft_transfer_action` (approve, dispatch, receive with damaged/short units, resolve, complete…).

**Ask it to do things, approve in the chat.** A draft never changes data: it appears as an approval card with an impact preview (before → after, safety-stock warnings) and is routed by the platform's own permission rules — to you if you may do it, otherwise to the people who may (e.g. an operator's damage report goes to the Pune manager; write-offs above 20 % of on-hand go to an admin; transfer steps follow the workflow). Approving runs the normal command **as the approver**, with the same validation, transaction, ledger, audit and idempotency as the manual screens; stale drafts fail safely. Pending approvals show in an inbox and a sidebar badge.

**See how every answer was built.** Each run shows the routing decision and, per tool, the parameters the model chose and the exact database operations executed (captured at the driver, including the server-added organisation/warehouse scope), plus the records and fields returned. Numbers the model writes that are not in the evidence, the prompt or tool parameters are redacted; headlines that claim a pending draft already happened are corrected. Details: [docs/architecture/agent-orchestration.md](docs/architecture/agent-orchestration.md), [ADR 0014](docs/adr/0014-copilot-actions-and-query-transparency.md).

## Testing and results

```bash
pnpm lint && pnpm typecheck     # ESLint (0 warnings) + strict TypeScript across all workspaces
pnpm test                       # 165 automated tests (integration tests use a real MongoDB replica set)
pnpm test:e2e                   # Playwright against a running, freshly seeded stack
pnpm --filter @veyra/api bench  # latency benchmark (10k transfers)
```

Results on 2026-12-18: **165/165 automated tests passed** (contracts 13, domain 22, optimization 16, AI orchestration 18, worker 4, infrastructure 14, API integration 78 incl. 8 concurrency, 13 AI-evaluation scenarios and 14 copilot-action tests); **2/2 E2E flows passed** against both the dev servers and the production Docker Compose stack. Benchmark: list/inventory/optimiser p95 ≤ 17 ms, search and dashboard p95 ≤ 60 ms, transactional commands p50 12–16 ms (in-process, no network). See [docs/TESTING.md](docs/TESTING.md) and [docs/benchmarks](docs/benchmarks/README.md).

AI evaluation uses deterministic scripted model turns against the real tools and database — it verifies the safety envelope, not live model quality.

## CI/CD pipeline

- Pull requests and pushes to non-`main` branches run [CI](.github/workflows/ci.yml): frozen dependency install, lint, typecheck, unit and integration tests, builds, CDK synthesis, container image builds, and Playwright against a seeded Compose stack. Test reports are uploaded as artifacts.
- A push to `main` runs [the deploy workflow](.github/workflows/deploy.yml), which first calls the same CI. When `DEPLOY_ENABLED=true`, it uses GitHub OIDC to build SHA-tagged images, deploys the **Fargate** stack, waits for stable services, and smoke-tests the API and login page.
- The **VeyraLite** single-host demo uses the separate `pnpm deploy:aws` script; the Fargate workflow does not deploy that stack.

## Deployment

`infrastructure/aws` (CDK, TypeScript) defines: VPC (2 AZs, private app subnets), ECR repositories, three ECS Fargate services with circuit-breaker rollback, an ALB with `/api/*` routing behind CloudFront (HTTPS; the ALB rejects requests without CloudFront's secret header), Cloud Map for the private worker→API channel, SQS + DLQ, Secrets Manager, a Bedrock policy limited to one model, CloudWatch logs/metric filters/alarms, and a GitHub OIDC deploy role. The CI/CD workflow for this scale-out topology is described above.

**Live: https://veyra-16-4-83-154.sslip.io** (synthetic demo data).

It runs on the cost-minimal **`VeyraLite`** stack ([ADR 0015](docs/adr/0015-lite-production-topology.md)): one EC2 `t3.small` running the same production images with Docker Compose and a MongoDB replica set on encrypted EBS, Caddy with an automatic Let's Encrypt certificate, private ECR, SSM SecureString secrets, CloudWatch logs, daily EBS snapshots, no SSH (SSM only). The copilot uses **Groq** (`openai/gpt-oss-120b`) because Bedrock and CloudFront are not yet enabled for the AWS account; both are one setting away. Deploy with `pnpm deploy:aws` after `cdk deploy VeyraLite`. The full Fargate/ALB/CloudFront topology above remains the scale-out design. Runbook: [docs/deployment/DEPLOYMENT.md](docs/deployment/DEPLOYMENT.md).

## Known limitations

- The live lite deployment is a single host and is not highly available; live Bedrock verification remains outstanding.
- Projections are demand-free (no consumption history); no ML forecasting is claimed.
- Single organisation in the UI (data model is org-scoped); no SSO/MFA.
- Full-quantity dispatch and single receipt per transfer (no partial shipments).
- Audit log is append-only by application, not cryptographically chained.
- CloudFront→ALB is HTTP inside AWS unless a custom domain certificate is added.

## Future enhancements

Demand forecasting with evaluated accuracy · partial and multi-leg shipments · QR/barcode receipt · supplier and ERP integration adapters · Cognito/SSO · per-tenant administration · Step Functions for multi-day approvals · Atlas Search for free-text queries.

## Documentation

| Document | |
|---|---|
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | High-level design |
| [architecture/](docs/architecture/) | Low-level design, database schema, transfer sequences, agent orchestration, event-driven architecture, security, infrastructure |
| [adr/](docs/adr/) · [ENGINEERING_DECISIONS.md](docs/ENGINEERING_DECISIONS.md) | Architecture decision records |
| [REQUIREMENTS_TRACEABILITY.md](docs/REQUIREMENTS_TRACEABILITY.md) | Requirement → implementation → test |
| [api/](docs/api/README.md) | API conventions, endpoint map, OpenAPI snapshot |
| [deployment/DEPLOYMENT.md](docs/deployment/DEPLOYMENT.md) | AWS runbook |
| [DEMO.md](docs/DEMO.md) · [TESTING.md](docs/TESTING.md) · [benchmarks/](docs/benchmarks/README.md) | Demo script, test results, performance |
| [IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) · [PROGRESS.md](docs/PROGRESS.md) | Backlog and status (implemented vs blocked) |
| [source/](docs/source/) | Original assignment and planning specification |

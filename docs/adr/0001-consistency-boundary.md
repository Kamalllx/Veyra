# ADR 0001 — One transactional API for inventory and transfers; separate web and worker services

- Status: Accepted
- Date: 2026-12-18

## Context

Stock transfers change two inventory positions, reservations, the movement ledger, the transfer state and the audit trail. Completion must debit the source, release its reservation and credit the destination as one atomic fact. Splitting inventory and transfers into independently deployed services with separate databases would require a distributed saga with compensations for every step, and would make "a completed transfer is never applied twice" an eventually-consistent property instead of a database guarantee.

## Decision

- **Inventory, transfers, catalog, warehouses, identity, intelligence and AI orchestration live in one Express service** (`apps/api`) organised as bounded-context modules. Inventory + transfer share one MongoDB transaction boundary.
- **Three independently deployable services:** `web` (Next.js, presentation only), `api` (single business authority), `worker` (asynchronous delivery, scheduled scans, maintenance).
- The worker owns no data. It talks to the API through a **private, service-token-authenticated internal listener** (port 4001) that the public load balancer never routes to.
- Contexts communicate inside the API through application services, and outward through **outbox events** (ADR 0005).

## Consequences

- Correctness of balances is enforced by MongoDB transactions and conditional updates, not by message choreography.
- Analytics, notifications and AI orchestration are already behind ports/outbox consumers, so they are the first candidates for extraction when load or team boundaries justify it. Inventory + transfer stay together until a distributed workflow with compensations is genuinely needed.
- The API scales horizontally (stateless; sessions and live-update source are in MongoDB).

## Alternatives considered

- *Microservice per bounded context with its own database* — rejected: "distributed transaction theatre" for a consistency problem that one database solves.
- *Next.js server actions as a second mutation path* — rejected: two business authorities.

# ADR 0005 — Transactional outbox, at-least-once delivery, idempotent consumers, CQRS-lite read models

- Status: Accepted

## Decision

- Domain events (`TransferRequested`, `StockReserved`, `TransferCompleted`, `InventoryAdjusted`, `DiscrepancyDetected`, `InventoryShortageDetected`, `ProposalConfirmed`, …) are inserted into `outbox` **in the same transaction** as the change. Envelopes carry `eventId`, `schemaVersion`, `aggregateVersion`, `correlationId`, `actorId` and the warehouse scope.
- The worker **leases** events through the internal API (atomic `findOneAndUpdate` with `leaseOwner`/`leaseUntil`); expired leases (crashed worker) become claimable again.
- Two interchangeable delivery modes, selected per environment:
  - `local`: worker claims → applies consumers via the internal API → marks `PROCESSED`.
  - `sqs`: publisher sends only identifiers to SQS after commit → marks `PUBLISHED`; consumer long-polls, applies consumers, deletes on success; failures reappear after the visibility timeout and the **redrive policy dead-letters after 5 receives**.
- Consumers load the authoritative event from the outbox by id (queue bodies are never trusted) and are **idempotent**: transactional consumers write their `processed_events` marker in the same transaction as their effect; recompute-style consumers (radar) are naturally idempotent.
- Failures back off exponentially (2 s → 10 min); after 8 attempts an outbox event becomes `DEAD`. Admins replay dead letters from Settings → System (or `pnpm --filter @veyra/worker replay-dlq` for SQS).
- **CQRS-lite:** the `analytics_movement_daily` projection is updated asynchronously; transactional screens read authoritative collections. The analytics page shows projection freshness, so a paused worker is visible rather than silently wrong.

## Consequences

The API stays correct when the worker or SQS is down — only derived views (trends, alerts) lag. Ordering is not assumed: projections use `$inc` per event and `$max` for timestamps; the radar recomputes from current state.

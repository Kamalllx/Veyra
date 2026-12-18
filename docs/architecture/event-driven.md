# Event-driven architecture

```mermaid
flowchart LR
  CMD["Command transaction"] -->|"same commit"| OB[("outbox<br/>PENDING")]
  OB -->|"change stream"| HUB["Live hub (each API replica)"] -->|"SSE hints"| BR["Browsers<br/>(refetch via REST)"]
  W["Worker"] -->|"POST /internal/v1/outbox/claim<br/>(lease)"| OB
  subgraph local["EVENT_DELIVERY=local"]
    W -->|"POST /internal/v1/events/:id/process"| CONS["Consumers"]
    W -->|complete PROCESSED / fail| OB
  end
  subgraph sqs["EVENT_DELIVERY=sqs"]
    W -->|"SendMessageBatch (ids only)"| Q["SQS"]
    W -->|complete PUBLISHED| OB
    Q -->|"ReceiveMessage (20 s long poll)"| W2["Worker consumer"]
    W2 -->|"process → delete on success"| CONS
    Q -. "maxReceiveCount 5" .-> DLQ["DLQ"]
    DLQ -. "replay-dlq" .-> Q
  end
  CONS --> P1["analytics-projection<br/>(transactional + dedup marker)"]
  CONS --> P2["proposal-outcomes<br/>(transactional + dedup marker)"]
  CONS --> P3["shortage-radar<br/>(recompute, idempotent)"]
```

## Event catalogue

| Event | Producer | Payload highlights |
|---|---|---|
| WarehouseCreated / Updated / Archived | warehouse | code, changed fields |
| MaterialCreated | catalog | sku |
| InventoryAdjusted | inventory | warehouse, material, lot, delta, onHandAfter, type |
| StockPolicyChanged | inventory | position |
| TransferRequested | transfer | number, lanes, line count, proposalId |
| TransferApproved, StockReserved | transfer | reserved lines |
| TransferRejected / TransferCancelled, ReservationReleased | transfer | reason, released lines |
| TransferDispatched | transfer | carrier, tracking |
| TransferReceived, DiscrepancyDetected | transfer | matched flag, discrepancy lines |
| DiscrepancyResolved | transfer | resolution, variance |
| TransferCompleted | transfer | per-line dispatched / accepted / variance |
| InventoryShortageDetected | radar | alert type, severity, position |
| ProposalConfirmed | proposals | transfer ids, agent run id |
| PolicyUpdated | policy | version |

Envelope: `eventId, type, schemaVersion, orgId, aggregateType, aggregateId, aggregateVersion, occurredAt, correlationId, actorId, warehouseIds, payload`. No credentials or personal data are placed in events.

## Delivery guarantees

- **At-least-once.** A crash between SQS publish and outbox acknowledgement produces a duplicate; consumers de-duplicate by `(consumer, eventId)`.
- **No ordering assumption.** Projections are commutative (`$inc`, `$max`); the radar recomputes from current state.
- **Leases.** `claimEvents` atomically assigns `leaseOwner` + `leaseUntil`; expired leases are reclaimable; only the owner can complete/fail an event.
- **Retries and dead letters.** Exponential backoff to 10 minutes; `DEAD` after 8 attempts in the outbox, after 5 receives in SQS. Settings → System shows counts, oldest pending age and recent dead letters with one-click replay (admin, audited).
- **Isolation from correctness.** Ledger and audit are written synchronously in the command transaction; nothing transactional depends on the worker.
- **Scheduled jobs.** The worker triggers a full radar scan every 5 minutes (jittered) and maintenance every minute (expire proposals, time out abandoned AI runs).

## Verification

`apps/api/test/events.test.ts`: internal API authentication and isolation from the public app, exclusive leasing between two workers, duplicate delivery applies once, retry → dead letter → replay, scheduled scan and maintenance endpoints. `apps/worker/src/delivery.test.ts`: local/SQS loops, identifiers-only messages, delete-only-on-success.

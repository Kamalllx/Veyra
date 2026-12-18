# Transfer sequences

## State machine (workflow v1)

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: create
  REQUESTED --> APPROVED: approve (source mgr / admin) · reserve all lines
  REQUESTED --> REJECTED: reject (source mgr / admin) · reason
  REQUESTED --> CANCELLED: cancel (requester / either mgr / admin)
  APPROVED --> CANCELLED: cancel (source mgr / admin) · release reservations
  APPROVED --> DISPATCHED: dispatch (source mgr / admin)
  DISPATCHED --> RECEIVED: receive · counts match
  DISPATCHED --> DISCREPANCY: receive · short / over / damaged
  DISCREPANCY --> RECEIVED: resolve · RECOUNT (dest mgr) or ACCEPT_VARIANCE (admin)
  RECEIVED --> COMPLETED: complete (dest mgr / admin) · atomic reconcile
  COMPLETED --> [*]
  REJECTED --> [*]
  CANCELLED --> [*]
```

No direct status updates exist; there is no cancellation after dispatch.

## Approval (reservation)

```mermaid
sequenceDiagram
  actor S as Source manager
  participant A as API command
  participant T as MongoDB transaction
  S->>A: POST approve {expectedVersion} + Idempotency-Key
  A->>T: begin (snapshot)
  A->>T: idempotency key seen? → return stored response
  A->>T: load transfer · authorise relation · check version
  A->>T: CAS {status: REQUESTED, version} → version+1
  A->>T: touch source & destination (must be ACTIVE)
  A->>T: read all source positions → any shortage? → abort 409 (no line reserved)
  loop each line (sorted)
    A->>T: findOneAndUpdate({_id, $expr: available ≥ qty}, {$inc: reserved})
    Note right of T: concurrent approval of same stock → write conflict → driver retries → condition fails → 409
  end
  A->>T: insert reservations · RSV ledger rows · ensure destination position
  A->>T: status APPROVED · history · audit · outbox(TransferApproved, StockReserved) · idempotency record
  T-->>A: commit
  A-->>S: 200 TransferDto (allowedActions recomputed)
```

## Completion (reconciliation)

```mermaid
sequenceDiagram
  actor D as Destination manager
  participant A as API
  participant T as Transaction
  D->>A: POST complete {expectedVersion}
  A->>T: CAS RECEIVED → version+1
  loop each line (sorted)
    A->>T: reservation ACTIVE and == dispatched?
    A->>T: source: onHand −= dispatched, reserved −= dispatched (conditional)
    A->>T: destination: upsert position (unique index) · onHand += accepted
  end
  A->>T: reservations → CONSUMED · OUT/IN movements (unique keys)
  A->>T: COMPLETED · audit · outbox(TransferCompleted) · idempotency record
  alt any step fails
    T-->>A: abort — no partial debit, credit, ledger or status change
  else
    T-->>A: commit
  end
```

Replays: same idempotency key → stored response; new key → `409 INVALID_TRANSITION` because the status is no longer `RECEIVED`; the unique `OUT:` key is the last line of defence.

## Discrepancy

```mermaid
sequenceDiagram
  actor D as Destination
  actor AD as Admin
  participant A as API
  D->>A: receive {L1: received 96, damaged 2} (dispatched 100)
  A-->>D: DISCREPANCY (SHORT_AND_DAMAGED) · reservation kept
  D->>A: complete
  A-->>D: 409 INVALID_TRANSITION
  alt recount finds everything
    D->>A: resolve RECOUNT {L1: 100, damaged 0} → RECEIVED
  else genuine loss
    AD->>A: resolve ACCEPT_VARIANCE {reason} → accepted 94, variance 6 → RECEIVED
  end
  D->>A: complete → source −100, destination +94, OUT movement records variance 6
```

## Race outcomes (all tested)

| Race | Outcome |
|---|---|
| Two approvals for 80 each, 100 available | one 200, one 409; reserved = 80 |
| Ten approvals of 100 with 420 available | exactly 4 succeed; reserved ≤ on-hand |
| Five approvals of the same transfer, different keys | one 200, four 409; one reservation |
| Four retries with the same key | all 200 with identical response; one reservation |
| Six concurrent completions | one 200; one OUT and one IN movement |
| Cancel vs dispatch of an approved transfer | exactly one wins; reservation consistent |
| Two transfers completing into a site with no position | one position created; quantities summed |

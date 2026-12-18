# ADR 0002 — Book stock moves only on completion; approval reserves

- Status: Accepted

## Context

The assignment requires that "warehouse stock is updated on completion". Physically, goods leave the source at dispatch and arrive at the destination at receipt, and receipts can differ from what was sent.

## Decision

| Stage | Book on-hand | Reserved | Physical view |
|---|---|---|---|
| REQUESTED | unchanged | unchanged | — |
| APPROVED | unchanged | **+qty at source** (all lines atomically) | — |
| DISPATCHED | unchanged | unchanged | source *out in transit* +qty |
| RECEIVED / DISCREPANCY | unchanged | unchanged | destination *pending receipt* +good qty |
| COMPLETED | **source −dispatched, destination +accepted** | **source −dispatched** | cleared |
| CANCELLED from APPROVED | unchanged | **released** | — |

- `available = onHand − reserved`; incoming stock is never available until completion.
- The inventory explorer shows book, reserved, available, incoming, out-in-transit, pending receipt and a **physical estimate** (`onHand − outInTransit + pendingReceipt`) separately, so physical and book states are never conflated.
- Positions created implicitly at a destination are **unplanned** (no safety/target) so receiving stock does not create replenishment obligations.

## Consequences

- The assignment's semantics are preserved exactly while operators still see where goods physically are.
- Reservations make concurrent approvals safe: two approvals cannot both claim the same available stock (tested).

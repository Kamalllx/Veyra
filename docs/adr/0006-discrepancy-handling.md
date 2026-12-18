# ADR 0006 — Discrepancies hold the transfer; resolution by verified recount or admin-accepted variance

- Status: Accepted (extends the plan's P0 rule)

## Context

The plan allowed only "corrected receipt must equal dispatched" for P0. In practice goods are lost or damaged in transit, and a transfer that can never complete keeps stock reserved forever.

## Decision

- A receipt that differs from dispatch, or reports any damage, moves the transfer to `DISCREPANCY`. Reservations stay in place; nothing is reconciled; `complete` is impossible.
- `resolve` offers two options, authorised separately by the workflow definition (`optionActors`):
  - `RECOUNT` (destination manager or admin): corrected counts **must equal** dispatched quantities with no damage, otherwise `409`.
  - `ACCEPT_VARIANCE` (**admin only**, reason required): the destination will be credited with good units only; the shortfall is recorded per line as `varianceQuantity`. Over-receipt can never be accepted as variance (it must be recounted or handled by a separate audited adjustment).
- At completion the source is debited the full dispatched quantity, the destination credited the accepted quantity, and the variance is recorded on the `TRANSFER_OUT` movement. Conservation becomes `Σout = Σin + Σvariance`, and every per-position ledger still replays exactly.
- Stale discrepancies raise a radar alert after the policy's escalation window.

## Consequences

No transfer is silently completed with missing or damaged material, yet operations are not blocked indefinitely. Partial receipts (multiple receipt events per line) remain out of scope.

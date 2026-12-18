# ADR 0003 — Unit of work over MongoDB multi-document transactions

- Status: Accepted

## Decision

- Every state-changing command runs inside `runInTransaction` (`apps/api/src/platform/uow.ts`): one session, snapshot read concern, majority write concern, primary reads.
- The driver's `withTransaction` retries the callback on `TransientTransactionError` (e.g. write conflicts between concurrent reservations) and unknown commit results. Therefore **callbacks are side-effect free outside MongoDB** — no HTTP, SQS, email or model calls; external effects are outbox rows.
- Operations on a session are **sequential** (never `Promise.all` on one session); multi-line commands touch positions in a **deterministic sort order** to keep conflict behaviour predictable.
- Stock changes use **conditional updates** (`$expr: onHand + Δ ≥ 0 ∧ reserved + Δr ∈ [0, onHand + Δ]`) so invariants hold even if an earlier read was stale; post-update values are asserted again in the domain layer.
- Transfer commands **compare-and-set** `{status, version}` first, so duplicate or racing commands on the same transfer conflict immediately.
- Concurrent creation of the same destination position collides on the unique `(org, warehouse, material, lot)` index; the unit of work retries the losing transaction (bounded to 3) and it then finds the winner's row.
- Transfer numbers come from a counter **outside** the business transaction to avoid a hot document; numbers are unique but may have gaps after aborts.

## Verification

`apps/api/test/concurrency.test.ts` (racing approvals, bursts of 10, duplicate approve/complete, cancel-vs-dispatch, concurrent destination creation) and the fault-injection test that throws after the source debit and proves nothing was committed.

# ADR 0004 — Append-only movement ledger with deterministic keys, plus idempotency keys

- Status: Accepted

## Decision

**Ledger.** Every change to on-hand or reserved quantity writes a `movements` row in the same transaction, recording the signed deltas and the balances after the change. The application never updates or deletes movements; corrections are new movements (`CORRECTION`, `CYCLE_COUNT`). Transfer effects use deterministic keys — `RSV:<transfer>:<line>`, `REL:…`, `OUT:…`, `IN:…` — under a unique index, so an effect can be posted at most once even if every other guard failed. `reconcilePosition` replays the ledger and must equal the book balance (exposed in the UI and asserted in tests).

The ledger is *immutable by application*; it is **not** cryptographically tamper-evident (no hash chain). That would be a future addition if regulatory needs require it.

**Idempotency.** Stock-affecting commands require an `Idempotency-Key` header. The key record (actor, operation, key, payload hash, committed response) is inserted **inside the command's transaction**, so it exists iff the effects committed. Same key + same payload → stored response (`Idempotent-Replayed: true`); same key + different payload → `409 IDEMPOTENCY_KEY_REUSED`; concurrent duplicates collide on the unique index and the loser returns the winner's response. Records expire after 48 h; state CAS and unique movement keys continue to prevent double effects afterwards.

**Quantities.** Integers in the material's smallest unit (`scale` 0–3, e.g. grams for KG). Conversion between human decimals and base units is string-based (`packages/contracts/src/quantity.ts`) — no floating point. Money is integer paise; costs are computed with `BigInt`.

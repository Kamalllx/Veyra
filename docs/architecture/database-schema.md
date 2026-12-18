# Database schema (MongoDB)

All business collections carry `orgId`; it is always taken from the session.

```mermaid
erDiagram
  ORGS ||--o{ USERS : has
  ORGS ||--o{ WAREHOUSES : has
  WAREHOUSES ||--o{ ROUTES : "source / destination"
  MATERIALS ||--o{ LOTS : "lot-tracked"
  WAREHOUSES ||--o{ INVENTORY : holds
  MATERIALS ||--o{ INVENTORY : identifies
  INVENTORY ||--o{ MOVEMENTS : "ledger"
  INVENTORY ||--o{ RESERVATIONS : reserves
  TRANSFERS ||--|{ TRANSFER_LINES : embeds
  TRANSFERS ||--o{ RESERVATIONS : allocates
  TRANSFERS ||--o{ MOVEMENTS : posts
  TRANSFERS ||--o{ AUDIT_EVENTS : records
  TRANSFERS ||--o{ OUTBOX : emits
  PLANS ||--o{ PROPOSALS : "selected legs"
  PROPOSALS ||--o{ TRANSFERS : creates
  AGENT_RUNS ||--o{ PROPOSALS : prepares
  OUTBOX ||--o{ PROCESSED_EVENTS : "consumer dedup"
```

| Collection | Key fields | Constraints / indexes |
|---|---|---|
| `users` | email, role, warehouseIds, passwordHash (hidden), active, failedLogins, lockedUntil, version | unique `email`; `(orgId, role)` |
| `sessions` | tokenHash, csrfToken, expiresAt | unique `tokenHash`; TTL on `expiresAt` |
| `warehouses` | code, type, address, geo, capabilities, status, version, lastActivityAt | unique `(orgId, code)` |
| `routes` | source, destination, costPerUnitPaise, leadTimeHours, capabilities, maxUnitsPerTransfer, active | unique `(orgId, source, destination)` |
| `materials` | sku, uom, scale, trackingMode, handlingRequirements, default safety/target, freightFactorBp | unique `(orgId, sku)`; `(orgId, category, sku)` |
| `lots` | materialId, lotNumber, firstSeenWarehouseId | unique `(orgId, materialId, lotNumber)` |
| `inventory` | warehouseId, materialId, lotKey, **onHand**, **reserved**, safetyStock, targetStock, version | unique `(orgId, warehouseId, materialId, lotKey)` |
| `reservations` | transferId, lineId, inventoryId, quantity, status ACTIVE/RELEASED/CONSUMED | unique `(orgId, transferId, inventoryId)` |
| `movements` | movementKey, type, delta, reservedDelta, onHandAfter, reservedAfter, transfer ref, actor, requestId | unique `(orgId, movementKey)`; history indexes by material/warehouse/transfer/time; `(inventoryId, createdAt)` for replay |
| `transfers` | number, status, priority, source/destination (+codes), lines[], materialIds, skus, workflowVersion, version, history[], milestones, dispatch, discrepancy, proposalId | unique `(orgId, number)`; `(orgId, status, createdAt, _id)`, source/destination/material/sku/neededBy/updatedAt indexes |
| `counters` | `_id = transfer:<org>:<year>`, seq | — |
| `audit_events` | entity, action, from/to, actor, requestId, correlationId, warehouseIds, redacted metadata | `(orgId, at, _id)`, `(orgId, entityId, at)`, `(orgId, warehouseIds, at)` |
| `idempotency_keys` | actorId, operation, key, payloadHash, response | unique `(orgId, actorId, operation, key)`; TTL 48 h |
| `outbox` | eventId, type, schemaVersion, aggregate, warehouseIds, payload, status, attempts, lease, nextAttemptAt | unique `eventId`; `(status, nextAttemptAt)` |
| `processed_events` | consumer, eventId | unique `(consumer, eventId)`; TTL 30 days |
| `alerts` | type, severity, state, **active**, fingerprint, evidence, refs | **partial unique** `(orgId, fingerprint)` where `active = true`; TTL on resolved |
| `plans` | kind, materialId, objective, algorithm, optimality, legs, result, policyVersion, inventoryVersions, expiresAt | TTL 7 days after expiry |
| `proposals` | state, planId, planHash, legs, rationale, inventoryVersions, transferIds, outcome, expiresAt, version | `(orgId, state, expiresAt)`; `(orgId, planHash, createdBy.id, state)` |
| `agent_runs` | threadId, status, prompt (redacted), intent, steps, evidence, answer, usage, provider, modelId | `(orgId, createdBy.id, createdAt)`, `(orgId, threadId, createdAt)` |
| `policies` / `policy_history` | version, policy, changeNote | unique `orgId` / `(orgId, version)` |
| `analytics_movement_daily`, `analytics_projection_state` | per-day counters, freshness | unique `(orgId, day)` / `(orgId, name)` |

## Invariants

1. `0 ≤ reserved ≤ onHand` for every inventory row (conditional updates + post-update assertion).
2. `Σ reservations(ACTIVE).quantity == inventory.reserved` per position (asserted in concurrency tests).
3. Ledger replay: `Σ movements.delta == onHand` and `Σ movements.reservedDelta == reserved` per position (`reconcilePosition`, shown in the UI).
4. A completed transfer has exactly one `OUT` and at most one `IN` movement per line (unique keys).
5. Conservation per completed transfer: `dispatched = accepted + variance`.
6. Indexes are created explicitly at startup (`ensureSchema`); `autoIndex` is off.

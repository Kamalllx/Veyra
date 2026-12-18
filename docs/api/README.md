# API

- Interactive explorer: `GET /api/docs` (Swagger UI) · machine-readable: `GET /api/openapi.json` · snapshot: [`openapi.json`](openapi.json) (70 operations)
- Base path `/api/v1`. JSON only. Quantities are integers in the material's base unit (`10^-scale` of its UOM); money is integer paise.

## Conventions

| Concern | Rule |
|---|---|
| Auth | `POST /auth/login` sets an `HttpOnly` session cookie and returns `csrfToken`; `GET /auth/me` returns user, CSRF token and feature flags |
| CSRF | every non-GET request sends `X-CSRF-Token` |
| Idempotency | stock-affecting commands require `Idempotency-Key` (8–128 URL-safe chars); replays return the original body with `Idempotent-Replayed: true` |
| Concurrency | mutable resources carry `version`; commands send `expectedVersion` → `409 VERSION_CONFLICT` if stale |
| Errors | `{ "error": { "code", "message", "requestId", "details?" } }` — 400 validation · 401 · 403 · 404 (also for out-of-scope records) · 409 rule/version/idempotency · 429 · 503 |
| Pagination | `limit` + opaque `cursor` (keyset on sort field + `_id`); responses include `nextCursor` |
| Tracing | `X-Request-Id` echoed/generated; `X-Correlation-Id` propagated into audit and events |

## Main resources

| Area | Endpoints |
|---|---|
| Auth & access | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `POST /auth/password`, `GET/POST /users`, `PUT /users/:id/access` |
| Warehouses & routes | `GET/POST /warehouses`, `GET/PATCH /warehouses/:id`, `POST /warehouses/:id/archive|reactivate`, `GET/PUT /routes` |
| Materials | `GET/POST /materials`, `GET/PATCH /materials/:id`, `GET /materials/categories` |
| Inventory | `GET /inventory`, `GET /inventory/:id`, `POST /inventory/adjustments`, `PUT /inventory/:id/policy`, `GET /movements` |
| Transfers | `GET/POST /transfers`, `GET /transfers/export.csv`, `GET /transfers/:id`, `/timeline`, `/movements`, `/audit`, `POST /transfers/:id/actions/{approve,reject,cancel,dispatch,receive,resolve,complete}`, `GET /workflows/transfer`, `GET /discrepancies` |
| Intelligence | `GET /alerts`, `POST /alerts/:id/acknowledge`, `POST /intelligence/scan`, `POST /intelligence/rebalance`, `POST /intelligence/compare`, `POST /intelligence/simulate`, `GET /intelligence/plans/:id`, `GET /intelligence/network` |
| Proposals | `GET/POST /proposals`, `GET /proposals/:id`, `POST /proposals/:id/confirm|reject` |
| AI | `POST /ai/runs` (202, async), `GET /ai/runs`, `GET /ai/runs/:id`, `GET /ai/status`, `POST /ai/status/check` |
| Analytics & audit | `GET /dashboard`, `GET /analytics`, `GET /traceability`, `GET /audit`, `GET /audit/actions`, `GET /audit/export.csv` |
| Platform | `GET /events/stream` (SSE), `GET /system/events`, `POST /system/events/replay`, `GET /system/metrics`, `GET /policy`, `PUT /policy`, `GET /policy/history`; health: `/health/live`, `/health/ready` |
| Internal (port 4001, service token, never public) | `POST /internal/v1/outbox/claim`, `/outbox/:id/complete|fail`, `/events/:id/process`, `/scans/radar`, `/maintenance`, `GET /outbox/stats` |

## Example

```bash
curl -c jar -H 'Content-Type: application/json' -d '{"email":"blr.manager@veyra.demo","password":"Veyra@Demo2026"}' http://localhost:4000/api/v1/auth/login
# → { "user": {...}, "csrfToken": "…", "features": {...} }
curl -b jar -X POST http://localhost:4000/api/v1/transfers/<id>/actions/approve \
  -H "X-CSRF-Token: <token>" -H "Idempotency-Key: $(uuidgen)" -H 'Content-Type: application/json' \
  -d '{"expectedVersion": 0}'
```

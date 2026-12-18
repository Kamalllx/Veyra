# ADR 0011 — Live updates via Server-Sent Events sourced from the outbox

- Status: Accepted

## Decision

- Each API replica opens **one MongoDB change stream** on outbox inserts (falls back to polling the outbox every 2 s with a look-back window and event-id de-duplication if change streams are unavailable) and fans out to its connected browsers over **SSE** (`GET /api/v1/events/stream`).
- Messages are **invalidation hints** (`eventId`, `type`, `aggregateType`, `aggregateId`) filtered by organisation and warehouse scope; the browser refetches authoritative data through REST. No business data travels on the stream.
- Because the source is the shared database, every replica sees every event — no in-memory emitter is a single point of truth.
- The client reconnects with backoff, shows `Live` / `Polling` status, and TanStack Query polling intervals remain as the fallback.
- SSE was chosen over WebSockets: one-directional, works through CloudFront/ALB with a 20 s heartbeat, and needs no extra infrastructure.

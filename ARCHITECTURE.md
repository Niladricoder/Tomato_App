# Tomato Live — System Architecture

## 1. Overview

Tomato Live is a food delivery platform connecting customers, restaurants, riders and operations staff. Its backend coordinates order placement, payment confirmation, asynchronous rider dispatch and live delivery tracking. The design targets 50,000 orders per day in a single city; this is a design target, not a verified benchmark.

## 2. High-level design (HLD)

```mermaid
flowchart TD
    C[Customer / Restaurant / Rider / Ops] --> F[React + Vite frontend]
    F -->|HTTP API| A[Fastify API]
    A -->|SSE| F
    A --> P[(PostgreSQL)]
    A --> R[(Redis)]
    R --> W[BullMQ worker]
    W --> P
    W --> R
    A --> G[Gemini support]
    H[Payment provider] -->|Signed webhook| A
```

| Component | Responsibility |
| --- | --- |
| React frontend | Customer ordering, tracking map, restaurant kitchen portal, rider offers and ops views |
| Fastify / TypeScript | REST endpoints, role-based access, validation, SSE and OpenAPI docs |
| PostgreSQL | Durable orders, offers, payments, idempotency records and outbox |
| Redis | Rider GEO positions, heartbeats, Pub/Sub, queues and rate limits |
| BullMQ worker | Dispatch, offer expiry, offline reaping, location flushing and outbox relay |
| Gemini | Grounded support responses using tools, with deterministic fallback |

## 3. Low-level design (LLD)

### Order lifecycle

```mermaid
stateDiagram-v2
    PLACED --> ACCEPTED
    ACCEPTED --> READY
    READY --> PICKED_UP
    PICKED_UP --> DELIVERED
```

Customers submit orders with an `Idempotency-Key`. Role-scoped status transitions enforce the order lifecycle and cancellation rules. Moving an order to READY enqueues dispatch rather than blocking the HTTP request.

### Rider dispatch and concurrency

1. Find nearby eligible riders using Redis GEO and heartbeat data.
2. Create a pending offer with a default 30-second expiry.
3. On acceptance, lock the order, rider and offer rows in that order in a PostgreSQL transaction.
4. Check order readiness, unassigned status, offer expiry and rider capacity. Commit the assignment only if all checks pass.
5. Use a partial unique index on accepted offers per order and a capacity check constraint as additional safeguards.
6. Expired offers are handled idempotently; dispatch tries the next eligible rider and expands the search radius as needed.

```mermaid
sequenceDiagram
    participant A as API
    participant W as Worker
    participant R as Redis
    participant P as PostgreSQL
    A->>W: Enqueue READY order
    W->>R: Find nearby online riders
    W->>P: Create pending offer
    A->>P: Accept offer with row locks
    P-->>A: Assignment committed or rejected
    W->>P: Expire pending offer if timed out
```

### Live tracking

Riders send location updates to the API. Redis pipelines update GEO positions, heartbeat and location data. Redis Pub/Sub distributes location and ETA events to API instances, which forward them to authorized SSE clients. A location flusher persists batched updates to PostgreSQL every 15 seconds. Riders silent for 60 seconds are considered offline; a reaper runs every 10 seconds. SSE streams send snapshots, status, location, ETA and keep-alives.

### Payments and support

Payment confirmation uses a server-to-server webhook with raw-body HMAC-SHA256 verification, a timestamp replay window and idempotency. Demo payment simulation is local-only. Support requests use authorized order data and Gemini tool calling, with a deterministic delay classifier and fallback when AI is unavailable.

## 4. API boundaries

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/api/orders` | Create idempotent order |
| GET | `/api/orders/:id` | Order details and ETA |
| POST | `/api/orders/:id/status` | Role-scoped transition |
| GET | `/api/orders/:id/track` | SSE tracking |
| POST | `/api/riders/:id/location` | Rider GPS update |
| GET | `/api/riders/:id/offers` | Active offers |
| POST | `/api/riders/:id/offers/:offerId/accept` | Atomic acceptance |
| POST | `/api/payments/webhook` | Signed payment event |
| POST | `/api/support/ask` | Grounded support |
| GET | `/api/ops/delays` | Admin delay view |

Interactive API documentation is available at `/docs`.

## 5. Deployment and configuration

The frontend can be hosted on Vercel and the API on Render, with Neon PostgreSQL and Upstash Redis. Set `VITE_API_URL` to the API origin in the frontend build environment. Configure backend database and Redis URLs, JWT and webhook secrets, and optional Gemini credentials in server-side environment variables. Never expose secrets through `VITE_*` variables.

The default `RUN_WORKER=true` embeds the worker in the API process. For independent scaling, set `RUN_WORKER=false` on API replicas and run `node dist/worker.js` separately. Keep evaluation actor provisioning disabled in production. Health and readiness endpoints are `/health` and `/ready`.

## 6. Reliability and scaling

- Keep high-frequency GPS writes in Redis and batch durable updates.
- Use database transactions, consistent lock ordering and constraints to prevent double assignments.
- Use delayed jobs and idempotent processing for offer expiry.
- Use Redis-backed rate limiting and Pub/Sub for multi-instance coordination.
- Use an outbox relay for durable event delivery; the default relay interval is five seconds.
- Support two-order route batching and surge-aware dispatch priority.

## 7. Testing

```bash
npm run typecheck
npm run build
npm run test:unit
npm run test:integration
```

Integration tests require PostgreSQL and Redis. The simulator can exercise moving riders and orders:

```bash
BASE_URL=http://localhost:3000 SIM_RIDERS=100 SIM_ORDERS=200 npm run simulate
```

Validate concurrent acceptance, expired offers, capacity limits, webhook replay protection, authorization and tracking delivery. Load testing is required to establish actual throughput.

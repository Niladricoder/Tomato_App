# Tomato Live — System Design & Architecture Blueprint

> **Goal:** Handle **50,000 orders/day** in one city with sub-second nearest-rider dispatch, **zero double assignments**, strict rider capacity enforcement, real-time tracking with live ETA, signed/idempotent payment webhooks, and grounded AI support.

---

## 1. Capacity Estimation & Scale Targets

### Traffic & Concurrency Math (50,000 orders/day)

| Metric | Assumption | Estimate |
| :--- | :--- | :--- |
| Daily orders | Given | **50,000 orders/day** |
| Average order rate | `50,000 / 86,400 s` | **0.58 orders/sec** |
| Sustained peak rate | 40% of orders in a 2-hr dinner window (`20,000 / 7,200 s`) | **2.8 orders/sec** *(~eval simulator: 300 in 2 min = 2.5/s)* |
| Burst peak rate | 3× sustained peak | **8–10 orders/sec** |
| Concurrent online riders (peak) | 30-min avg cycle, ~2 deliveries/hr/rider (peak) | **1,500–5,000 riders** |
| Rider location writes | 1 ping every **5 seconds** per online rider | **300–1,000 writes/sec** |
| Nearest-rider GEO queries | 1–3 retries per `READY` order | **10–30 reads/sec** |
| Concurrent SSE tracking streams | 1 open stream per active order | **2,500–5,000 connections** |
| Outbound SSE events | 1 push per rider ping for each active assigned order | **500–1,500 msgs/sec** |
| PostgreSQL order storage | ~2 KB/order + ~5 audit event rows/order | **~100–150 MB/day (~3–4.5 GB/mo)** |
| AI support requests | ~5% of orders ask support | **~2,500/day (~0.03–0.2 QPS)** |

### Key Design Takeaway
- **Orders, payments, offers, and state transitions** are relatively low-QPS (~10/sec peak) but require **strict ACID consistency** → **PostgreSQL**.
- **Rider pings (up to 1,000/s), geospatial lookups, online heartbeats, Pub/Sub fan-out, dispatch queues, and rate limits** are high-churn / ephemeral → **Redis**.
- A **single modular monolith deployable** (API + worker process from the same codebase) handles 50k/day comfortably with huge headroom, while keeping horizontal scaling straightforward.

---

## 2. High-Level Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients & External Services"]
        C["Customer App / SSE"]
        R["Rider App (5s GPS Ping)"]
        M["Restaurant Portal"]
        P["Payment Provider (HMAC Webhook)"]
        E["Eval Harness / Simulator"]
    end

    subgraph App["Tomato Live (Modular Monolith — Horizontally Scalable)"]
        API["HTTP API Server (Auth, Validation, Rate Limit, OpenAPI /docs)"]
        SSE["SSE Tracking Gateway (/api/orders/:id/track)"]
        W["Async Dispatch & Timeout Worker"]
        SW["Background Jobs (Offline Reaper + Location Batch Flusher)"]
        AI["AI Support Module (Tool-Calling LLM + Delay Classifier)"]
    end

    subgraph Data["Data & Messaging Layer"]
        PG[("PostgreSQL (ACID Source of Truth)")]
        RD[("Redis (GEO, Heartbeats, Pub/Sub, Queue, Rate Limits)")]
    end

    LLM["Gemini API (or OpenAI/Anthropic)"]

    C --> API
    C --> SSE
    R --> API
    M --> API
    P --> API
    E --> API

    API -->|"Orders, Payments, Accept Tx"| PG
    API -->|"GEOADD, Heartbeat, Pub/Sub, Enqueue"| RD
    API --> AI
    AI -->|"Read-only tools"| PG
    AI -->|"Live loc / ETA"| RD
    AI --> LLM

    RD -->|"Dispatch & 30s Timeout Jobs"| W
    W -->|"GEOSEARCH, Candidate Filter"| RD
    W -->|"Create Offer, Expire Offer"| PG
    W -->|"Publish Assignment Events"| RD

    RD -->|"Pub/Sub order:track:id"| SSE
    SW -->|"Reap >60s silent riders"| RD
    SW -->|"Batch flush status / breadcrumbs"| PG
```

### Horizontal Scaling Path (if load grows 10×)
1. **API & SSE replicas:** Stateless behind a load balancer; **Redis Pub/Sub** fans out updates to whichever replica holds the customer's SSE connection (no sticky sessions required).
2. **Dispatch workers:** Scale independently by consuming the same Redis queue; **PostgreSQL row locks + partial unique indexes** prevent double assignment even with 10+ concurrent workers.
3. **Location ingestion:** Can be split into a dedicated lightweight service if pings exceed ~20k/s; Redis Cluster shards keys by city/zone prefix.

---

## 3. Recommended Tech Stack & Tools

### Best-Fit Options (Pick One)

| Layer | Option A (Recommended: TS) | Option B (Fastest Build: Python) | Option C (Max Raw Perf: Go) |
| :--- | :--- | :--- | :--- |
| **Runtime & Framework** | Node.js 22 + **Fastify** (TypeScript) | Python 3.12 + **FastAPI** (async) | Go 1.23 + **Gin / Chi** |
| **Validation & OpenAPI** | **Zod** + `@fastify/swagger` / Scalar at `/docs` | **Pydantic v2** (built-in `/docs`) | `go-playground/validator` + `swaggo` |
| **Queue & Delayed Jobs** | **BullMQ** (Redis-backed, native 30s delay & retries) | **Arq** or **Celery** (Redis) | **Asynq** (Redis-backed) |
| **ORM / DB Driver** | **Drizzle ORM** or **Prisma** + `pg` | **SQLAlchemy 2 (async)** + `asyncpg` | **pgx** + `sqlc` |
| **Redis Client** | `ioredis` | `redis.asyncio` | `go-redis/v9` |
| **Auth (JWT)** | `@fastify/jwt` or `jose` | `PyJWT` / `python-jose` | `golang-jwt/jwt` |
| **AI Support (M7)** | `@google/genai` (Gemini tool calling) | `google-genai` (Gemini tool calling) | REST / official SDK |
| **Testing** | **Vitest** + Testcontainers | **pytest-asyncio** + httpx | `go test -race` |

> **Why Fastify (TS) or FastAPI (Python)?**
> Both handle 5,000+ concurrent SSE streams and 1,000+ req/s easily on a single instance, have first-class OpenAPI `/docs` generation, clean schema validation, and fast iteration for the exact eval contract and AI tool-calling.

### Supporting Tools & Infrastructure

| Tool | Purpose | Free / Local / Deploy Choice |
| :--- | :--- | :--- |
| **PostgreSQL 16** | ACID orders, state events, offers, payments, idempotency | Docker local; **Neon**, **Supabase**, or **Render/Railway Postgres** |
| **Redis 7** | GEO index, heartbeats, Pub/Sub, BullMQ/Arq queue, rate limits | Docker local; **Upstash** *(watch Pub/Sub & BullMQ command limits)*, **Redis Cloud**, or **Render/Railway Redis** |
| **Docker & Docker Compose** | One-command local stack (API, Worker, Postgres, Redis) | Docker Desktop |
| **Structured Logging** | JSON logs with `request_id`, `order_id`, `offer_id`, `rider_id` | `pino` (Node) / `structlog` (Python) |
| **Metrics / Health** | `/health` (liveness), `/ready` (DB+Redis check), optional `/metrics` | Prometheus format or provider dashboard |
| **CI/CD** | Automated lint, unit tests, and race-condition integration tests | GitHub Actions |
| **Deployment** | Public HTTPS URL for eval harness (supports SSE unbuffered!) | **Railway**, **Render**, **Fly.io**, or **Google Cloud Run** |

> [!WARNING]
> **Upstash / Serverless Redis Caveat:** Queue libraries like **BullMQ** use Lua scripts and blocking commands (`BZPOPMIN`) that generate high request volume and can hit free-tier caps quickly. For a persistent container deployment (Railway / Render / Fly.io), a standard **Redis 7** instance is far safer and cheaper.

> [!NOTE]
> **Deployment Note for SSE:** Ensure your reverse proxy disables response buffering by sending header `X-Accel-Buffering: no` and emits `: keep-alive\n\n` every 15 seconds.

### Suggested Modular Folder Layout (Single Deployable)
```text
src/
├── config/           # Env validation (JWT_SECRET, WEBHOOK_SECRET, ENABLE_EVAL_HOOKS, etc.)
├── db/               # Schema, migrations, transaction helpers
├── redis/            # Redis client, GEO helpers, Pub/Sub, rate limiter
├── middleware/       # JWT auth, RBAC guards, error envelope, request ID, raw body capture
├── modules/
│   ├── auth/         # Login/token helpers, role checks
│   ├── orders/       # Create (idempotent), state machine, GET order
│   ├── payments/     # Raw-body HMAC-SHA256 webhook, replay guard, idempotency
│   ├── riders/       # Location ingestion, heartbeat, offline reaper, active offers
│   ├── dispatch/     # Queue producer, async worker, 30s timeout handler, atomic accept
│   ├── tracking/     # SSE gateway, ETA calculator (Haversine + smoothed speed)
│   ├── support/      # AI tool-calling endpoint + deterministic delay classifier
│   └── eval/         # POST /api/eval/actors (gated by ENABLE_EVAL_HOOKS=true)
├── worker.ts         # Queue worker + offline reaper + optional location batch flusher
├── server.ts         # Fastify/FastAPI entrypoint + OpenAPI /docs registration
└── scripts/
    └── simulator.ts  # G2: 200+ orders, 100 moving riders, concurrency verifier
```

---

## 4. Data Model & Keyspace Design

### PostgreSQL Schema (Source of Truth)

```sql
-- Actors (simplified; separate profile fields per role)
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role TEXT NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  password_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE restaurants (
  id UUID PRIMARY KEY REFERENCES users(id),
  name TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL
);

CREATE TABLE riders (
  id UUID PRIMARY KEY REFERENCES users(id),
  capacity INT NOT NULL DEFAULT 2 CHECK (capacity >= 1),
  active_order_count INT NOT NULL DEFAULT 0 CHECK (active_order_count >= 0 AND active_order_count <= capacity),
  status TEXT NOT NULL DEFAULT 'OFFLINE' CHECK (status IN ('ONLINE', 'OFFLINE')),
  last_lat DOUBLE PRECISION,
  last_lng DOUBLE PRECISION,
  last_seen_at TIMESTAMPTZ,
  avg_speed_kmh DOUBLE PRECISION NOT NULL DEFAULT 22.0
);

-- Core Orders Table
CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES users(id),
  restaurant_id UUID NOT NULL REFERENCES restaurants(id),
  rider_id UUID REFERENCES riders(id),
  status TEXT NOT NULL CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  payment_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (payment_status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED')),
  total NUMERIC(10, 2) NOT NULL CHECK (total >= 0),
  delivery_lat DOUBLE PRECISION NOT NULL,
  delivery_lng DOUBLE PRECISION NOT NULL,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  surge_multiplier NUMERIC(4, 2) NOT NULL DEFAULT 1.00,
  delay_reason TEXT,
  version INT NOT NULL DEFAULT 1,
  placed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at TIMESTAMPTZ,
  ready_at TIMESTAMPTZ,
  picked_up_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_orders_status ON orders(status);
CREATE INDEX idx_orders_rider_active ON orders(rider_id) WHERE status IN ('READY', 'PICKED_UP');
CREATE INDEX idx_orders_customer ON orders(customer_id, placed_at DESC);

-- Idempotency Keys (M2)
CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  actor_id UUID NOT NULL,
  request_hash TEXT NOT NULL,
  response_code INT NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (key, actor_id)
);

-- Order State Audit Log (M2 + M7 AI tool)
CREATE TABLE order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id),
  from_status TEXT,
  to_status TEXT NOT NULL,
  actor_id UUID,
  actor_role TEXT,
  reason TEXT,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_order_events_order ON order_events(order_id, created_at);

-- Dispatch Offers (M4 — Critical Concurrency Guarantees)
CREATE TABLE dispatch_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id),
  rider_id UUID NOT NULL REFERENCES riders(id),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'REJECTED', 'SUPERSEDED')),
  attempt_number INT NOT NULL DEFAULT 1,
  distance_km DOUBLE PRECISION,
  score DOUBLE PRECISION,
  offered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  responded_at TIMESTAMPTZ
);
-- Defense-in-depth: mathematically impossible for one order to have 2 ACCEPTED offers
CREATE UNIQUE INDEX uq_order_single_accepted_offer
  ON dispatch_offers(order_id) WHERE status = 'ACCEPTED';
CREATE INDEX idx_offers_rider_pending
  ON dispatch_offers(rider_id, expires_at) WHERE status = 'PENDING';
CREATE INDEX idx_offers_order_status
  ON dispatch_offers(order_id, status);

-- Payment Webhook Deduplication (M6)
CREATE TABLE payment_events (
  event_id TEXT PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES orders(id),
  event_type TEXT NOT NULL,
  amount NUMERIC(10, 2),
  payload JSONB NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Transactional Outbox (Guarantees dispatch job is never lost on crash)
CREATE TABLE outbox_events (
  id BIGSERIAL PRIMARY KEY,
  topic TEXT NOT NULL,
  payload JSONB NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_outbox_unpublished ON outbox_events(id) WHERE published_at IS NULL;
```

### Redis Keyspace Design (Hot Path)

| Key Pattern | Type | TTL | Purpose |
| :--- | :--- | :--- | :--- |
| `riders:geo` | `GEO` (Sorted Set) | None (reaped) | Spatial index of online riders (`GEOADD` / `GEOSEARCH`) |
| `riders:last_seen` | `ZSET` | None (reaped) | Score = Unix epoch seconds of last ping; offline check `> 60s` |
| `rider:loc:<rider_id>` | `HASH` | `120s` | `{lat, lng, speed_kmh, heading, updated_at}` |
| `rider:active_orders:<rider_id>` | `SET` | `6h` (refreshed) | Active `order_id`s assigned to this rider (for fan-out on ping) |
| `rider:pending_offers:<rider_id>` | `SET` | `120s` | Soft reservation count so worker doesn't spam one rider |
| `order:tried:<order_id>` | `SET` | `1h` | Riders already offered & expired/rejected for this order |
| `order:track:<order_id>` | `Pub/Sub` | N/A | Live channel for status, rider location, and ETA events |
| `zone:demand:<geohash>` / `zone:supply:<geohash>` | `STRING` (INCR) | `120s` | Bonus: surge ratio per city cell |
| `rl:<scope>:<id>:<window>` | `STRING` / `ZSET` | Window | Bonus: sliding-window / fixed-window rate limiter |

---

## 5. Module-by-Module Design

### M1: Auth, Roles, Validation & Error Envelope
- **Roles:** `customer`, `restaurant`, `rider`, `admin` signed in JWT payload (`sub`, `role`, `iat`, `exp`).
- **RBAC rules:**
  - `POST /api/orders` → `customer` (or `admin`)
  - `GET /api/orders/:id`, `GET /api/orders/:id/track`, `POST /api/support/ask` → owning `customer`, owning `restaurant`, assigned `rider`, or `admin`
  - `POST /api/orders/:id/status` → owning `restaurant` (`ACCEPTED`, `READY`, `CANCELLED`), assigned `rider` (`PICKED_UP`, `DELIVERED`), `customer` (`CANCELLED` while `PLACED`/`ACCEPTED`), `admin` (all legal transitions)
  - `POST /api/riders/:id/location`, `GET /api/riders/:id/offers`, `POST /api/riders/:id/offers/:offerId/accept` → matching `rider` (`jwt.sub === :id`) or `admin`
- **Single consistent error format everywhere:**
```json
{
  "error": {
    "code": "INVALID_STATE_TRANSITION",
    "message": "Cannot transition order from PLACED to READY",
    "details": { "order_id": "...", "from": "PLACED", "to": "READY" },
    "request_id": "req_01J..."
  }
}
```
- **HTTP status conventions:** `400` validation, `401` auth/webhook signature, `403` RBAC, `404` missing, `409` illegal state / conflict / offer expired / double-accept / idempotency payload mismatch, `422` payment required before accept (or `402`/`409`), `429` rate limit.

---

### M2: Order State Machine & Idempotency

```mermaid
stateDiagram-v2
    [*] --> PLACED : POST /api/orders (payment_status = PENDING)
    PLACED --> ACCEPTED : Restaurant accepts (ONLY if payment_status == SUCCEEDED)
    ACCEPTED --> READY : Restaurant marks ready (Enqueues Dispatch Job)
    READY --> PICKED_UP : Assigned rider picks up
    PICKED_UP --> DELIVERED : Assigned rider delivers (decrements active_order_count)

    PLACED --> CANCELLED : Customer / Restaurant / Admin
    ACCEPTED --> CANCELLED : Customer / Restaurant / Admin
    READY --> CANCELLED : Restaurant / Admin (releases rider if assigned)
```

- **Strict transition map** enforced inside the `SELECT ... FOR UPDATE` transaction on `orders`.
- **Payment gate:** `PLACED → ACCEPTED` checks `payment_status === 'SUCCEEDED'`. If not paid, reject with `409 Conflict` (`PAYMENT_REQUIRED`).
- **Idempotent `POST /api/orders`:**
  1. Require `Idempotency-Key` header (return `400` if missing).
  2. Hash canonical request body (`SHA-256`).
  3. Attempt insert/lookup in `idempotency_keys (key, actor_id)` inside the same transaction as order creation.
     - Same key + same `request_hash` → return stored `response_code` + `response_body` (no duplicate order!).
     - Same key + different `request_hash` → return `409 Conflict` (`IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`).
     - New key → create order, write `order_events`, store response in `idempotency_keys`, commit.
- **Order JSON requirement:** Always includes at least `id`, `status`, and `total` (plus `payment_status`, `rider_id`, `restaurant_id`, `customer_id`, `eta_seconds`, timestamps, etc.).

---

### M3: High-Frequency Rider Locations & Offline Detection
- **`POST /api/riders/:id/location`** (every 5s per rider, ~300–1,000 writes/sec):
  1. Validate `lat` ∈ `[-90, 90]`, `lng` ∈ `[-180, 180]`, optional `speed_kmh`, `heading`, `recorded_at`.
  2. Single **Redis Pipeline** (1 network round-trip, sub-millisecond!):
     - `GEOADD riders:geo <lng> <lat> <rider_id>`
     - `ZADD riders:last_seen <now_unix> <rider_id>`
     - `HSET rider:loc:<rider_id> lat <lat> lng <lng> speed <ema_speed> heading <h> updated_at <iso>`
     - `EXPIRE rider:loc:<rider_id> 120`
     - `SMEMBERS rider:active_orders:<rider_id>`
  3. For each active `order_id` assigned to that rider:
     - Recompute live **ETA** (see M5).
     - `PUBLISH order:track:<order_id>` with `{ type: "rider.location", lat, lng, eta_seconds, eta_at, updated_at }`.
  4. **Never write every ping synchronously to Postgres.** A background flusher runs every 15–30 seconds to bulk-`UNNEST` update `riders.last_lat/last_lng/last_seen_at/status` for durability and AI support inspection.
- **60-Second Offline Detection (Two-Layer Guarantee):**
  1. **Lazy read-time check (exact):** During dispatch candidate filtering, fetch `ZSCORE riders:last_seen <rider_id>`. If missing or `now - last_seen > 60`, skip the rider immediately.
  2. **Periodic Reaper (every 10s):** Runs `ZRANGEBYSCORE riders:last_seen -inf (now - 60)` → removes stale riders from `riders:geo` and `riders:last_seen`, marks `status = 'OFFLINE'` in Postgres. *(Active orders stay attached and are flagged in delay classification as `RIDER_OFFLINE_STALE_GPS` so ops can intervene.)*

---

### M4: Async Dispatch Worker & Zero-Double-Assignment Protocol

```mermaid
sequenceDiagram
    participant R as Restaurant
    participant API as Order API
    participant PG as PostgreSQL
    participant Q as Redis Queue (BullMQ)
    participant W as Dispatch Worker
    participant RD as Redis GEO + Pub/Sub
    participant D1 as Rider 1
    participant D2 as Rider 2

    R->>API: POST /api/orders/:id/status (READY)
    API->>PG: Tx: ACCEPTED -> READY + insert outbox_events
    API-->>R: 200 OK (never blocks on dispatch!)
    API->>Q: Enqueue dispatch.order (order_id)

    Q->>W: Consume dispatch.order
    W->>PG: Verify order is READY & rider_id IS NULL
    W->>RD: GEOSEARCH expanding radius (2 -> 5 -> 10 -> 20 km)
    W->>RD: Filter offline (>60s), already tried, and over-capacity
    W->>PG: Insert dispatch_offer (PENDING, expires_at = now + 30s)
    W->>Q: Enqueue offer.timeout (offer_id, delay = 30s)

    D1->>API: GET /api/riders/:id/offers
    API->>PG: SELECT PENDING & expires_at > now()
    API-->>D1: { offers: [{ offer_id, order_id }] }

    alt Rider 1 accepts within 30s
        D1->>API: POST /api/riders/:id/offers/:offerId/accept
        API->>PG: Tx: FOR UPDATE (order, rider, offer) -> check READY, rider_id IS NULL, active < capacity, not expired
        API->>PG: Set offer=ACCEPTED, order.rider_id=D1, rider.active_order_count += 1
        API->>RD: SADD rider:active_orders:D1 order_id + PUBLISH order.assigned
        API-->>D1: 200 OK
    else Rider 1 times out (30s elapses)
        Q->>W: Consume offer.timeout (offer_id)
        W->>PG: UPDATE dispatch_offers SET status='EXPIRED' WHERE id=offer_id AND status='PENDING'
        W->>RD: SADD order:tried:order_id D1
        W->>Q: Re-enqueue dispatch.order (next nearest rider D2)
        Note over D1,API: If D1 tries to accept late -> 409 OFFER_EXPIRED
        W->>PG: Create new offer for D2 (30s)
    end
```

#### Locking Order (Deadlock Prevention)
When accepting an offer, **always acquire row locks in deterministic order**:
1. `orders` row (`FOR UPDATE`)
2. `riders` row (`FOR UPDATE`)
3. `dispatch_offers` row (`FOR UPDATE`)

#### Four Defense-in-Depth Layers Against Races
1. **Atomic Transaction Invariants:** Checks `offer.status === 'PENDING'`, `offer.expires_at > now()`, `order.status === 'READY'`, `order.rider_id IS NULL`, and `rider.active_order_count < rider.capacity` inside one DB transaction using **DB server time `now()`**.
2. **Partial Unique Index:** `UNIQUE (order_id) WHERE status = 'ACCEPTED'` prevents two accepted offers even if application logic ever had a bug.
3. **DB CHECK Constraint:** `CHECK (active_order_count >= 0 AND active_order_count <= capacity)` makes over-capacity mathematically impossible.
4. **Capacity Lifecycle:** Increment `active_order_count` atomically on offer acceptance; decrement atomically **only** on transition to `DELIVERED` or `CANCELLED` (when `rider_id IS NOT NULL`). Also remove `order_id` from Redis `rider:active_orders:<rider_id>` on terminal state.

#### Note on Single-Order vs Multi-Offer Strategy
- For each `READY` order, offer **sequentially** to 1 best rider at a time (30s window). This matches the brief directly and prevents mass-offer storms.
- **Soft hold** (optional): check `active_order_count + pending_offers_count < capacity` when selecting candidates so a capacity-2 rider isn't simultaneously flooded with 5 offers — and expire the soft hold cleanly when the offer expires or is accepted.
- **No riders found:** Retry with expanding radius (`2 km → 5 km → 10 km → 20 km`), then park with backoff retry (e.g., every 10s up to 5 min) and flag `delay_reason = 'NO_RIDER_AVAILABLE'`.

---

### M5: Live Tracking (SSE) & ETA Engine
- **Protocol:** **SSE (`GET /api/orders/:id/track`)** — native HTTP, works cleanly through proxies/browsers/`curl`/automated tests, simple reconnect via `Last-Event-ID`.
- **Connection lifecycle:**
  1. Authenticate & authorize caller for `:id`.
  2. Set headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`, `X-Accel-Buffering: no`.
  3. Immediately send `event: snapshot` containing current order state, rider position (if assigned), and initial ETA.
  4. Subscribe to Redis Pub/Sub `order:track:<order_id>` (shared subscriber multiplexed in-process per replica — **1 Redis connection per Node/Python instance**, NOT 1 per customer!).
  5. Stream `event: status`, `event: location`, `event: eta` JSON payloads as they arrive.
  6. Send `: keep-alive\n\n` every 15s.
  7. Clean up listener on socket close (prevent memory leaks!).
- **ETA Formula (zero external API dependency, always sensible & updating):**
  - Road distance ≈ `Haversine(a, b) × 1.35` (urban tortuosity factor).
  - Rider speed = EMA-smoothed instantaneous speed clamped to `[12 km/h, 45 km/h]`, default `22 km/h` if stationary/missing.
  - Phase calculation:
    - `PLACED` / `ACCEPTED`: restaurant prep estimate + city average pickup time (e.g., `12–20 min`).
    - `READY` (unassigned): `avg_dispatch_wait (3 min) + time(rest → cust)`.
    - `READY` (assigned): `time(rider → rest) + pickup_buffer (2 min) + time(rest → cust)`.
    - `PICKED_UP`: `time(rider → cust) + dropoff_buffer (1 min)`.
    - `DELIVERED` / `CANCELLED`: `eta_seconds = 0`.

---

### M6: Payment Webhook Verification & Replay Protection
- **Critical Gotcha:** Capture the **exact raw body bytes** (`Buffer`/`bytes`) on `POST /api/payments/webhook` **before** JSON parsing! Re-serializing parsed JSON (`JSON.stringify`) breaks HMAC due to whitespace/key order differences.
- **Verification steps:**
  1. Parse `X-Signature: t=<unix_seconds>,v1=<hex>`. Reject missing/malformed with `401`.
  2. **Replay window check:** Reject if `|now_unix - t| > 300` seconds with `401` (`WEBHOOK_TIMESTAMP_EXPIRED`).
  3. Compute `expected = HMAC_SHA256(WEBHOOK_SECRET, "${t}.${rawBody}")` as lowercase hex.
  4. Compare with **constant-time equality** (`crypto.timingSafeEqual` / `hmac.compare_digest`). Reject mismatch with `401` (`INVALID_SIGNATURE`).
  5. Parse JSON body and validate `id`, `type`, `data.order_id`, `data.amount`.
  6. **Idempotent processing transaction:**
     - `INSERT INTO payment_events (event_id, order_id, event_type, amount, payload) VALUES (...) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`.
     - If 0 rows returned → already processed → return `200 { "received": true, "duplicate": true }`.
     - Lock `orders` row `FOR UPDATE`, verify `Number(data.amount) === Number(order.total)` (reject mismatch with `400`).
     - If `type === 'payment.succeeded'`: set `payment_status = 'SUCCEEDED'` and record `order_events` entry.
- **Env config:** Set `WEBHOOK_SECRET=whsec_aiopen_r2_test` on deployment.

---

### M7: Grounded AI Support & Delay Classification
- **Endpoint:** `POST /api/support/ask` with `{ "order_id": "...", "question": "..." }`.
- **Architecture (strict zero-hallucination design):**
  1. Verify JWT caller owns the order (or is `admin`).
  2. Provide the LLM **read-only tools** (Gemini function calling or OpenAI/Anthropic tool use):
     - `get_order_snapshot(order_id)` → authoritative `status`, `payment_status`, `total`, timestamps
     - `get_order_events(order_id)` → full state transition timeline
     - `get_live_tracking(order_id)` → rider online/offline, GPS age, distance to rest/customer, `eta_seconds`
     - `get_dispatch_history(order_id)` → number of offers sent, timeouts, active offer expiry
     - `classify_delay(order_id)` → runs deterministic rule engine below
  3. **Deterministic Delay Classifier (used by both AI tool & Ops dashboard):**
     - `CANCELLED` — order cancelled
     - `ON_TIME` — within SLA thresholds
     - `PAYMENT_PENDING` — `PLACED` and payment not succeeded > 2 min
     - `RESTAURANT_PREP_DELAY` — `ACCEPTED` > 15 min without moving to `READY`
     - `NO_RIDER_AVAILABLE` — `READY` with no rider offered after attempts
     - `OFFER_TIMEOUT_CHURN` — `READY` with ≥ 2 expired/rejected offers
     - `RIDER_OFFLINE_STALE_GPS` — rider assigned, `last_seen > 60s`
     - `LONG_PICKUP_WAIT` — rider near restaurant (< 200 m) for > 5 min before `PICKED_UP`
     - `TRAFFIC_OR_SLOW_SPEED` — `PICKED_UP` with smoothed speed < 10 km/h or elapsed > 1.3× baseline
  4. **Post-generation grounding check & fallback:** If the LLM response mentions a status that doesn't match the fetched DB status, or if the LLM API times out/errors, return a deterministic grounded template constructed directly from the tool output. Never invent a status!
  5. **Ops visibility:** Persist latest `delay_reason` on `orders` and expose `GET /api/ops/delays` (admin-only summary grouped by reason).

---

## 6. Exact API Contract & Eval Test Hooks Checklist

| Endpoint | Auth | Notes / Exact Contract |
| :--- | :--- | :--- |
| `GET /docs` | Public | OpenAPI 3.1 / Swagger UI |
| `GET /health` & `GET /ready` | Public | Liveness & DB/Redis readiness |
| `POST /api/eval/actors` | Flag `ENABLE_EVAL_HOOKS=true` | Body: `{"riders", "restaurants", "customers", "near": {"lat", "lng"}, "rider_capacity": 2}` → Returns: `{"riders": [{"id", "token", "capacity"}], "restaurants": [{"id", "token"}], "customers": [{"id", "token"}]}` |
| `POST /api/orders` | `customer` | Requires `Idempotency-Key` header. Response includes `id`, `status`, `total`. |
| `GET /api/orders/:id` | Owner / assigned / `admin` | Includes `id`, `status`, `total`, `payment_status`, `rider_id`, `eta_seconds`, timestamps. |
| `POST /api/orders/:id/status` | Role-scoped | Validates state machine & payment gate. Moving to `READY` enqueues async dispatch. |
| `GET /api/orders/:id/track` | Owner / assigned / `admin` | SSE stream (`snapshot`, `status`, `location`, `eta`, `: keep-alive`). |
| `POST /api/riders/:id/location` | Matching `rider` | Redis GEO + heartbeat pipeline + Pub/Sub fan-out. |
| `GET /api/riders/:id/offers` | Matching `rider` | Returns `{"offers": [{"offer_id", "order_id"}]}` (only active, non-expired `PENDING` offers). |
| `POST /api/riders/:id/offers/:offerId/accept` | Matching `rider` | Atomic Tx with row locking; rejects expired/taken/over-capacity with `409`. |
| `POST /api/payments/webhook` | HMAC (`X-Signature`) | Raw body HMAC-SHA256 with `whsec_aiopen_r2_test`, ±300s replay window, idempotent `event_id`. |
| `POST /api/support/ask` | Owning `customer` / `admin` | Tool-calling grounded answer + structured `delay_reason`. |
| `GET /api/ops/delays` | `admin` | Optional ops view: delay counts & delayed orders. |

---

## 7. Walkthrough Prep (Exact Questions They Will Ask)

1. **How do you prevent double assignment?**
   - Dispatch runs asynchronously in a queue worker (not in the HTTP path). Acceptance executes a **single PostgreSQL transaction** locking `(order, rider, offer)` in deterministic order (`FOR UPDATE`), verifying `order.status = 'READY'`, `order.rider_id IS NULL`, `offer.status = 'PENDING'`, `offer.expires_at > now()`, and `rider.active_order_count < rider.capacity`. Backed by a **partial unique index** `UNIQUE (order_id) WHERE status = 'ACCEPTED'` and a `CHECK (active_order_count <= capacity)` constraint. Even under 100 concurrent accepts or multiple worker instances, exactly one wins and all others receive `409 Conflict`.
2. **What happens when a rider accepts after the 30-second timeout?**
   - Even if the delayed timeout worker job hasn't executed yet, the accept transaction checks `offer.expires_at > now()` against **PostgreSQL server time** (no client clock trust). If expired, it flips the offer to `EXPIRED` (if still `PENDING`), commits that state update, and returns `409 Conflict` (`OFFER_EXPIRED`). Meanwhile, the timeout job is idempotent (`WHERE status = 'PENDING'`) so it safely no-ops if already marked `EXPIRED`, adds the rider to `order:tried:<order_id>`, and offers the order to the next nearest eligible rider.
3. **How do location writes scale?**
   - Pings every 5s (up to ~1,000/s at peak for 5,000 riders) never hit PostgreSQL row-by-row. Each ping runs a single **Redis Pipeline** (`GEOADD` + `ZADD` heartbeat + `HSET` loc + `SMEMBERS` active orders + `PUBLISH` fan-out). Redis handles >100k ops/sec single-threaded in RAM. Offline detection combines exact read-time `ZSCORE` checks (`> 60s`) with a 10s reaper. Postgres is only updated in bulk batches every 15–30s by a background flusher.

---

## 8. Bonus Features (+30 pts) Blueprint

| Bonus Feature | Minimal, Clean Implementation |
| :--- | :--- |
| **Batching 2 orders on 1 route** | During candidate scoring for a rider with `active_order_count === 1` and `capacity >= 2`: compute extra detour (`dist(rider→rest2) + dist(rest2→cust2) - dist(rider→cust1)` or pickup proximity `< 1 km` + heading cosine similarity `> 0.5`). Apply a batching score bonus and record `batched_with_order_id`. |
| **Surge-aware assignment** | Track per-geohash cell counts (`ready_orders` vs `available_riders` in Redis with 2-min TTL). Compute `surge_multiplier` (`1.0` to `2.0`), store it on the order at creation, and prioritize high-wait/surge-zone orders in the dispatch queue (priority field in BullMQ!). |
| **Rate limiting** | Redis sliding-window / atomic Lua token bucket middleware: generous for rider location pings (e.g. `1 req/sec` per rider), tighter for `POST /api/orders` (`20 req/min` per customer) and `POST /api/support/ask` (`10 req/min` per user). Returns `429` + `Retry-After`. |

---

## 9. Testing, Simulator & Eval Readiness Checklist

- **G1 Integration & Race Tests** (real Postgres + Redis via Docker/Testcontainers):
  - Parallel `accept` storm: 20 riders racing on 1 order → **exactly 1 `200`**, 19 `409`.
  - Parallel capacity test: 10 orders simultaneously accepted by 1 rider with `capacity = 2` → **exactly 2 succeed**, 8 rejected.
  - Late accept after timeout → rejected with `409 OFFER_EXPIRED`, next rider receives offer.
  - Illegal state transitions (`PLACED → READY`, `DELIVERED → CANCELLED`, `PLACED → ACCEPTED` before payment) → all rejected.
  - Duplicate `POST /api/orders` with same `Idempotency-Key` → returns same `id`, DB count = 1.
  - Payment webhook: forged signature → `401`, expired timestamp (>300s) → `401`, duplicate event `id` → `200` no-op, wrong amount → `400`.
  - Silent rider (>60s) → excluded from `GET /api/riders/:id` dispatch offers.
- **G2 Simulator Script:**
  - Spawns 100 riders (moving along interpolated routes toward restaurant/customer every 5s) and creates 200–300 orders over 2 minutes (matching the evaluation benchmark).
  - Verifies invariants at the end: `double_assignments == 0`, `over_capacity_events == 0`, prints p50/p95/p99 dispatch latency, SSE event delivery rate, and average ETA error.
- **Repo & Delivery:**
  - Public GitHub repo created **after** brief unlocks.
  - Clear `README.md` with architecture diagram, local Docker setup, env vars table, SSE/API curl examples, simulator instructions, and walkthrough talking points.
  - OpenAPI docs live at `/docs`.
  - Deployed with `ENABLE_EVAL_HOOKS=true` and `WEBHOOK_SECRET=whsec_aiopen_r2_test`.

# Tomato Live — Order Dispatch & Live Tracking Backend

A production-ready, modular backend built to handle **50,000 orders/day** in a single city with:
- Async **BullMQ** dispatch worker (never runs inside HTTP requests) with **30s offer timeouts** and expanding-radius retry
- **Zero double assignments** and strict **rider capacity enforcement** via PostgreSQL row-level locks (`order → rider → offer`), partial unique indexes, and `CHECK` constraints
- High-frequency rider GPS ingestion via **Redis GEO + Pipeline** (~1,000 writes/sec headroom) with **60s offline detection**
- Real-time customer tracking & live ETA over **Server-Sent Events (SSE)** multiplexed through **Redis Pub/Sub**
- Raw-body **HMAC-SHA256** payment webhook verification with replay window & idempotency
- Grounded **AI support** (`@google/genai` Interactions API tool calling + deterministic delay classifier & safe fallback)
- Bonus features: **2-order route batching**, **surge-aware assignment & queue priority**, and **Redis rate limiting**
- Interactive OpenAPI 3.1 docs at **`/docs`**

---

## Architecture Overview

```text
API Server (Fastify + TS)  ──► PostgreSQL 16 (Orders, Offers, Payments, Idempotency, Outbox)
   │     ▲                 ──► Redis 7 (GEO, Heartbeats, Pub/Sub, BullMQ Queue, Rate Limits)
   │     │
   │  SSE /api/orders/:id/track (1 shared Redis Pub/Sub subscriber per instance)
   ▼
Async Dispatch Worker (BullMQ) + 30s Offer Timeout + 10s Offline Reaper + 15s Location Batch Flusher + 5s Outbox Relay
```

One deployable supports both modes:
- **Single container (default):** `RUN_WORKER=true` runs API + Worker in one process (great for Render / Railway / Fly.io).
- **Scaled deployment:** Set `RUN_WORKER=false` on API replicas and run `node dist/worker.js` on independent worker replicas.

---

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

- API: `http://localhost:3000`
- OpenAPI docs: `http://localhost:3000/docs`
- Health / Readiness: `http://localhost:3000/health` and `http://localhost:3000/ready`

## Local Development (Without Docker for App)

Ensure PostgreSQL 16 and Redis 7 are running, then:

```bash
npm install
cp .env.example .env
npm run migrate
npm run dev
```

---

## Frontend (Zomato-Style React + Vite + Tailwind + Framer Motion)

The web app lives in `frontend/` and connects to the backend APIs (SSE live tracking map with Leaflet, 30s rider dispatch console, restaurant kitchen portal, Ops test-actor provisioner, and AI support chat). Demo payment simulation is local-only; live payment confirmation must come from a payment provider's signed server-to-server webhook.

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173 (proxies /api -> http://localhost:3000)
```

Set `VITE_API_URL` to the backend origin when the frontend and API are deployed separately. Do not put webhook signing secrets in `VITE_*` variables: frontend environment values are public in the built JavaScript. Live test-actor provisioning requires `ENABLE_EVAL_HOOKS=true`; it is not a production user or restaurant onboarding system.

---

## Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DATABASE_URL` | `postgres://tomato:tomato@localhost:5432/tomato_live` | PostgreSQL connection string |
| `REDIS_URL` | `redis://localhost:6379` | Redis connection string |
| `JWT_SECRET` | *(dev secret)* | HS256 JWT signing secret (min 16 chars); a non-default secret is required in production |
| `WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | HMAC-SHA256 payment webhook secret; a non-default secret is required in production |
| `WEBHOOK_TOLERANCE_SECONDS` | `300` | Replay window tolerance (±5 min) |
| `ENABLE_EVAL_HOOKS` | `false` | Test-only actor provisioning endpoint; enable only in isolated evaluation environments |
| `RUN_WORKER` | `true` | Embed BullMQ worker inside API process |
| `OFFER_TIMEOUT_SECONDS` | `30` | Rider offer acceptance window |
| `RIDER_OFFLINE_SECONDS` | `60` | Silence threshold before rider goes offline |
| `RATE_LIMIT_ENABLED` | `true` | Enable Redis rate limiting |
| `GEMINI_API_KEY` | *(optional)* | Enables Gemini tool-calling AI support; falls back deterministically when unset |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model for support Q&A |

---

## API Contract & Eval Hooks

| Method & Path | Auth | Description |
| :--- | :--- | :--- |
| `POST /api/eval/actors` | Env flag `ENABLE_EVAL_HOOKS=true` | Creates riders, restaurants, and customers near `{lat, lng}` with JWTs |
| `POST /api/orders` | `customer` / `admin` | Requires `Idempotency-Key` header. Returns `{ id, status, total, ... }` |
| `GET /api/orders/:id` | Owner / assigned / `admin` | Order details + live rider location + ETA |
| `POST /api/orders/:id/status` | Role-scoped | Enforces state machine (`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED` & cancellation rules). `READY` enqueues async dispatch |
| `GET /api/orders/:id/track` | Owner / assigned / `admin` | **SSE stream** (`snapshot`, `status`, `location`, `eta`, 15s keep-alive). Also accepts `?token=<jwt>` for browser `EventSource` |
| `POST /api/riders/:id/location` | Matching `rider` / `admin` | Redis Pipeline `GEOADD` + heartbeat + ETA Pub/Sub fan-out |
| `GET /api/riders/:id/offers` | Matching `rider` / `admin` | Returns `{ offers: [{ offer_id, order_id, ... }] }` (active non-expired only) |
| `POST /api/riders/:id/offers/:offerId/accept` | Matching `rider` / `admin` | Atomic transaction enforcing zero double assignment & capacity |
| `POST /api/payments/webhook` | `X-Signature` HMAC | Raw-body `t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw>")>`, replay guard, idempotent |
| `POST /api/support/ask` | Owner / `admin` | Grounded AI answer via tool calls + deterministic delay reason |
| `GET /api/ops/delays` | `admin` | Ops view of delayed orders grouped by reason |

### SSE Example

```bash
curl -N -H "Authorization: Bearer <CUSTOMER_JWT>" \
  http://localhost:3000/api/orders/<ORDER_ID>/track
```

---

## Testing & Simulator

```bash
# Typecheck & build
npm run typecheck
npm run build

# Unit tests (no DB/Redis required)
npm run test:unit

# Integration & race tests (requires Postgres + Redis)
npm run test:integration

# Load simulator (100 moving riders, 200 orders)
BASE_URL=http://localhost:3000 SIM_RIDERS=100 SIM_ORDERS=200 npm run simulate
```

---

## Walkthrough Talking Points

1. **How double assignment is prevented:** Acceptance executes in a single PostgreSQL transaction with deterministic lock ordering (`orders → riders → dispatch_offers` via `FOR UPDATE`), verifying `order.status = 'READY'`, `order.rider_id IS NULL`, `offer.status = 'PENDING'`, `expires_at > now()`, and `active_order_count < capacity`. Backed by a partial unique index `UNIQUE (order_id) WHERE status = 'ACCEPTED'` and `CHECK (active_order_count <= capacity)`.
2. **Accepting after the 30-second timeout:** The accept transaction validates `expires_at <= now()` against PostgreSQL server time (independent of worker lag or client clocks), marks the offer `EXPIRED`, commits that status change, and returns `409 OFFER_EXPIRED`. The delayed timeout job is idempotent (`WHERE status = 'PENDING'`) and advances dispatch to the next nearest eligible rider.
3. **Scaling location writes (50k orders/day):** Rider pings every 5s (~300–1,000 writes/s at peak) never write synchronously to PostgreSQL. Each ping executes a single Redis Pipeline (`GEOADD`, `ZADD` heartbeat, `HSET` loc, `SMEMBERS` active orders) and fans out updated ETAs via Pub/Sub. A background flusher batch-updates Postgres every 15s, and offline detection combines exact read-time `ZSCORE` checks (>60s) with a 10s reaper.

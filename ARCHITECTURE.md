# Krikbuzz Live — Architecture

This document covers the system diagram, data model, realtime replay design, AI grounding pipeline, and engineering trade-offs behind Krikbuzz Live.

## System Diagram

```mermaid
flowchart LR
  subgraph Client["Mobile-First React PWA (client/dist)"]
    UI["Live Scoreboard, Feed, Scorecard,\nPredictions, Chat, Ask AI"]
    SW["Service Worker (sw.js)\nOffline Cache + Wicket Alerts"]
  end

  subgraph Server["Node.js + Express + ws Server"]
    API["REST API\n/api/auth, /api/matches, /predictions,\n/chat, /ask, /simulate"]
    SIM["Ball Simulator\n(demo loops forever @ 2.5s/ball)"]
    HUB["RealtimeHub (/ws)\nReplay-before-live + Heartbeat"]
    RL["Sliding-Window Rate Limiter\n(5 msgs / 10s)"]
    AI["AI Guardrail Layer\n(Grounded Commentary, Q&A, Moderation)"]
  end

  DB[("SQLite (WAL Mode)\nusers, matches, balls, predictions,\nchat_messages, innings_summaries")]
  REDIS[("Redis Pub/Sub\n(optional G1 multi-instance)")]
  LLM["Optional LLM API\n(Gemini / Groq / OpenRouter / OpenAI)"]

  UI <-->|HTTPS JSON + Bearer JWT| API
  UI <-->|WebSocket /ws?matchId&since| HUB
  UI --- SW
  SIM -->|persist ball + monotonic seq| DB
  SIM -->|publish event| HUB
  API <--> DB
  API --> RL
  API --> AI
  SIM -.->|async non-blocking| AI
  AI -.->|optional + numeric check| LLM
  HUB <-->|when REDIS_URL is set| REDIS
```

## Reconnecting Fan Replay Flow

A mobile fan who drops network never misses a delivery or receives duplicates:

```mermaid
sequenceDiagram
  participant C as Client (lastSeq = 12)
  participant H as RealtimeHub (/ws)
  participant DB as SQLite (balls)

  C->>H: Connect /ws?matchId=demo&since=12
  H->>H: Register socket in room (replaying = true)
  H-->>C: {"type":"hello","lastSeq":15}
  Note over H: Live ball #16 arrives mid-replay -> queued in pendingLive
  H->>DB: SELECT * FROM balls WHERE match_id='demo' AND seq > 12 ORDER BY seq ASC
  DB-->>H: balls [13, 14, 15]
  H-->>C: seq 13, seq 14, seq 15 (replayed: true)
  H->>H: replaying = false; flush pendingLive where seq > lastSentSeq (15)
  H-->>C: seq 16 (live)
```

Key invariants:
- Every delivery gets a strictly increasing integer `seq` inside a `BEGIN IMMEDIATE` transaction (`UNIQUE(match_id, seq)`).
- Even when the `demo` match loops from Round `N` to Round `N+1`, `seq` **never resets** — only `match_round` increments so scoreboards restart at `0/0` without breaking replay watermarks.
- Registering the socket *before* reading SQLite closes the classic race window where a live ball fires during the replay query.

## Data Model

All tables live in SQLite (`WAL` mode, foreign keys enabled, `busy_timeout = 5000`).

| Table | Primary Key / Unique Constraints | Purpose |
| --- | --- | --- |
| `users` | `id` PK, `email` UNIQUE | Registered accounts (`role CHECK IN ('fan','admin')`) with `scrypt` salted password hashes. |
| `matches` | `id` PK | Match metadata, `current_round`, `current_innings`, `target`, `last_seq`, `auto_play`. |
| `balls` | `id` PK, `UNIQUE(match_id, seq)` | Immutable delivery log indexed on `(match_id, seq)` and `(match_id, match_round, innings, seq)`. Stores raw delivery data plus serialized compact `scoreboard_json` snapshot. |
| `predictions` | `id` PK, `UNIQUE(match_id, match_round, user_id, innings, over_num)` | Fan over-runs picks (`bucket CHECK IN ('0-5','6-10','11+')`), locked when over starts, scored transactionally (`10` exact / `3` adjacent / `0` miss). |
| `chat_messages` | `id` PK | Moderated fan chat history indexed on `(match_id, created_at)`. |
| `innings_summaries` | `id` PK, `UNIQUE(match_id, match_round, innings)` | G2 innings recap with 3 grounded highlights generated when an innings ends. |
| `push_subscriptions` | `id` PK, `endpoint` UNIQUE | Optional Web Push endpoints for wicket alerts. |

## Grounded AI & Guardrails

1. **Non-blocking ball commentary (`M6a`)**: The simulator immediately writes and broadcasts each ball with a fast deterministic commentary line derived strictly from that delivery's fields. If an LLM API key is configured, a fire-and-forget async task generates a 1-line enhancement, verifies its numbers, updates SQLite, and broadcasts `{ type: "commentary", seq, commentary }`.
2. **Zero-hallucination Q&A (`M6b`)**:
   - Unanswerable categories (future winners/odds, career/historical stats, weather, salaries, ball speed, DRS, general trivia) are intercepted and refused (`refused: true`).
   - Authoritative facts are computed straight from SQLite rows.
   - Any LLM response runs through `verifyNumbersInFacts()`, which extracts every integer/decimal token and rejects the response if even one number does not exist in the verified facts JSON — falling back to the deterministic DB answer.
3. **Chat moderation (`M5`)**: Runs deterministic regex + leetspeak/obfuscation normalization (English & Hinglish abuse, hate speech, threats, scam links, repetition spam) first, blocking with HTTP `422` without consuming a valid fan chat rate-limit slot. Optional LLM moderation runs second when a key is configured.

## Key Engineering Trade-offs

| Decision | Chosen Approach | Trade-off & Upgrade Path |
| --- | --- | --- |
| **Database** | Built-in `node:sqlite` (WAL mode) | Zero external setup and ACID transactions for single-node demos; single-writer lock is the bottleneck at high write concurrency. **Upgrade path:** PostgreSQL primary + read replicas, Redis list caching recent `N` balls for replay. |
| **WebSocket transport** | Native `ws` on the same HTTP server as Express | Lower overhead than Socket.IO and simpler same-origin PWA/WS deployment. **Upgrade path:** Multiple stateless WS gateway pods behind Nginx/ALB using the built-in `REDIS_URL` pub/sub adapter (`docker-compose.yml`). |
| **Auth** | Custom HMAC-SHA256 JWT + `crypto.scrypt` | Zero dependency footprint, timing-safe signature and password checks, server-enforced roles. **Upgrade path:** Short-lived access tokens + rotating refresh tokens with revocation list in Redis. |
| **AI fallback** | Deterministic grounded engines + optional LLM adapter | Ensures zero downtime, sub-50ms latency, and predictable contract tests even with no API key configured. **Upgrade path:** Queue async commentary via BullMQ/Redis Streams and cache popular Q&A answers per match `seq`. |
| **Rate limiter** | In-memory sliding window (`5 / 10s`) | Exact, zero-latency enforcement on a single instance. **Upgrade path:** Redis sorted-set / Lua script limiter shared across all instances. |
| **Live hosting** | Persistent Node.js server (Render / Railway / Fly.io / Docker) | Required for long-lived `/ws` connections and the always-live simulator loop (serverless platforms like Vercel Functions cannot hold persistent WebSockets or background intervals). |

## What Breaks First at 100,000 Concurrent Fans

1. **Single-process WS fan-out & file descriptors** → Solve by sharding across 10–20 WS gateway instances subscribed to Redis Pub/Sub (or NATS/Kafka), serializing each ball JSON once per gateway.
2. **Reconnect thundering herd hitting SQLite** → Solve with jittered exponential backoff on clients, Redis-cached recent ball ring buffer for `/balls?since=<seq>`, and PostgreSQL read replicas.
3. **Leaderboard & scorecard recomputation** → Solve with Redis sorted sets (`ZINCRBY`) for live leaderboard rankings and incremental in-memory/Redis scoreboard state per match `seq`.
4. **LLM quota / latency** → Generate commentary *once per delivery* centrally (never per fan), and cache hot Q&A intents per `seq`.

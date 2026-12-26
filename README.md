# Krikbuzz Live

A real-time, mobile-first cricket match centre built for sub-second live score delivery, gapless WebSocket reconnect replay, over predictions with live leaderboard, rate-limited & AI-moderated fan chat, strictly grounded AI commentary & Q&A, offline PWA scorecard, wicket push notifications, and voice "Ask the match".

## Quick Start

```bash
# 1. Install dependencies (root + client)
npm install
npm --prefix client install

# 2. Build the React + Vite PWA client
npm run build

# 3. Start the server (serves API + WebSocket + Web Client on port 3000)
npm start
```

Open **http://localhost:3000** in your browser.

- **Always-live demo match**: `demo` (IND vs AUS, T10) automatically bowls a delivery every **2.5s** and loops seamlessly while keeping `seq` strictly monotonic.
- **Seeded admin account** (env-configurable):
  - Email: `admin@krikbuzz.live`
  - Password: `Admin@12345`
- **Public signups** always receive the `fan` role (any client-supplied `role` field is ignored on the server).

## Run Tests

```bash
# Unit tests + full API/WS contract tests + 50-client realtime fan-out test
npm test

# Standalone 50-client benchmark (prints p50/p95/max latency)
npm run test:load
```

## Required API & WebSocket Contract

| Endpoint | Description |
| --- | --- |
| `GET /api/health` | `{ "status": "ok", ... }` |
| `POST /api/auth/signup` | `{ email, password, name }` → `201 { token, user }` (always role `fan`) |
| `POST /api/auth/login` | `{ email, password }` → `200 { token, user }` (Bearer JWT) |
| `GET /api/auth/me` | Bearer auth → `{ user }` |
| `GET /api/matches` | Lists matches including always-live `demo` |
| `GET /api/matches/:id` | Full match state and scoreboard |
| `GET /api/matches/:id/balls?since=<seq>` | `{ balls: [...] }` every ball with `seq > since` in ascending order |
| `WS /ws?matchId=<id>&since=<seq>` | Replays missed balls in order first, then live `{ type: "ball", seq, ... }` |
| `POST /api/matches/:id/predictions` | Bearer auth. `{ innings, over, bucket }` where bucket ∈ `0-5`, `6-10`, `11+`. Locked once over starts; 1 per user per over (`409` otherwise). Scored at over end: **10** exact, **3** adjacent, **0** miss. |
| `GET /api/matches/:id/leaderboard` | `{ leaderboard: [...] }` ranked by points |
| `GET /api/matches/:id/chat` | Recent chat messages |
| `POST /api/matches/:id/chat` | Bearer auth. `{ text }`. Sliding window **5 messages / 10 seconds** (`429`), AI moderation blocks abuse (`422`). |
| `POST /api/matches/:id/ask` | `{ question }` → `{ answer, grounded, refused, source }` |
| `POST /api/matches/:id/simulate` | **Admin only** (`401` unauth, `403` fan). Steps, pauses, starts, bursts, or resets the match. |

## Environment Variables

Copy `.env.example` to `.env` to customize:

- `PORT`, `HOST`, `DB_PATH`, `JWT_SECRET`, `INSTANCE_ID`
- `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME`
- `DEMO_BALL_INTERVAL_MS` (capped at `3000ms`, default `2500ms`)
- `DEMO_OVERS_PER_INNINGS` (default `10`)
- `REDIS_URL` — optional Redis pub/sub for multi-instance WebSocket scaling (**G1**)
- `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, or `OPENAI_API_KEY` — optional LLM providers. Without a key, all AI features run via deterministic strictly-grounded engines so the app and tests work reliably out of the box.

## Feature Coverage Checklist

- **M1 Auth & Roles**: scrypt password hashing + timing-safe comparison, HMAC-SHA256 JWT Bearer tokens, server-enforced `fan` and `admin` roles.
- **M2 Live Feed & Scorecard**: SQLite WAL persistence (`node:sqlite`), unique `(match_id, seq)`, exact cricket rules (wides/no-balls excluded from legal balls & overs, run rate, required run rate, batting/bowling tables, fall of wickets, extras, partnerships).
- **M3 Realtime & Replay**: Native `ws` hub with ordered replay-before-live (`pendingLive` buffer + `lastSentSeq` watermark), <1s fan-out verified with 50 concurrent WebSocket clients.
- **M4 Predictions & Leaderboard**: Pre-over locking, DB `UNIQUE(match_id, match_round, user_id, innings, over_num)` preventing double predictions even under race conditions, atomic transactional scoring (10/3/0), live leaderboard broadcast.
- **M5 Fan Chat**: Realtime WebSocket chat, 5 msgs / 10s sliding-window rate limit (`429`), deterministic + optional LLM moderation blocking profanity/obfuscation/hate/Hinglish abuse/spam (`422`).
- **M6 AI Features**:
  - (a) Non-blocking per-ball 1-line commentary: instant grounded ball message is broadcast first; optional LLM upgrade fires asynchronously and emits `type: "commentary"`.
  - (b) Grounded "Ask the match" Q&A: answers directly from stored DB facts, refuses unanswerable questions (predictions, career stats, weather, ball speed, etc.), and verifies every number emitted by an LLM against the facts JSON.
- **M7 Product Quality**: Mobile-first dark stadium UI, responsive desktop 2-column match centre, loading/empty/error/offline states, ARIA live regions, keyboard-accessible tabs & modals, tabular numerals.
- **G1 Redis Pub/Sub Scaling**: `RealtimeHub` switches seamlessly to Redis pub/sub when `REDIS_URL` is configured. See `docker-compose.yml` and `nginx.conf` for a 2-instance setup behind an Nginx WebSocket load balancer.
- **G2 Innings Summary**: Generates a 3-highlight grounded innings recap card automatically when an innings concludes.
- **Bonus Features**:
  - **Offline PWA Scorecard**: `manifest.webmanifest` + Service Worker (`sw.js`) + `localStorage` snapshot cache.
  - **Wicket Push Notifications**: Browser Notification API + Service Worker notification hook + Web Audio stadium chime toggle.
  - **Voice "Ask the match"**: Web Speech API microphone input + optional speech synthesis readout.

## Test Logins & Roles

- **Seeded admin account** (configured via `.env` / `.env.example`):
  - Email: `admin@krikbuzz.live`
  - Password: `Admin@12345`
- **Fan accounts**: Sign up via `POST /api/auth/signup` or the **Sign in → Sign Up** modal in the app. Public signups always receive the `fan` role (any client-supplied `role` field is ignored on the server).

## Feature Status

| Requirement | Status | Implementation |
| --- | --- | --- |
| M1 Auth & roles | Done | `scrypt` + HMAC-SHA256 JWT Bearer auth; server-enforced `fan` and `admin` roles |
| M2 Live feed & scorecard | Done | SQLite WAL, unique monotonic `seq`, legal-ball overs, CRR/RRR, batting/bowling/FOW/extras |
| M3 Realtime & reconnect replay | Done | `/ws?matchId=<id>&since=<seq>` replay-before-live buffer; 50 clients verified (`max=16ms`) |
| M4 Predictions & leaderboard | Done | Pre-over locking, unique constraint (no doubles), atomic `10/3/0` scoring, live leaderboard |
| M5 Fan chat | Done | Realtime broadcast, `5 msgs / 10s` sliding window (`429`), moderation (`422`) |
| M6 AI commentary & Q&A | Done | Async non-blocking commentary; grounded DB Q&A + refusal gate + numeric guardrail |
| M7 Product quality | Done | Mobile-first responsive UI, loading/empty/error/offline states, ARIA live regions |
| G1 Redis pub/sub scaling | Done | Optional `REDIS_URL` adapter + 2-instance `docker-compose.yml` & `nginx.conf` |
| G2 AI innings summary | Done | Automatic 3-highlight recap card generated at end of innings |
| Bonus: Offline PWA scorecard | Done | `manifest.webmanifest`, `sw.js`, `localStorage` snapshot cache |
| Bonus: Wicket push alerts | Done | Notification toggle, Service Worker notification API, toast + Web Audio chime |
| Bonus: Voice "Ask the match" | Done | Web Speech API mic input + optional speech synthesis readout |

## AI Usage Log

This project was developed with AI coding assistance (Antigravity / Gemini) as a pair-programming workflow:
- **Scaffolding & boilerplate**: Generated initial Express + `ws` server modules, SQLite schema, React + Vite PWA components, Dockerfile/Compose config, and unit/contract tests.
- **Architecture & verification**: Designed the replay-before-live WebSocket buffering strategy, monotonic `seq` across demo round loops, deterministic fallback engines paired with numeric grounding verification (`verifyNumbersInFacts`), and ran automated unit, contract, and 50-client fan-out tests.
- **Runtime AI usage inside the app**: Uses pluggable LLM providers (Gemini / Groq / OpenRouter / OpenAI) for optional async ball commentary (`M6a`), nuanced chat moderation (`M5`), and grounded Q&A (`M6b`). All numeric claims emitted by any LLM are validated against SQLite facts before reaching users.

## Architecture Docs

See [ARCHITECTURE.md](ARCHITECTURE.md) for the Mermaid system diagram, WebSocket replay sequence diagram, database schema, trade-offs, and 100k-fan scaling analysis.

## Architecture Walkthrough Notes

### 1. How a reconnecting fan gets missed balls (without gaps or duplicates)
1. Every delivery is written transactionally into SQLite with a strictly increasing integer `seq` (`UNIQUE(match_id, seq)` + index `idx_balls_match_seq`).
2. The client tracks `lastSeqRef.current` in memory and reconnects with exponential backoff to `/ws?matchId=<id>&since=<lastSeq>`.
3. On connection, `RealtimeHub` registers the socket into the match room *before* querying SQLite, setting `ws.replaying = true`.
4. Any live ball published during the DB replay query is queued into `ws.pendingLive` rather than dropped.
5. The hub sends every DB row with `seq > since` strictly in ascending `seq` order, updating `ws.lastSentSeq`.
6. Once replay finishes, `ws.replaying = false` and `ws.pendingLive` is sorted and flushed, skipping any `seq <= ws.lastSentSeq`. Result: **exact order, zero missed balls, zero duplicates**.

### 2. How we stop the AI from inventing stats
1. **Strict Fact Context**: For both commentary (`M6a`) and Q&A (`M6b`), the LLM only receives a compact JSON object computed straight from SQLite rows.
2. **Pre-LLM Refusal Gate**: Unanswerable intents (future winners/odds, weather, career stats, salaries, ball speed, DRS, trivia) are intercepted and refused immediately with `refused: true`.
3. **Post-LLM Numeric Guardrail (`verifyNumbersInFacts`)**: Every integer and decimal extracted from the LLM output is checked against the set of numbers present in the authoritative facts JSON. If the LLM hallucinates even a single number, its output is discarded and we fall back to the deterministic verified answer.

### 3. What breaks first at 100,000 concurrent fans
1. **Single-process fan-out & memory/FD limits**: Serializing JSON and calling `ws.send()` for 100k sockets in one Node event loop causes GC pauses, CPU saturation, and exceeds OS ephemeral/file-descriptor limits.
   - *Fix*: Shard WebSocket gateways horizontally behind L4/L7 load balancers using **Redis Pub/Sub** (or NATS/Kafka) so each gateway handles ~5k–10k sockets, and serialize each ball JSON payload once per gateway.
2. **SQLite write lock & read contention**: Single-file SQLite WAL handles 1 writer well, but thousands of simultaneous reconnecting fans hitting `/balls?since=<seq>` or `/leaderboard` will contend on disk/CPU.
   - *Fix*: Move primary storage to **PostgreSQL** (with read replicas), cache recent balls (`last 200 seq`) in **Redis** so reconnect replays never hit the DB, and serve precomputed leaderboard snapshots from Redis sorted sets (`ZADD`/`ZREVRANGE`).
3. **Thundering herd on reconnect / match start**: If a brief network blip drops 50k mobile users, simultaneous reconnects overwhelm TLS handshakes and replay queries.
   - *Fix*: Randomized **jittered exponential backoff**, CDN edge caching for static/REST endpoints (`Cache-Control: s-maxage=1`), and sticky/batched replay frames.
4. **LLM API rate limits & cost**: Triggering an LLM call per ball per fan would instantly blow quotas.
   - *Fix*: Generate ball commentary **once per ball** centrally (async, non-blocking), cache Q&A answers for popular questions (e.g. "top scorer") for a few seconds per match `seq`, and enforce per-user rate limits.

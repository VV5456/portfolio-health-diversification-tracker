# System Architecture (MERN)

> The original serverless AWS design (API Gateway + 7 Lambdas + DynamoDB + Bedrock + EventBridge) was migrated to MERN in Nov 2026. See [decisions.md](decisions.md) ADR-9 to ADR-12 for why and for the AWS → MERN mapping.

## 1. Overview

PortfolioIQ gives retail investors in India a plain-language view of their equity portfolio. It covers:

- value and gain/loss
- concentration risk
- sector breakdown
- drift from target allocations

On top of these numbers it adds a 2–4 sentence AI summary, which is **guardrailed so it can never give investment advice**.

It is a single-user app. Every request acts on `DEFAULT_USER_ID = "default-user"`. Multi-user authentication is future work.

## 2. Components

```
                 ┌──────────────────────────── Browser ────────────────────────────┐
                 │  React 18 + Vite + Tailwind  (frontend/)                         │
                 │  fetch('/api/...')  — always relative, same origin               │
                 └───────────────┬──────────────────────────────────────────────────┘
       dev: Vite :3000 proxies /api ──┐            prod: Express serves frontend/dist
                                      ▼
┌──────────────────────────────── Express 5 API (backend/, Node ≥ 20) ─────────────────────────────┐
│ app.ts      cors (dev only) → express.json → /api router → 404 → static SPA → errorHandler       │
│ routes/     GET/POST /holdings · DELETE /holdings/:symbol · GET/POST /targets · GET /analysis    │
│             GET /digests · GET /health                                                           │
│ controllers/  validation + orchestration (thin)                                                  │
│ engine/computeAnalysis.ts   ← the ONLY place portfolio math lives                                │
│ services/  marketDataService (Yahoo) · llmService (prompt → Groq → validator → fallback)         │
│ repositories/  Holdings · Targets · Digest  (behind interfaces)                                  │
│ jobs/weeklyDigest.ts   node-cron "0 9 * * 1" Asia/Kolkata → computeAnalysis → digests            │
│ services/chat/   chatService (tool loop) · scenario (what-if on in-memory repos) · chatGuardrail │
└────────┬───────────────────────────────┬───────────────────────────────┬─────────────────────────┘
         ▼                               ▼                               ▼
   MongoDB 7 (Mongoose 8)        Yahoo Finance chart API          Groq chat completions API
   holdings · targetallocations  <SYMBOL>.NS, no key needed       OpenAI-compatible, key server-side
   · digests
```

| Layer | Folder | Responsibility |
|---|---|---|
| Frontend | `frontend/src` | Holdings form, target form and dashboard. It never holds secrets and only calls `/api`. |
| HTTP | `backend/src/app.ts`, `routes/`, `middleware/` | Routing, body parsing, CORS (dev only), a uniform error shape, and serving the SPA in production. |
| Controllers | `backend/src/controllers` | Input validation and calls to repositories and the engine. They contain no math. |
| Engine | `backend/src/engine/computeAnalysis.ts` | Pricing, totals, weights, sectors, concentration, drift and the summary. Used by both `/api/analysis` and the digest job. |
| Services | `backend/src/services` | Yahoo prices (`marketDataService`) and the LLM pipeline (`llmPrompt`, `llm/groqAdapter`, `llmValidator`, `llmFallback`, `llmService`). |
| Persistence | `backend/src/models`, `repositories`, `db/mongo.ts` | Mongoose schemas with unique indexes. The repositories implement `IHoldingsRepository`, `ITargetsRepository` and `IDigestRepository`. |
| Jobs | `backend/src/jobs` | The weekly digest, run by node-cron. |
| Composition root | `backend/src/server.ts` | The only place concrete implementations are created and wired together (dependency injection). |

## 3. Request flow: `GET /api/analysis`

1. React calls `api.getAnalysis()`, which sends `fetch('/api/analysis')`.
2. In dev, Vite proxies the request to `:4000`. In production, the request is already same-origin.
3. The Express router calls `analysisController.get`.
4. `computeAnalysis(userId, holdingsRepo, targetsRepo, priceFetcher, llmService)` runs:
   1. It reads holdings and targets from Mongo in parallel.
   2. It prices each holding with at most 6 concurrent requests. Each holding resolves as follows, and this step **never throws**:
      - **live Yahoo price:** the cache is written back with `updateOne`, without upsert
      - **otherwise the cached `lastKnownPrice`:** marked `isPriceCached`
      - **otherwise unavailable:** marked `isPriceUnavailable` and left out of the totals
   3. It computes value, invested, gain/loss, weights and the sector breakdown.
   4. It computes concentration: top-1 and top-3 weights. Top-3 above 60% is **high**, above 40% is **moderate**, otherwise **low**.
   5. It computes drift for each target category: actual % − target %.
   6. It calls `llmService.explain(analysis)`, which runs this pipeline:
      1. `buildLLMPrompt` uses computed numbers only, never raw holdings.
      2. `GroqAdapter.generateText` makes the model call.
      3. `validateLLMOutput` rejects banned advisory terms and anything outside 2–4 sentences.
      4. If the provider fails or the output is rejected, `generateFallbackSummary` produces the text.
5. The response is the analysis JSON plus `aiSummarySource: 'llm' | 'fallback'` and `unpricedSymbols`.

## 3b. Request flow: `POST /api/chat` (Ask PortfolioIQ)

1. The controller validates the conversation. Only `user` and `assistant` roles are allowed, the last message must be from the user, and the per-IP rate limit applies.
2. `ChatService` builds the context. `computeAnalysis()` runs on the saved portfolio with no LLM, and a compact JSON of the result goes into the system prompt, together with the rules (information only, numbers only from context or tools).
3. **The tool loop** (at most 3 rounds, with the final round tool-less):
   - Groq (`GROQ_CHAT_MODEL`) can call `analyze_portfolio_scenario` or `lookup_stock`.
   - `buildScenario()` turns rupees or shares into whole shares at live prices. It runs **the same `computeAnalysis()`** on `InMemoryHoldingsRepository` / `InMemoryTargetsRepository`, never writes anything, and makes no nested LLM call.
   - Tool results go back to the model as `tool` messages. Malformed arguments are mapped leniently or returned as `{error}`.
4. `validateChatReply()` blocks advisory patterns, and a blocked reply is replaced by a standard refusal. If the provider fails, the user gets a friendly fallback. A 429 is retried once when `retry-after` is 12 s or less.
5. The response is `{ reply, source, scenario?, toolsUsed }`. The UI renders `scenario` as a card directly from the engine's JSON.

## 3c. Accounts and per-user data

```
browser ──POST /api/auth/login──► bcrypt compare ──► Set-Cookie: piq_session=<JWT {sub, v}> (httpOnly, SameSite=Lax, Secure)
browser ──GET /api/holdings (cookie sent automatically)──► requireAuth: verify JWT (HS256 pinned) → load user → v == tokenVersion?
                                                         └► controller: currentUserId(req) → repository queries filtered by that id
```

- **Router-wide auth:** `router.use(requireAuth)` comes after `/health` and `/auth`, so new routes are protected by default.
- **Where the user id comes from:** the session only, never the URL, the body, or the chatbot's tool arguments.
- **No email.** Accounts are username + password. A forgotten password is recovered with a one-time **recovery code**, stored as SHA-256 and consumed in one atomic `findOneAndUpdate` that also bumps `tokenVersion`.
- **The frontend:** `AuthContext` plus route guards. One 401 hook in the API client returns any revoked or expired session to `/login`.
- **Account deletion:** password re-entry, then every per-user collection, with the user record removed last.

## 3d. Shared AI capacity

- **LLM calls:** they go through `FailoverProvider` (Groq models, then Gemini) with cooldowns.
- **Chat:** a per-user per-minute limit, a per-user daily allowance, and an **app-wide daily AI cap** (atomic `$inc` counters in `usage`, refunded on AI failure). The app-wide cap stands in for email verification as the protection against mass-created accounts.
- **Dashboard summaries:** they go through `CachedSummaryService`. The cache key is the hash of the holdings and targets, entries last 30 minutes, concurrent misses are coalesced, and each new summary draws from the app-wide cap.
- **Weekly digest:** `runDigestForAllUsers()` covers every account with holdings, two at a time, isolating failures per user.

## 4. Failure behaviour

| Failure | Behaviour |
|---|---|
| Yahoo down or slow | Cached prices are used, with an amber "Cached" badge. A holding with no cache is flagged and excluded, and the request still returns 200. |
| Unknown ticker on save | 400 `UNKNOWN_SYMBOL`. Yahoo returns 404, which is different from the provider being down. |
| Yahoo down on save | The holding is saved with `warnings[]` and priced later. |
| Groq down, bad key, timeout or malformed reply | The rule-based summary is used, with `aiSummarySource: 'fallback'`. The key is never logged. |
| Model output contains advice or has the wrong length | Same fallback. Unvalidated text is never shown. |
| MongoDB disconnected | `GET /api/health` returns 503 `degraded`. |
| Chat model down, bad key, timeout | `POST /api/chat` returns 200 with `source: 'fallback'` and a friendly message. The dashboard is unaffected |
| Groq rate limit (free tier ~8k tokens/min) | One automatic retry if `retry-after` is 12 s or less, otherwise a "try again in N seconds" reply |
| Chat model gives advice | Replaced by the standard refusal (`source: 'guardrail'`) |
| Digest run fails | The error is logged. The API is unaffected and the next run retries. |

## 5. Configuration

All configuration is in environment variables, read once by `backend/src/config/env.ts`. See `backend/.env.example` and `frontend/.env.example`. Secrets, meaning only `GROQ_API_KEY`, exist **only** on the server.

## 6. Deployment shape

There is one Node web service plus one MongoDB database. `npm run build` compiles the backend and builds the frontend. `NODE_ENV=production npm start` then serves `/api` and the React app from the same origin, with no CORS. See [DEPLOY.md](DEPLOY.md) for MongoDB Atlas and Render.

# PortfolioIQ

> Understand your portfolio before you make decisions.

PortfolioIQ is a **multi-user** portfolio risk dashboard for Indian equities. Each user signs up, enters their NSE holdings, and sees:

- what the holdings are worth
- how concentrated they are
- how the sector mix compares with their targets
- a **2–4 sentence plain-language AI summary** of all that

There's also an **AI assistant** that answers questions about the portfolio and simulates what-if portfolios before you invest. All AI output is guardrailed so it **never gives investment advice**: no buy, sell or hold.

**Stack:**
- MongoDB · Express 5 · React 18 · Node, all TypeScript
- JWT sessions in httpOnly cookies
- LLMs: Groq, failing over to Google Gemini
- Resend for email, Yahoo Finance for prices

> The project was first built on AWS serverless (API Gateway, 7 Lambdas, DynamoDB, Bedrock), migrated to MERN in Nov 2026, then made multi-user for public deployment. Every step is explained in [`docs/LEARNING_LOG.md`](docs/LEARNING_LOG.md).

---

## Features

- **Accounts:**
  - Email and password sign-up (bcrypt).
  - Email verification and password reset by single-use emailed links.
  - "Log out on all devices".
  - Account deletion that removes every piece of the user's data.
- **Private data:** every request is scoped to the logged-in user, taken from the session and never from the URL, the body, or the AI's tool calls. Isolation tests have two users attack each other's data.
- **Holdings:** add, edit and delete NSE stocks. New tickers are checked against Yahoo.
- **Valuation:** live prices (in parallel, at most 6 at a time), totals, and gain/loss in ₹ and %.
- **Risk:**
  - top-1 and top-3 concentration (high above 60%, moderate above 40%)
  - sector breakdown (58 symbols mapped to 19 sectors)
  - target allocation and drift
- **Guardrailed AI summary:** computed numbers → prompt → LLM → validator → text, or a rule-based fallback. It's labelled **AI · verified** or **Rule-based**, and **cached per user** for 30 minutes while the holdings are unchanged.
- **Ask PortfolioIQ (chat):** grounded answers and **what-ifs** ("₹1 lakh split 40% TCS, 30% HDFCBANK, 30% ITC") computed by the real analysis engine through tool calls.
  - Only verified users can chat.
  - Each user has a per-minute limit and a **daily allowance** (30 questions by default).
- **LLM failover:** Groq Qwen and gpt-oss models first, then Gemini, with provider cooldowns on rate limits and auth errors.
- **Weekly digest:** node-cron saves a snapshot for every verified user with holdings, two users at a time.
- **Resilient:**
  - cached prices when Yahoo is down
  - unpriced holdings are kept out of the totals instead of breaking the page
  - a rule-based summary when every LLM is down
  - a failure for one user in a batch job doesn't stop the others

## Quick start (local)

**Prerequisites:** Node 20 or later, Docker Desktop, and a free [Groq API key](https://console.groq.com/keys). Optional: a [Gemini key](https://aistudio.google.com/apikey).

```bash
npm run install:all                       # root + backend + frontend
cp backend/.env.example backend/.env      # set GROQ_API_KEY (and optionally GEMINI_API_KEY, JWT_SECRET)
npm run db:up                             # MongoDB 7 in Docker
npm run dev                               # API :4000 + web :3000
```

Open **http://localhost:3000** and **create an account**. In development, emails aren't sent: the verification link is **printed in the API terminal**. Open it to verify, and the AI assistant unlocks.

| Script (repo root) | What it does |
|---|---|
| `npm run dev` | Express API (tsx watch) and the Vite dev server (proxies `/api` to `:4000`) |
| `npm test` | Backend test suite: **370 tests in 28 files**, no network needed |
| `npm run build` | Backend `tsc` and frontend Vite build |
| `npm start` | Production: one Express process serves `/api` **and** the React app |
| `npm run digest` | Runs the weekly digest now, for all eligible users |
| `npm --prefix backend run migrate:assign-default -- --email you@example.com` | Moves pre-accounts (`default-user`) data into your account. Add `--dry-run` to preview. |
| `npm run db:up` / `db:down` | Starts or stops MongoDB in Docker |

## Configuration (`backend/.env`)

Every variable is documented in [`backend/.env.example`](backend/.env.example). The important ones:

| Variable | Default | Purpose |
|---|---|---|
| `MONGODB_URI` | `mongodb://localhost:27017/portfolioiq` | Local Docker or Atlas |
| `GROQ_API_KEY` / `GEMINI_API_KEY` | (empty) | **Secrets.** LLM providers. With neither, summaries are rule-based and chat is unavailable |
| `LLM_SUMMARY_CHAIN` / `LLM_CHAT_CHAIN` | Groq models → Gemini | Ordered failover chains, `provider:model,…` |
| `JWT_SECRET` | random in development | **Required in production** (32+ characters) |
| `RESEND_API_KEY` / `EMAIL_FROM` | (empty) = print emails to the console | **Required in production** |
| `APP_BASE_URL` | `http://localhost:3000` | Used in email links. **https required in production** |
| `CHAT_DAILY_LIMIT` / `CHAT_RATE_LIMIT_PER_MIN` | `30` / `20` | Per-user AI chat limits |
| `SUMMARY_CACHE_TTL_MINUTES` | `30` | AI summary reuse while holdings are unchanged |
| `AUTH_RATE_LIMIT_PER_MIN` | `10` | Account requests per IP per minute |
| `ENABLE_DIGEST_CRON` / `DIGEST_CRON` | `true` / `0 9 * * 1` (IST) | Weekly digest |

## Architecture

```
React (Vite, react-router) ──/api + httpOnly session cookie──► Express 5 (helmet, rate limits)
   │                                                            │
   │   /api/auth/* ── signup · login · verify · reset · delete ─┤──► Resend (email)
   │                                                            │
   └─ requireAuth (every other route) ─► controllers (user from session only)
                                          ├─► computeAnalysis() ─► Yahoo prices
                                          │        └─► CachedSummaryService ─► LLMService ─► Failover(Groq → Gemini) ─► validator
                                          └─► ChatService (verified + quotas) ─► tool loop ─► same engine on in-memory repos
MongoDB: users · holdings · targetallocations · digests · usage (TTL) · summaries (TTL)
node-cron (weekly) ─► runDigestForAllUsers() ─► computeAnalysis() per user ─► digests
```

```
backend/src
  app.ts / server.ts      Express app factory / composition root (the only place real implementations are chosen)
  routes/ controllers/    HTTP layer: validation and orchestration only
  middleware/             requireAuth, requireVerified, rate limiter, error handler
  engine/                 computeAnalysis: all portfolio math, shared by the API, digest and chat what-ifs
  services/               auth (password, session, one-time tokens), email, llm (adapters, failover),
                          summary cache, chat (prompt, tools, guardrail, scenarios), quota, market data
  models/ repositories/   Mongoose schemas + repositories behind interfaces
  jobs/ scripts/          weekly digest; seed, digest and migration scripts
frontend/src              router, AuthContext, auth pages, dashboard, chat widget, account menu
docs/                     architecture, API contract, database, ADRs, deploy guide, study guide, learning log
```

## API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | none | Liveness and DB status |
| POST | `/api/auth/signup` · `/login` · `/logout` | none | Accounts (session cookie) |
| POST | `/api/auth/verify-email` · `/forgot-password` · `/reset-password` | none | Emailed-link flows |
| GET / POST / DELETE | `/api/auth/me` · `/logout-all` · `/resend-verification` · `DELETE /me` | session | Current user, revoke all sessions, delete account |
| GET / POST / DELETE | `/api/holdings[/:symbol]` | session | The user's holdings |
| GET / POST | `/api/targets` | session | The user's target allocation |
| GET | `/api/analysis` | session | Full analysis plus the AI summary |
| GET | `/api/digests` | session | The user's weekly snapshots |
| POST | `/api/chat` | **verified** | Ask PortfolioIQ (per-user limits, daily allowance) |

Shapes and error codes are in [`docs/api-contract.md`](docs/api-contract.md).

## Testing

```bash
npm test     # 370 tests, 28 files, no network
```

- **API tests:** supertest against the real Express app and real repositories on in-memory MongoDB, as **signed-in agents** (cookie sessions). Only Yahoo, the LLMs and email are faked.
- **Security:**
  - forged, expired and `alg: none` tokens
  - logout-all revocation
  - cross-user isolation (IDOR, a `userId` in the body, a `userId` smuggled into AI tool calls)
  - single-use and expiring email tokens
  - account enumeration
  - account deletion covers every per-user collection (a guard test)
- **Quotas and caching:**
  - 40 parallel requests against a limit of 30 allow exactly 30
  - IST day boundaries
  - summary cache hits, invalidation, TTL and request coalescing
- **AI:** provider failover and cooldowns, the guardrails, the tool loop with a scripted model, and the what-if engine.
- **Mutation-checked:** key tests were verified by deliberately breaking the code and confirming they fail. Each phase was also verified end to end in Chrome against the production build. Results are in the learning log.

## Deployment

One Node service plus MongoDB Atlas, Resend, and Groq/Gemini keys. Step by step, with a launch checklist: [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Documentation

| Doc | Contents |
|---|---|
| [`docs/STUDY_GUIDE.md`](docs/STUDY_GUIDE.md) | Start here. Request traces, the auth flow, resume claims, interview Q&A |
| [`docs/LEARNING_LOG.md`](docs/LEARNING_LOG.md) | Every change: what, why, concepts, how it was verified |
| [`docs/architecture.md`](docs/architecture.md) | Components, request flows, failure behaviour |
| [`docs/api-contract.md`](docs/api-contract.md) | Endpoints, payloads, error codes, limits |
| [`docs/database.md`](docs/database.md) | Collections, indexes, TTLs |
| [`docs/decisions.md`](docs/decisions.md) | ADRs, including ADR-14 (accounts) and ADR-15 (shared AI quota) |
| [`docs/DEPLOY.md`](docs/DEPLOY.md) | Production deployment and checklist |

## Disclaimer

PortfolioIQ is for information and education only. It is not investment advice, and PortfolioIQ is not a SEBI-registered investment adviser.

# PortfolioIQ

> Understand your portfolio before you make decisions.

PortfolioIQ is a portfolio risk dashboard for Indian equities. It shows:

- what your holdings are worth
- how concentrated they are
- how your sector mix compares with your targets
- a **2–4 sentence plain-language AI summary** of all that

The summary is guardrailed so it **never gives investment advice**: no buy, sell or hold.

**Stack:** MongoDB · Express 5 · React 18 · Node (TypeScript throughout), with Groq for the LLM and Yahoo Finance for prices.

> The project was originally built on AWS serverless (API Gateway, 7 Lambdas, DynamoDB, Bedrock, EventBridge) and migrated to MERN in Nov 2026. The audit that triggered the migration is in [`docs/e2e-report.md`](docs/e2e-report.md), and every migration step is explained in [`docs/LEARNING_LOG.md`](docs/LEARNING_LOG.md).

---

## Features

- **Holdings:** add, edit and delete NSE stocks. A new ticker is checked against Yahoo, so a typo is rejected with `UNKNOWN_SYMBOL`.
- **Valuation:** live prices, total value, invested amount, and gain/loss in ₹ and %. Prices are fetched in parallel, at most 6 at a time.
- **Concentration risk:** top-1 and top-3 weights. Top-3 above 60% is rated **high**, above 40% **moderate**, otherwise **low**.
- **Sector breakdown:** 58 NSE symbols are mapped to 19 sectors. Anything unmapped goes to "Other".
- **Target allocation and drift:** set sector targets, which must total 100% or less, and see drift (actual % − target %).
- **Guardrailed AI summary:** the pipeline is computed numbers, then prompt, then Groq, then validator, then the text. If the output contains advisory words or isn't 2–4 sentences, a rule-based summary is shown instead. The UI labels which one you're reading: **AI · verified** or **Rule-based**.
- **Resilient by design:**
  - If Yahoo is down, cached prices are used and marked **Cached**.
  - A holding with no price at all is flagged and kept out of the totals; it doesn't break the page.
  - If Groq is down, the rule-based summary is shown.
- **Ask PortfolioIQ (chatbot):** a floating assistant that answers questions about your portfolio ("why is my risk high?", "what does drift mean?") and builds **what-if portfolios** before you invest ("₹1 lakh split 40% TCS, 30% HDFCBANK, 30% ITC", "what if I add 20 SUNPHARMA?"). Every number comes from the real analysis engine through tool calls, and a guardrail keeps the answers information-only.
- **Weekly digest:** a node-cron job (Mondays 09:00 IST) saves a snapshot of the analysis to MongoDB. Read them through `GET /api/digests`.

## Quick start

**Prerequisites:** Node 20 or later, Docker Desktop, and a free [Groq API key](https://console.groq.com/keys). The app works without a key, but you'll only get rule-based summaries.

```bash
npm run install:all                       # root + backend + frontend
cp backend/.env.example backend/.env      # then set GROQ_API_KEY in backend/.env
npm run db:up                             # MongoDB 7 in Docker (waits until healthy)
npm run seed                              # demo portfolio: 5 holdings, 4 sectors, targets
npm run dev                               # API :4000 + web :3000
```

Then open **http://localhost:3000**.

| Script (repo root) | What it does |
|---|---|
| `npm run dev` | Express API (tsx watch) and the Vite dev server. Vite proxies `/api` to `:4000` |
| `npm test` | Backend test suite (Vitest): 230 tests in 18 files |
| `npm run build` | Compiles the backend (`tsc`) and builds the frontend (Vite) |
| `npm start` | Production: one Express process serves `/api` **and** the built React app |
| `npm run seed` | Loads the demo portfolio. `npm run seed -- --aws` restores the data exported from the old AWS deployment |
| `npm run digest` | Runs the weekly digest once, now |
| `npm run db:up` / `db:down` | Starts or stops MongoDB in Docker |

## Configuration (`backend/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4000` | API port |
| `NODE_ENV` | `development` | `production` disables CORS (same-origin serving) |
| `CORS_ORIGIN` | `http://localhost:3000` | Dev only |
| `MONGODB_URI` | `mongodb://localhost:27017/portfolioiq` | Local Docker or Atlas |
| `GROQ_API_KEY` | (empty) | **Secret.** Kept server-side only. Without it, summaries are rule-based |
| `GROQ_MODEL` | `qwen/qwen3.8-27b` | Any Groq chat model |
| `GROQ_TIMEOUT_MS` | `15000` | LLM request timeout |
| `GROQ_CHAT_MODEL` | `openai/gpt-oss-120b` | Chatbot model. It needs reliable tool calling |
| `CHAT_RATE_LIMIT_PER_MIN` | `20` | Chat requests per client IP per minute |
| `MARKET_DATA_BASE_URL` | Yahoo chart API | Override, for example to simulate an outage |
| `ENABLE_DIGEST_CRON` | `true` | Turns the weekly job on or off |
| `DIGEST_CRON` / `DIGEST_TIMEZONE` | `0 9 * * 1` / `Asia/Kolkata` | Digest schedule |

The frontend needs no configuration. It always calls the relative `/api` (see `frontend/.env.example`).

## Architecture

```
React (Vite) ──/api──► Express 5 ──► controllers ──► computeAnalysis() ──► Yahoo Finance (prices)
                           │                               └──────────────► Groq → validator → fallback
                           └──► repositories (interfaces) ──► MongoDB: holdings · targetallocations · digests
node-cron (weekly) ──► runDigest() ──► computeAnalysis() ──► digests
```

```
backend/src
  app.ts / server.ts      Express app factory / composition root (wires real dependencies)
  routes/ controllers/    HTTP layer: validation and orchestration only
  engine/                 computeAnalysis: all portfolio math, shared by API and digest
  services/               marketDataService (Yahoo), llmService + llm/groqAdapter, prompt, validator, fallback
  models/ repositories/   Mongoose schemas + repository classes behind interfaces
  jobs/                   weekly digest (node-cron)
  config/                 env loading, 58-symbol sector map
  scripts/                seed, runDigest
frontend/src              React dashboard, holdings form, target form
docs/                     architecture, API contract, database, ADRs, E2E report, study guide, learning log
```

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness and DB status (503 if Mongo is down) |
| GET / POST | `/api/holdings` | List holdings / add or update one |
| DELETE | `/api/holdings/:stockSymbol` | Remove a holding |
| GET / POST | `/api/targets` | List targets / replace the set (array) or upsert one |
| GET | `/api/analysis` | Full analysis plus the AI summary |
| GET | `/api/digests?limit=5` | Saved weekly digests |
| POST | `/api/chat` | Ask PortfolioIQ: grounded answers and what-if scenarios (read-only, rate-limited) |

Full request and response shapes and error codes are in [`docs/api-contract.md`](docs/api-contract.md).

## Testing

```bash
npm test
```

There are **230 tests in 18 files**, and they need no network:

- **Engine:** the math, the price-fallback chain, unpriced holdings and the concurrency cap.
- **Services:** the Groq adapter (with mocked `fetch`), the LLM guardrail and fallback, and Yahoo parsing and lookup.
- **Repositories:** run against an in-memory MongoDB (`mongodb-memory-server`).
- **API:** supertest against the real Express app with real repositories. Only Yahoo and Groq are faked.
- **Jobs and scripts:** the digest job and the seed script.
- **Chatbot:**
  - the what-if scenario engine
  - the advice guardrail (allowed vs blocked phrasing)
  - the tool loop with a scripted fake model
  - Groq tool-call parsing
  - the `/api/chat` validation and rate limit

## Deployment

The app deploys as one Node web service plus MongoDB Atlas (free tier). Step-by-step instructions are in [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Documentation

| Doc | Contents |
|---|---|
| [`docs/STUDY_GUIDE.md`](docs/STUDY_GUIDE.md) | Start here. One request traced end to end, the AWS → MERN mapping, and interview Q&A |
| [`docs/LEARNING_LOG.md`](docs/LEARNING_LOG.md) | Every migration commit: what, why, concepts, how to verify |
| [`docs/architecture.md`](docs/architecture.md) | Components, request flow, failure behaviour |
| [`docs/api-contract.md`](docs/api-contract.md) | Endpoints, payloads, error codes |
| [`docs/database.md`](docs/database.md) | Collections, indexes, sector map |
| [`docs/decisions.md`](docs/decisions.md) | ADRs, including ADR-9 to ADR-12 for the migration |
| [`docs/e2e-report.md`](docs/e2e-report.md) | The AWS audit (13 findings) and the MERN re-test |

## Disclaimer

PortfolioIQ is for information and education only. It is not investment advice, and it never recommends buying or selling securities.

# Learning Log: PortfolioIQ (AWS to MERN migration)

Each entry corresponds to **one commit**, in order. The heading is the commit subject, so you can find the exact diff with:

```bash
git log --oneline --grep "<heading text>"
git show <hash>
```

Each entry covers **What changed**, **Why**, **Concepts**, **How to verify** and **Interview angle**.

---

## 1. docs: E2E audit of the AWS version

**What changed:**
- `docs/e2e-report.md`: findings from testing the live AWS deployment.
- `scripts/seed/aws-export.json`: backup of the live DynamoDB data.
- `docs/LEARNING_LOG.md`: this file.

**Why:** Before deleting AWS we needed to know what was actually broken, so the migration fixes real bugs instead of copying them. We also needed to keep the data.

**Concepts:**
- **Smoke test vs E2E test.** A smoke test calls each endpoint once to check it is alive and returns the right shape. An E2E test drives the real UI the way a user would: browser, then API, then database, then back.
- **Silent fallback hides failures.** `LLMService` catches every error and returns a safe template. That is good for users, but nobody noticed that Bedrock *never* worked. Lesson: a fallback must also be *observable*, through logs or metrics.
- **Fail-whole vs fail-partial.** One bad holding made `/analysis` return 502 for the whole portfolio. A good aggregate endpoint degrades one item at a time.
- **Upsert semantics.** DynamoDB `UpdateItem` creates the item if it doesn't exist. A background "update price" call can therefore resurrect a deleted row.

**How to verify:** read `docs/e2e-report.md`. Its smoke-test table shows how each check was done.

**Interview angle:**
- *"How did you find out the LLM wasn't working?"* The `aiSummary` text matched the deterministic fallback template word for word. The guardrail was swallowing the provider error. I added logging so the fallback path is visible.
- *"What's wrong with returning 502 when one price fails?"* It turns a single bad input into a total outage of the dashboard. Better to exclude that holding, flag it, and still return everything else.

---

## 2. chore: run MongoDB locally with Docker Compose

**What changed:** `docker-compose.yml`, which defines one `mongo:7` service with a healthcheck and a named volume.

**Why:** We are replacing DynamoDB, a managed AWS service, with MongoDB. Running it in Docker means no installer, the same version on every machine, and `docker compose down` cleans everything up.

**Concepts:**
- **Docker image vs container vs volume.** The *image* (`mongo:7`) is the template. The *container* (`portfolioiq-mongo`) is a running instance of it. The *volume* (`portfolioiq-mongo-data`) is storage that outlives the container, so your holdings survive restarts. `docker compose down -v` deletes the volume too, and that is the "reset DB" command.
- **Port mapping `27017:27017`** means *host:container*. The app connects to `mongodb://localhost:27017`.
- **Healthcheck:** Docker runs `db.adminCommand('ping')` every 10 s. `docker inspect -f '{{.State.Health.Status}}' portfolioiq-mongo` then shows `healthy`.
- **DynamoDB vs MongoDB data model.** DynamoDB needs you to design around access patterns: a partition key plus a sort key, and you can only query by key. MongoDB is a document database with flexible queries and secondary indexes. Our `(userId, stockSymbol)` composite key becomes a **compound unique index** in Mongo.

**How to verify:**
```bash
docker compose up -d
docker exec portfolioiq-mongo mongosh --quiet --eval "db.version()"   # -> 7.0.x
```

**Interview angle:**
- *"Why MongoDB over Postgres here?"* The data is small, document-shaped JSON with no cross-entity joins: holdings, targets and digests. Mongo maps one-to-one onto the API's JSON, and Mongoose gives schema validation. If we later added multi-user accounting with transactions across tables, Postgres would be the better fit.

---

## 3. feat(backend): env config, MongoDB connection and MERN dependencies

**What changed:**
- `backend/src/config/env.ts`: `loadEnv()` and a typed `getConfig()`.
- `backend/src/db/mongo.ts`: `connectMongo()`, `disconnectMongo()` and `isMongoConnected()`.
- `backend/.env.example`: every setting, documented.
- `backend/package.json`:
  - new dependencies: `express@5`, `mongoose@8`, `cors`, `dotenv`, `node-cron`
  - new dev dependencies: `supertest`, `mongodb-memory-server`, `tsx`, plus type packages
  - new scripts: `dev`, `start`, `seed` and `digest`

**Why:** On Lambda, AWS injected the configuration (env vars in the SAM template) and the SDK found the database through IAM. On our own server we have to load config ourselves and open one long-lived database connection.

**Concepts:**
- **12-factor config.** Everything that changes between environments goes in env vars: DB URI, API key, port, cron schedule. `getConfig()` is the only place that reads `process.env`, and it applies defaults, so the rest of the code receives a typed object.
- **Why `loadEnv()` is not called on import.** If the `.env` file loaded whenever any module was imported, unit tests would pick up your real Groq key and start making network calls. Only entry points (`server.ts` and the scripts) call it.
- **Connection lifecycle: Lambda vs server.** Lambda could create a client per cold start. An Express server opens **one** connection pool at startup and reuses it for every request. Mongoose *buffers* queries until the connection is ready.
- **`syncIndexes()`** makes Mongo build the unique indexes declared in our schemas before the first write.
- **`tsx`** runs TypeScript directly in dev (`tsx watch` restarts on save). Production runs the compiled JavaScript with `node dist/server.js`.

**How to verify:** `cd backend && npx tsc --noEmit` should print no errors.

**Interview angle:**
- *"Where do secrets live?"* In `backend/.env`, which git ignores (`.env.example` documents the names). On a host like Render they are dashboard env vars. Secrets never go in the frontend bundle, because anything Vite bundles is public.

---

## 4. feat(backend): Mongoose models and repositories behind interfaces

**What changed:**
- `backend/src/types/index.ts`: new `IHoldingsRepository` and `ITargetsRepository` interfaces.
- `backend/src/models/Holding.ts` and `TargetAllocation.ts`: Mongoose schemas with compound unique indexes.
- `backend/src/repositories/holdingsRepository.ts` and `targetsRepository.ts`: MongoDB implementations.
- `backend/tests/helpers/mongoMemory.ts`, plus 12 repository tests against a real in-memory MongoDB.

**Why:** These replace the DynamoDB repositories. They also fix two bugs from the audit at the data layer:
- **#5, deleted targets reappear:** the new `replaceTargets` stores exactly the set the UI sends.
- **#6, ghost rows:** `updatePriceCache` no longer upserts, so it can't recreate a deleted holding.

**Concepts:**
- **Repository pattern and dependency inversion.** The engine (`computeAnalysis`) will depend on `IHoldingsRepository`, which is an *interface*, not on MongoDB. That made the database swap possible without touching the calculations. It also lets tests pass in fakes.
- **Mongoose schema vs model vs document.** The *schema* declares fields, types and validators. The *model* (`HoldingModel`) is the class you query with. A *document* is one record.
- **Compound unique index** `{ userId: 1, stockSymbol: 1 }` is the Mongo version of DynamoDB's partition key + sort key. The database itself rejects duplicates, and there is a test proving it: `E11000 duplicate key`.
- **Upsert** means *update if it exists, insert if it doesn't*. `findOneAndReplace(..., { upsert: true })` is the save path. `updateOne(..., { upsert: false })` is the cache path, which must never create anything.
- **`bulkWrite`** sends several operations in one round trip. `replaceTargets` runs N `replaceOne` upserts plus a `deleteMany` with `$nin` ("not in the list").
- **`.lean()`** returns plain JS objects instead of full Mongoose documents. It is faster, and the objects serialize exactly like the API contract. The `{ _id: 0 }` projection hides Mongo's internal id.
- **`mongodb-memory-server`** starts a real `mongod` process in memory for each test file, so tests exercise real queries and indexes, not mocks. `afterEach` wipes the collections so tests stay independent.

**How to verify:** `cd backend && npx vitest run tests/repositories` gives 12 passed.

**Interview angle:**
- *"Why not mock Mongoose in the repository tests?"* A mock only proves you called the method you expected. A real in-memory Mongo proves the query, the unique index and the upsert semantics actually behave. That's exactly where bugs #5 and #6 lived.
- *"Is `replaceTargets` atomic?"* Each operation in a `bulkWrite` is atomic on its own, but the batch as a whole is not. Full atomicity needs a multi-document transaction, which requires a replica set. That is acceptable for single-user target edits, and Atlas runs replica sets anyway if we ever needed it.

---

## 5. feat(llm): Groq provider with source reporting; remove Gemini and Bedrock

**What changed:**
- **New:** `backend/src/services/llm/groqAdapter.ts`, containing `GroqAdapter` and `LLMProviderError`.
- **Rewritten:** `backend/src/services/llmService.ts`. It is Groq-only, and the new `explain()` returns `{ summary, source, reason }`.
- **Changed:** `backend/src/services/llmPrompt.ts` has one new rule: amounts are in ₹, never $.
- **Deleted:** `geminiAdapter.ts` and `bedrockAdapter.ts`, along with the `@google/genai` and `@aws-sdk/client-bedrock-runtime` dependencies.
- **Tests:**
  - New `tests/services/groqAdapter.test.ts` with 11 tests.
  - `llmService.test.ts` loses the Gemini and Bedrock sections and gains source-reporting tests.

**Why:**
- Bedrock never worked in production (audit finding #1), and Groq is free and fast, about 0.4 s per summary.
- Exposing `source: 'llm' | 'fallback'` and a `reason` makes the fallback **observable**. A silent fallback is how the Bedrock failure went unnoticed.

**Concepts:**
- **Adapter pattern.** `LLMProvider` is a one-method interface: `generateText(system, user)`. Each vendor gets a small adapter that implements it. Swapping Bedrock for Groq changed *zero* lines of the prompt, validator, fallback or analysis engine.
- **OpenAI-compatible API.** Groq exposes `POST /openai/v1/chat/completions` with `messages: [{role:'system'}, {role:'user'}]`, the same shape as OpenAI. That is why there is no SDK, just `fetch` with a `Bearer` token.
- **Guardrail pipeline** (all in `LLMService.explain`):
  - computed analysis → prompt (rules plus data in a fenced JSON block, to resist prompt injection)
  - → model
  - → `validateLLMOutput` (banned words such as buy, sell, hold or recommend, and 2–4 sentences)
  - → either the model text or the deterministic `generateFallbackSummary`.

  The user never sees unvalidated model output.
- **Choosing a model with evidence.** The key's `/models` list showed that Llama 3.3 is retired. The three current chat models all ran on the real prompt:
  - `gpt-oss-120b` invented a derived figure ("51.8%").
  - `qwen/qwen3.8-27b` was the most concise and the fastest, and it stuck to the given numbers. That makes it the default, set by `GROQ_MODEL`.
- **Reasoning models.** These "think" before answering. `reasoning_format: 'hidden'` (Qwen) and `reasoning_effort: 'low'` (gpt-oss) keep only the final answer and cut latency. `max_completion_tokens` leaves room for the thinking tokens. As a last defence, any inline `<think>` block is stripped.
- **Typed errors** (`NOT_CONFIGURED`, `HTTP_ERROR`, `TIMEOUT`, `NETWORK_ERROR`, `MALFORMED_RESPONSE`) make logs actionable. They **never include the API key**, and a test asserts that.
- **Timeouts with `AbortController`.** Without one, a hung upstream request would hang the `/analysis` request too.
- **Injecting `fetch`** (`fetchImpl`) lets tests simulate every failure mode without touching the network.

**How to verify:**
```bash
cd backend && npx vitest run tests/services   # 39 passed
```

**Interview angle:**
- *"How do you stop the LLM from giving financial advice?"* Three layers:
  1. A system prompt with explicit rules.
  2. Data isolation: the numbers go in a fenced JSON block that is marked "data only".
  3. Post-generation validation with a word-boundary banned-term regex and a sentence count.

  If validation fails, we return a deterministic template built from the same numbers.
- *"Why not just trust the prompt?"* Prompts are probabilistic and validators are deterministic. The prompt lowers the failure rate, and the validator guarantees what the user sees.
- *"What does the LLM receive?"* Only the *computed* analysis: totals, sector weights, concentration and drift. It never receives raw holdings, so it has no reason or room to invent figures.

---

## 6. refactor(engine): isolate per-holding price failures, parallel pricing, drop Lambda handlers

**What changed:**
- **`backend/src/engine/computeAnalysis.ts`:**
  - depends on `IHoldingsRepository` / `ITargetsRepository`
  - prices holdings in parallel
  - never throws because of a single holding
  - returns `aiSummarySource` and `unpricedSymbols`
- **`backend/src/services/marketDataService.ts`:**
  - new `lookupSymbol()` that tells *not found* apart from *provider down*
  - URL-encodes symbols (`M&M`)
  - the price-cache write is now awaited and its failure is non-fatal
- **`backend/src/types/index.ts`:** new fields `isPriceUnavailable`, `aiSummarySource` and `unpricedSymbols`.
- **Deleted:** `backend/src/handlers/*` (the 7 Lambda handlers), `backend/src/db/*Repository.ts` (DynamoDB) and their tests. The Express layer replaces them in the next commit.
- **Tests:** new engine tests for failure isolation, parallelism and summary source, plus 5 `lookupSymbol` tests.

**Why:** These fix audit findings #2 (one bad ticker caused a 502 for the whole portfolio), #3 (inconsistent UI) and #13 (3.5 s latency from sequential price fetches).

**Concepts:**
- **Graceful degradation.** `resolvePrice()` tries the live price, then the cached `lastKnownPrice`, then gives up and reports "unavailable". It *never throws*. The holding is still listed, flagged `isPriceUnavailable`, and left out of the totals, so the totals stay mathematically consistent: value and cost basis cover the same set of holdings.
- **`Promise.all` for independent I/O.** Fetching N prices one after another takes N × latency. Fetching them concurrently takes about max(latency). A test proves concurrency by counting in-flight calls (`maxInFlight === 4`).
- **Classifying errors.** A Yahoo **404** means the ticker doesn't exist, which is the user's mistake, so the save should return 400. A **5xx, timeout or network error** means the provider is down, which is not the user's fault, so the save should still go through. Treating both the same would either let garbage in or lock users out during an outage.
- **Centralized computation.** `computeAnalysis` is the *only* place portfolio math lives. Both the `/api/analysis` route and the weekly digest call it, so they can never disagree.
- **Behaviour-preserving refactor.** The original 8 engine tests (concentration thresholds, drift scope, zero-cost basis and so on) still pass unchanged. That is the evidence the math didn't change.

**How to verify:** `cd backend && npx vitest run` gives 68 passed.

**Interview angle:**
- *"How does concentration risk work?"* Weight = holding value ÷ total value. Sort the weights and take top-1 and the sum of the top-3. The top-3 sum is rated as follows: above 60% is **high**, above 40% is **moderate**, otherwise **low**.
- *"How does drift work?"* For each sector with a target, drift = actual % − target %. Positive means overweight, negative means underweight.
- *"What happens when the market data API is down?"* Each holding falls back to `lastKnownPrice`, which is saved after every successful fetch, and the UI marks it as "cached". Only a holding that has *never* been priced is left out, and it is listed in `unpricedSymbols`.

---

## 7. feat(api): Express app with controllers, routes and error handling

**What changed:**
- **`backend/src/app.ts`:** `createApp(deps)` builds the Express app: CORS, JSON body parser, `/api` router, API 404, optional static React build, then the error handler. It does not connect to the DB or listen on a port.
- **`backend/src/server.ts`:** the entry point and **composition root**. It loads `.env`, connects to Mongo, builds the real dependencies (Mongo repos, Yahoo, Groq), calls `createApp`, listens, and shuts down cleanly on SIGINT/SIGTERM.
- **`backend/src/routes/index.ts`:**
  - `GET /api/health`
  - `GET/POST /api/holdings`, `DELETE /api/holdings/:stockSymbol`
  - `GET/POST /api/targets`
  - `GET /api/analysis`
- **`backend/src/controllers/*`:** thin request handlers containing validation, plus calls to repositories and the engine.
- **`backend/src/middleware/errorHandler.ts`:** `ApiError`, the 404 handler and the central error handler.
- **`backend/tests/api/*` (38 tests):** supertest drives the *real* app with *real* repositories on in-memory Mongo. Only Yahoo and Groq are faked (`tests/helpers/testApp.ts`).

**Why:** This replaces the 7 AWS Lambda handlers plus API Gateway with one Express server. It also fixes three audit findings:
- **#2:** `POST /holdings` checks a *new* ticker with Yahoo and returns **400 UNKNOWN_SYMBOL** instead of saving garbage that would later break `/analysis`.
- **#4:** `POST /targets` rejects any set that adds up to more than 100%, with **400 TARGETS_EXCEED_100**.
- **#5:** posting an array of targets now **replaces** the whole set, so a category you removed stays removed.

**Concepts:**
- **AWS to Express mapping.** API Gateway route → `router.get/post/delete`. Lambda handler → controller function. The Lambda `event.body` string, which you had to `JSON.parse`, becomes `req.body`, already parsed by `express.json()`. `event.pathParameters` becomes `req.params`.
- **Middleware pipeline.** Express runs middleware in the order you `app.use()` it. The error handler is the one with **4 arguments** `(err, req, res, next)` and must be registered last.
- **Express 5 async errors.** In Express 4, an error thrown inside an `async` handler was an unhandled promise rejection, so you needed `try/catch` or an `asyncHandler` wrapper. Express 5 forwards it to the error middleware automatically. That is why the controllers can just `throw new ApiError(400, ...)`.
- **One error shape.** Every error is `{ error: { code, message, details? } }`, so the frontend handles all of them the same way. Malformed JSON (`entity.parse.failed`) returns 400, not 500. Unknown errors are logged server-side, and the client gets a generic 500 with no stack trace leaked.
- **Dependency injection and composition root.** Controllers receive `holdingsRepo`, `marketData` and `llmService` as parameters instead of importing them. Production wiring happens in exactly one place, `server.ts`. Tests pass fakes for Yahoo and Groq, so no network is needed and the results are deterministic.
- **`createApp` vs `listen`.** Keeping the app separate from the server lets supertest call routes in memory, with no port, in milliseconds.
- **Single-origin production.** When `frontend/dist` exists, Express also serves the React build, plus an SPA fallback for client-side routes. Frontend and API share one origin, so no CORS is needed and there is a single service to deploy.
- **Health endpoint.** `/api/health` returns 503 when Mongo is disconnected, so a host such as Render can detect an unhealthy instance and restart it.

**How to verify:**
- `cd backend && npx vitest run` gives 106 passed.
- Live: `docker compose up -d`, then `cd backend && npm run dev`, then:
  - `curl localhost:4000/api/health` returns `{"status":"ok","db":"connected"}`
  - `curl -X POST localhost:4000/api/holdings -H "Content-Type: application/json" -d '{"stockSymbol":"NOTAREALCO","quantity":1,"avgBuyPrice":1}'` returns 400 UNKNOWN_SYMBOL (checked against real Yahoo)

**Interview angle:**
- *"Why are controllers factories (`createHoldingsController(deps)`) instead of plain modules?"* So dependencies are injected. Tests swap Yahoo and Groq for fakes without mocking module imports, and storage could move from Mongo to Postgres by changing only `server.ts`.
- *"What's the difference between a unit test and these API tests?"* Unit tests check one function in isolation, such as `computeAnalysis` with a fake price fetcher. These are **integration tests**: an HTTP request goes through routing, body parsing, validation, the repository, a real MongoDB query and the error middleware. They catch wiring bugs that unit tests can't.
- *"Why validate a ticker on save, but not block the save when Yahoo is down?"* A 404 from Yahoo is the user's mistake, so it's rejected. An outage is not their fault, so the holding is saved with a `warnings` entry and priced later.

---

## 8. fix(sectors): expand the sector map to 58 verified NSE symbols

**What changed:**
- **`backend/src/config/sector-mapping.json`:** went from 38 entries (3 of them broken) to **58 symbols across 19 sectors**. New sectors: Financial Services, Insurance, Healthcare, Chemicals, Retail, Consumer Services, Defence and Aviation.
- **`backend/src/config/sectorLookup.ts`:**
  - accepts `TCS.NS` / `TCS.BO`
  - adds an `Other` category alias
  - exports `MAPPED_SYMBOLS` / `KNOWN_SECTORS`
- **`backend/tests/config/sectorLookup.test.ts`:** 19 new tests.

**Why:** This fixes audit finding #8. The resume says "~50 mapped NSE/BSE stocks", but the map had 36 working symbols, and:
- `HUNVR` was a typo for **`HINDUNILVR`**, so Hindustan Unilever showed up as "Other".
- `LTIM` and `TATAMOTORS` no longer exist on Yahoo:
  - Tata Motors demerged, and the passenger-vehicle business now trades as **`TMPV`**.
  - Zomato renamed itself to **`ETERNAL`**.

Before committing, I checked every one of the 58 symbols against `https://query1.finance.yahoo.com/v8/finance/chart/<SYMBOL>.NS`, and each returned a live price.

**Concepts:**
- **Static reference data as JSON.** The sector map is configuration, not code. It's imported once at startup, and TypeScript's `resolveJsonModule` gives it a type.
- **Normalization at the boundary.** Symbols are compared after `trim().toUpperCase()`, with the `.NS`/`.BO` suffix stripped, so `" tcs "`, `TCS` and `TCS.NS` all mean the same stock. Category names get the same treatment (`"banking"` → `"Banking"`), so a target matches the sector computed for holdings. Otherwise drift would never line up.
- **Reference data rots.** Tickers change through mergers, demergers and renames. A test (`only contains symbols that pass the API symbol validator`) plus the one-time live check stops a bad symbol slipping in. A production system would refresh this from an exchange master file.
- **Learned along the way: rate limits.** Firing all 58 Yahoo requests at once made 6 of them fail with `fetch failed`, and they succeeded when retried one by one. Free APIs throttle bursts. That leads into the next commit.

**How to verify:** `cd backend && npx vitest run tests/config` gives 19 passed. Full suite: 125 passed.

**Interview angle:**
- *"How do you classify stocks into sectors?"* With a curated symbol-to-sector map of 58 large-cap NSE stocks, verified against the price provider. Anything unmapped goes to "Other", so analysis never fails because of an unknown sector.
- *"What happens when a company renames its ticker?"* The old symbol 404s on Yahoo. New holdings get rejected with `UNKNOWN_SYMBOL`. Existing ones keep working from their cached price and are flagged. Fixing it means a one-line map update.

---

## 9. perf(engine): cap concurrent price requests at 6

**What changed:**
- **`backend/src/utils/mapWithConcurrency.ts`:** a small worker-pool helper, `mapWithConcurrency(items, limit, fn)`.
- **`backend/src/engine/computeAnalysis.ts`:** prices holdings through it, with `PRICE_FETCH_CONCURRENCY = 6`, instead of an unbounded `Promise.all`.
- **Tests:** 5 for the helper, plus 1 engine test with a 25-holding portfolio showing at most 6 requests in flight.

**Why:** While verifying the sector map, sending all 58 Yahoo requests at once made 6 of them fail. Unbounded `Promise.all` was fine for a 4-stock portfolio, but a 40-stock one would hit Yahoo with 40 requests at the same moment. Some would fail and those holdings would show cached prices for no reason. Capping at 6 keeps most of the speed-up: 25 holdings take about ⌈25/6⌉ = 5 round trips instead of 25.

**Concepts:**
- **Bounded concurrency (a worker pool).** Start `limit` async "workers". Each loops: claim the next index, `await` the work, repeat. When all workers finish, every item has been processed and at most `limit` were ever in flight.
- **Why `next++` is safe.** JavaScript runs your code on one thread. Workers only interleave at `await` points, so reading and incrementing `next` happens atomically between awaits. There are no locks, unlike threads in Java or Go.
- **Order preservation.** Results go into `results[i]` by input index, not by completion order, so the output lines up with the input like `Promise.all`.
- **Trade-off.** Unbounded is fastest but fragile. Sequential is the most robust but slow. Bounded sits in between. Libraries such as `p-limit` do the same thing; writing it yourself takes 15 lines and makes a good interview exercise.

**How to verify:** `cd backend && npx vitest run` gives 131 passed.

**Interview angle:**
- *"Implement `Promise.all` with a concurrency limit."* This is a classic question, and the code here is the answer: a worker pool sharing an index counter.
- *"How would you handle rate limits more robustly?"* Add retry with exponential backoff and jitter on 429/5xx, plus a short-lived price cache (for example 60 s) so repeated dashboard loads don't refetch. Both are listed as future work.

---

## 10. feat(digest): weekly digest with node-cron, saved to MongoDB

**What changed:**
- **`backend/src/jobs/weeklyDigest.ts`:**
  - `runDigest(deps)` calls `computeAnalysis()` (the same engine as the dashboard) and saves a snapshot.
  - `startDigestCron(options, deps)` schedules it with node-cron.
- **`backend/src/models/Digest.ts` and `repositories/digestRepository.ts`:** the `digests` collection, indexed on `{ userId: 1, generatedAt: -1 }`.
- **`backend/src/controllers/digestController.ts`:** `GET /api/digests?limit=5`, read-only, newest first.
- **`backend/src/scripts/runDigest.ts`:** `npm run digest` runs one digest now.
- **`backend/src/server.ts`:** starts the cron after `listen` and stops it on shutdown.
- **`backend/tests/jobs/weeklyDigest.test.ts`:** 7 tests.

**Why:** Audit finding #7 was that the AWS "weekly automated analysis" was a stub: EventBridge triggered a Lambda that only logged a line, and there was no email or storage. Now each run produces a real, stored snapshot you can query.

**AWS → MERN mapping:** an EventBridge schedule rule triggering an analyzer Lambda becomes **node-cron inside the Express process** calling `runDigest()`. Instead of SES/SNS email, the result is a **document in MongoDB** plus an API to read it. Email could be added later with something like Nodemailer or Resend.

**Concepts:**
- **Cron syntax `0 9 * * 1`.** The five fields are minute, hour, day-of-month, month and day-of-week, so this is minute 0, hour 9, any day, any month, Monday (0 is Sunday). It runs at 09:00 every Monday. The `timezone: 'Asia/Kolkata'` option makes that 09:00 IST, not the server's time zone (usually UTC on cloud hosts).
- **Fail fast on bad config.** `cron.validate()` runs at startup, so a typo in `DIGEST_CRON` crashes the boot with a clear message instead of silently never running.
- **Isolation of the job.** The scheduled callback catches every error. A Yahoo or Groq outage on Monday morning must never take down the API. `noOverlap: true` stops a slow run from overlapping the next one.
- **No duplicated logic.** The digest calls the exact same `computeAnalysis` with the same dependencies as `GET /api/analysis`. A test asserts that digest totals equal the analysis endpoint's totals.
- **Testable time.** `runDigest(deps, now)` takes a clock function, so tests pin `generatedAt` to a fixed date and can check ordering deterministically.
- **Index design.** The only query is "this user's digests, newest first". A compound index `{userId: 1, generatedAt: -1}` serves both the filter and the sort, so MongoDB doesn't sort in memory.
- **In-process cron trade-off.** It's simple and free, but if you run 2 server instances, the job runs twice. The fix at scale is a single worker, a DB lock or a hosted scheduler (for example a Render Cron Job). For a single-instance app it's the right call.

**How to verify:**
- `cd backend && npx vitest run` gives 138 passed.
- `npm run digest`, `cd backend`, runs one digest. It prints "no holdings; skipping" until the seed script exists, in the next commit.
- Start the server, and it logs `[digest] scheduled "0 9 * * 1" (Asia/Kolkata)`.
- `curl localhost:4000/api/digests`

**Interview angle:**
- *"How did you replace EventBridge?"* With node-cron inside the Express server. It's the same idea, a cron expression triggering a function, but it runs in-process. I explain the trade-off: it would double-fire with multiple instances, and the fix is a distributed lock or an external scheduler.
- *"Why save digests rather than just email them?"* A stored snapshot gives history ("how did my concentration change week to week?") and can be emailed or shown later. Email is a delivery channel that can be layered on top.

---

## 11. feat(seed): demo portfolio and AWS-data restore script

**What changed:**
- **`backend/src/scripts/seedData.ts`:**
  - `DEMO_PORTFOLIO`: 5 holdings across 4 sectors (TCS, INFY, HDFCBANK, RELIANCE and ITC), plus 5 targets that include Pharmaceuticals, a sector with no holdings.
  - `seedDatabase()`: an idempotent loader that also seeds each holding's price cache from a live lookup.
- **`backend/src/scripts/seed.ts`:**
  - `npm run seed` loads the demo.
  - `npm run seed -- --aws` restores the 2 holdings and 2 targets exported from the old DynamoDB tables (`scripts/seed/aws-export.json`).
- **`backend/tests/scripts/seedData.test.ts`:** 4 tests.

**Why:** The spec's demo needs 4–5 holdings, at least 3 sectors and targets that differ from actual weights. Anyone cloning the repo, including you in an interview, gets a meaningful dashboard with one command. The `--aws` option means no data was lost in the migration.

**First fully live run (real Mongo, Yahoo and Groq):**
- `npm run seed`, then `GET /api/analysis`, returned live prices for all 5 holdings (none cached), concentration **high** (top 3 = 67%) and IT drift +16.81.
- Groq (`qwen/qwen3.8-27b`) wrote the summary, and it passed the validator (`aiSummarySource: "llm"`). An example:

  > Your portfolio is currently valued at ₹184,196, reflecting a 0.19% gain. The holdings are heavily concentrated in the IT sector, which accounts for 46.81% of the total […] the IT sector has drifted 16.81% above its 30% target, whereas Banking is 10.82% below its 25% target […]

  Every number is copied from the computed analysis, it uses ₹, and it gives no advice. This is the first time the project's LLM path has *actually* worked. On AWS, Bedrock never did (audit #1).
- `npm run digest` saved a digest document to Mongo with the same numbers.

**Concepts:**
- **Idempotent scripts.** Running the seed twice gives the same result. It upserts holdings, deletes ones not in the seed, and *replaces* the target set. Idempotency makes scripts safe to re-run in CI or after a crash.
- **Separating logic from the entry point.** `seedData.ts` holds pure, testable logic that takes repositories as parameters. `seed.ts` is a thin CLI that loads `.env`, connects, calls it and prints. This is the same pattern as `createApp` vs `server.ts`.
- **Price-cache seeding.** A seeded holding already has a `lastKnownPrice`, so even if Yahoo is down the first time you open the dashboard, it renders with "cached" prices instead of empty values.
- **Reference data ages.** The first draft used buy prices from older price levels. HDFC Bank had since issued bonus shares, which halved the share price, so the demo showed a −22% loss. Buy prices are now set against Nov 2026 levels.

**How to verify:**
- `docker compose up -d`
- `cd backend && npm run seed`
- `npm run dev`, then `curl localhost:4000/api/analysis`
- Tests: `npx vitest run` gives 142 passed.

**Interview angle:**
- *"How do you set up a dev environment for this project?"* `docker compose up -d` starts MongoDB, `npm run seed` loads a demo portfolio, and `npm run dev` runs the app. Three commands, no cloud account.
- *"Did you migrate data from DynamoDB?"* Yes. Before tearing down AWS I exported the live data through the API into a JSON file, and `npm run seed -- --aws` loads it into MongoDB.

---

## 12. chore: remove AWS infrastructure code and SDK dependencies

**What changed:**
- **Deleted:**
  - `infra/template.yaml`: the SAM/CloudFormation template for 7 Lambdas, the HTTP API, 2 DynamoDB tables, IAM roles and the EventBridge rule.
  - `samconfig.toml`
  - the root `.env.example`, which held Gemini, Bedrock and DynamoDB variables
  - the untracked build folders `.aws-sam/` and `tmp/`. `tmp/e2e-api-test.mjs` was an empty 0-byte file.
- **Uninstalled:** `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@types/aws-lambda` and `aws-sdk-client-mock`.
- **`.gitignore`:** dropped `.aws-sam/`.

**Why:** No code imports AWS any more, so these files are dead weight. They mislead readers about how the app runs and make every install larger. The configuration is still in git history: `git show b8c4eec~1:infra/template.yaml` shows the old template.

> Deleting the template does **not** delete the cloud resources. Only `sam delete` / CloudFormation does that. The AWS teardown is a separate step, below, and it is what actually stops the bill.

**Concepts:**
- **Infrastructure as code vs. the infrastructure itself.** `template.yaml` *describes* resources, and CloudFormation *created* them in a "stack". Removing the file from the repo leaves the stack running and billing. You tear it down through the tool that created it, so every resource it owns is removed in dependency order.
- **Dependency hygiene.** After a migration, remove unused packages. That reduces install time, attack surface and the chance of someone importing the old SDK by habit. `npm audit --omit=dev` now reports **0 vulnerabilities** for production dependencies.
- **Stale build output.** `backend/dist/` still contained compiled Lambda handlers from the old build. It's git-ignored, but `npm start` runs from it, so it was deleted and rebuilt clean.

**How to verify:**
- `git ls-files | grep -i "infra\|samconfig"` prints nothing.
- `cd backend && npm ls | grep -i aws` prints nothing.
- `npm run build && node dist/server.js` starts the API.
- `npx vitest run` gives 142 passed.

**Interview angle:**
- *"What does the backend depend on now?"* At runtime: `express`, `cors`, `mongoose`, `dotenv` and `node-cron`. The Groq call uses Node's built-in `fetch`, so no LLM SDK is needed. A small dependency surface is easy to explain and to audit.

---

## 13. feat(frontend): talk to the Express API through a Vite dev proxy

**What changed:**
- **`frontend/src/api/client.ts`:**
  - `API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api'`. The hard-coded AWS API Gateway URL is gone.
  - A non-JSON or failed response now gives a clear "Cannot reach the PortfolioIQ API…" message instead of `Unexpected token <`.
- **`frontend/vite.config.ts`:** proxies `/api` to `http://localhost:4000` for both `vite` (dev) and `vite preview`. The target is configurable through `VITE_API_PROXY_TARGET`.
- **`frontend/.env.example`:** new. **`frontend/src/vite-env.d.ts`:** types for `import.meta.env`.

**Why:** Audit finding #9. The frontend fell back to the AWS URL whenever `VITE_API_BASE_URL` was missing, so after AWS is deleted the UI would call a dead endpoint.

**Concepts:**
- **Same-origin by design.** The browser only ever calls `/api/...` on the origin that served the page:
  - **Dev:** the page comes from Vite on `localhost:3000`, and Vite forwards (*proxies*) `/api` requests to Express on `:4000`.
  - **Prod:** Express serves both the built React files and `/api`.

  Because the browser never makes a cross-origin call, there's no CORS preflight and nothing to configure per environment.
- **CORS in one paragraph.** Browsers block JavaScript on origin A from reading responses from origin B unless B sends `Access-Control-Allow-Origin: A`. A dev proxy sidesteps this because the request is same-origin from the browser's point of view, and the Vite server (Node, not a browser) makes the cross-port call. The backend still enables CORS for `localhost:3000` in development, in case you point the client directly at `:4000`.
- **Vite env variables.** Only `VITE_*` variables reach browser code, and they're *inlined at build time*. So: (1) never put secrets in them, because anyone can read the JS bundle, and (2) changing one requires a rebuild. The Groq key lives only in `backend/.env`.
- **`vite.config.ts` and `.env`.** The config file runs in Node *before* Vite loads `.env`, so it calls `loadEnv(mode, cwd, 'VITE_')` explicitly.
- **Readiness races.** In the first smoke test, Vite answered before Express had started, and the proxy returned `ECONNREFUSED`. Start the API first, then the UI (`concurrently` handles this in the root `npm run dev` later). Also wait on a health check, not a fixed sleep.

**How to verify:**
- Start the backend: `cd backend && npm run dev`.
- Start the frontend: `cd frontend && npx vite`.
- `curl localhost:3000/api/health` returns `{"status":"ok","db":"connected"}`. Port 3000 answers it via the proxy.

**Interview angle:**
- *"How does your frontend find the backend in dev vs prod?"* It always uses the relative `/api`. In dev, Vite proxies it to Express. In prod, Express serves the SPA, so it's the same origin. There are no environment-specific URLs and no CORS.
- *"Why can't you put the Groq API key in the React app?"* Everything in a frontend bundle is public. The key stays on the server, and the browser only ever sees the computed summary.

---

## 14. fix(frontend): consistent PortfolioIQ branding, remove AWS wording

**What changed:**
- **Header:** "BharatBuilds Portfolio Tracker" and the "Live AWS API" badge become **PortfolioIQ** with a "Guardrailed AI" badge, whose tooltip explains the advice guardrail.
- **Footer:** the AWS endpoint URL is replaced by a data-source note plus a "not investment advice" disclaimer.
- **Delete modal:** "remove the holding from DynamoDB" becomes "permanently removes the holding from your portfolio".
- **`index.html`:**
  - title is "PortfolioIQ · Portfolio Risk Analytics"
  - adds a meta description
  - inline SVG favicon; `/vite.svg` didn't exist and gave a 404 on every load
- **`frontend/package.json`:** the name is now `portfolioiq-frontend`.

**Why:** Audit finding #12. The app showed three different names, and the UI exposed infrastructure details (DynamoDB, the AWS URL) that users don't care about and that are now wrong.

**Concepts:**
- **Don't leak implementation details into the UI.** "Removed from DynamoDB" ties copy to a storage engine, and the migration proved how quickly that goes stale. UI copy should describe *user* outcomes.
- **Disclaimers are part of the guardrail.** The LLM validator blocks advice, and the footer says plainly that the output is information only. Defense in depth applies to product copy too.
- **Data-URI favicon.** A tiny SVG can be inlined in `<link rel="icon" href="data:image/svg+xml,...">`, which avoids an extra file and request. Characters like `<`, `#` and `'` must be URL-encoded (`%3C`, `%23`, `%27`).

**How to verify:** `cd frontend && npm run build`, then `grep -rn "BharatBuilds\|AWS\|DynamoDB" src index.html` finds nothing.

**Interview angle:**
- *"What does the 'Guardrailed AI' badge mean?"* Every AI summary passes through a validator that rejects advisory words (buy, sell, invest, recommend…) and enforces 2–4 sentences. If the model fails the check or is unavailable, users see a rule-based summary built from the same numbers.

---

## 15. fix(frontend): target form blocks >100%, wider sector input, duplicate check

**What changed** (in `frontend/src/components/TargetAllocationForm.tsx` and the new `frontend/src/constants/sectors.ts`):
- **Over 100% is blocked** (audit #4):
  - the total turns red with an "Over 100%" badge
  - an explanatory `role="alert"` message appears
  - **Save is disabled**
  - `handleSubmit` re-checks
  - The backend enforces the same rule (`TARGETS_EXCEED_100`), so the UI check is for convenience and the server check is for correctness.
- **Wider sector input** (audit #11): each row is now two lines. The first holds sector, % and delete. The second holds actual % and drift. The sector field was squeezed to about 100 px in the 1/3-width side column, and now gets most of the row.
- **Sector suggestions:** a `<datalist>` offers the 19 known sectors plus Cash/Other, so targets match holding sectors exactly, which drift depends on. Free text is still allowed.
- **Duplicate sectors** ("IT" and "it") are highlighted and block saving.
- **Totals are rounded to 2 decimals.** 33.33 + 33.33 + 33.34 now shows "100%" in green instead of "100%" in amber (it was 99.99999999999999).
- Shows "X% unallocated" when the total is under 100.
- **Immutable state update.** `handleRowChange` used to mutate the row object in place (`updated[index][field] = value`).
- **Accessibility:** `aria-label`s on the unlabeled inputs and buttons.

**Why:** On AWS you could save IT 70% + Banking 40% = 110%, and the drift numbers then made no sense. The narrow input made sector names unreadable.

**Concepts:**
- **Validate on both sides.** Client-side validation gives instant feedback. Server-side validation is the real guarantee, because anyone can `curl` the API directly. Never rely only on the UI.
- **Floating-point sums.** `0.1 + 0.2 !== 0.3` in IEEE-754 floats. When comparing money or percentages, round first (`Math.round((n + Number.EPSILON) * 100) / 100`) or work in integer units such as paise or basis points.
- **Why immutable updates matter in React.** React decides whether to re-render by comparing references. Mutating `rows[i].category` changes the object React already holds, which can cause stale renders and bugs in memoized children. `prev.map((r, i) => i === index ? { ...r, [field]: value } : r)` creates new objects for the changed row only.
- **`<datalist>`.** This is native HTML autocomplete with no library: `<input list="id">` plus `<datalist id="id"><option value="..."/></datalist>`. It suggests values but doesn't restrict them.
- **Derived state.** `totalPercent`, `isOverAllocated` and `duplicateCategories` are *computed during render* from `rows`, not stored in `useState`. Storing them separately would risk them getting out of sync.

**How to verify:** `cd frontend && npm run build`. In the UI, enter IT 70 and Banking 40: the total turns red and Save is disabled.

**Interview angle:**
- *"If the frontend blocks >100%, why does the backend check too?"* The API is the trust boundary. Postman, curl or a future mobile app bypass the React form.

---

## 16. feat(frontend): show unpriced holdings, AI summary source and save warnings; fit the holdings table

**What changed:**
- **`frontend/src/types/index.ts`:** `isPriceUnavailable`, `aiSummarySource`, `unpricedSymbols` and `SaveHoldingResponse`, mirroring the backend contract.
- **`HoldingsList.tsx`:**
  - The table goes from **10 columns to 7** (audit #11). Sector sits under the symbol, the average price under the quantity, and the invested amount under the value. It now fits the 2/3-width dashboard column without a horizontal scrollbar.
  - Unpriced holdings get a red **"No price"** badge and show "—" instead of ₹0.00.
  - The "Cached" tooltip now shows the date and time of the last real price.
- **`Dashboard.tsx`:** a banner names any `unpricedSymbols` and explains they are excluded from totals (audit #3).
- **`AiSummaryCard.tsx`:** a badge reads **"AI · verified"** (Groq text that passed the guardrail) or **"Rule-based"** (fallback).
- **`App.tsx`, `api/client.ts`, `HoldingsForm.tsx`:**
  - `saveHolding` now returns `warnings`, and the form shows them. For example: "Market data provider is unavailable, so the symbol could not be verified".
  - The client-side fallback no longer values a holding with no price at its *buy price*. That faked a 0% gain. Such holdings are now marked unavailable.
- **`OverviewCards.tsx`:** the fallback "invested" total excludes unpriced holdings, the same rule as the engine.
- **Target form polish:** the total bar no longer wraps in the narrow column. The warning banners wrap text instead of truncating it.

**Why:**
- Audit #3: after an unknown ticker the UI was inconsistent. Totals failed while the row showed a made-up price.
- Audit #1: nobody could tell that every "AI" summary was actually the fallback.

The backend already returned this information (commit 6). This commit makes it visible.

**Verified in Chrome** against the real backend, Yahoo and Groq:
- The dashboard renders with the **AI · verified** badge.
- The 7-column table fits.
- Entering IT 30 + Banking 90 … gives a total of **165%** in red with an alert, and **Save is disabled**.
- Adding `FAKECO` shows *"FAKECO" was not found on NSE. Check the ticker symbol.*, and no row is added.

**Concepts:**
- **Honest UIs.** Never show a number you don't have. "—" plus an explanation beats ₹0.00 or a guessed value, because a user can't tell a fake number from a real one.
- **Provenance labels.** Tagging AI text with where it came from ("AI · verified" vs "Rule-based") is a small trust feature. It also made the original Bedrock bug (always the fallback) obvious, where before it was invisible.
- **Information density.** Stacking secondary values (sector, average price, invested) under primary ones cuts the column count without hiding data. That's the usual fix for wide financial tables in narrow layouts.
- **Keeping client fallback logic consistent with the server.** When the UI computes anything itself (an offline fallback), it must apply the *same rules* as the backend, or the two views disagree.

**How to verify:**
- `cd frontend && npm run build`
- Run the app, then type `FAKECO` into the holding form.
- Set targets above 100%.
- Look for the AI badge on the summary card.

**Interview angle:**
- *"How does the user know the AI summary is trustworthy?"* It's generated only from computed numbers, then validated (no advice words, 2–4 sentences), and labelled. If anything fails, a deterministic rule-based summary is shown and labelled "Rule-based".

---

## 17. chore: root package.json, one command to run the whole stack

**What changed:** a new root `package.json`, with `concurrently` and `wait-on` as dev dependencies.

| Command | What it does |
|---|---|
| `npm run install:all` | installs root, backend and frontend |
| `npm run db:up` / `db:down` | `docker compose up -d --wait` starts MongoDB and **waits until its healthcheck passes** |
| `npm run dev` | API (:4000) and web (:3000) together, with coloured `[api]`/`[web]` logs. The web server starts only after `/api/health` answers |
| `npm test` | backend test suite |
| `npm run build` | `tsc` for the backend, then a Vite build of the frontend |
| `npm start` | production: one Express process serves the API **and** the built React app |
| `npm run seed` / `npm run digest` | demo data, or one digest run |

**Why:** Before, you needed three terminals and had to know which folder runs what. Now the whole local workflow is `npm run db:up && npm run dev`.

**Verified:**
- `npm run dev`: `localhost:3000/api/health` returns `{"status":"ok","db":"connected"}` through the proxy.
- `npm run build && NODE_ENV=production npm start`, all on `:4000`:
  - `/` serves the React app.
  - `/some/client/route` also serves `index.html` (SPA fallback).
  - `/api/nope` returns a JSON 404.
  - There is no `Access-Control-Allow-Origin` header (same origin) and no `X-Powered-By`.

**Concepts:**
- **A monorepo without a monorepo tool.** `npm --prefix backend run dev` runs a script in a subfolder. That's enough for two packages; npm workspaces or Turborepo pay off with more packages or shared code.
- **`concurrently -k`.** Runs processes side by side, prefixes their logs, and with `-k` stops all of them if one dies. Otherwise a crashed API leaves an orphaned Vite server.
- **Readiness, not sleeps.** `wait-on http-get://localhost:4000/api/health` blocks until the API answers. This fixes the race seen in entry 13, where Vite was ready before Express. `docker compose up --wait` does the same for Mongo using the container's healthcheck.
- **Single-service production.** `NODE_ENV=production` turns CORS off, and Express serves `frontend/dist` plus an SPA fallback route, so the deploy is a single web service plus a database.
- **`engines.node >= 20`.** Documents the runtime. It's needed for the built-in `fetch` that the Groq and Yahoo calls use.

**Interview angle:**
- *"How do I run your project?"* `npm run install:all`, then `npm run db:up`, `npm run seed`, `npm run dev`, and open localhost:3000. That's four commands and no cloud account.

---

## 18. docs: MERN README and deployment guide (Atlas + Render)

**What changed:**
- **`README.md`:** rewritten for MERN. It covers features, a 5-command quick start, scripts, env vars, architecture, the API table, testing and doc links.
- **`docs/DEPLOY.md`:** a step-by-step deploy to MongoDB Atlas (M0) and Render (one web service).
- Earlier docs commits rewrote `architecture.md`, `api-contract.md` and `database.md`, added ADR-9 to ADR-12 and updated `AGENTS.md`.

**Why:** "Deploy-ready" was a requirement. The app now runs as one Node process serving the API and UI, and the docs say exactly how to put it online without touching code.

**Verified:** the Render build command was run locally with `NODE_ENV=production` (`npm --prefix backend ci --include=dev && npm --prefix frontend ci --include=dev && npm run build`), and it produced `backend/dist/server.js` and `frontend/dist/index.html`.

**Concepts:**
- **`NODE_ENV=production` skips devDependencies.** Hosts set it during the build, so `npm ci` wouldn't install `typescript` or `vite`, and `tsc` would be "not recognized". `--include=dev` installs them for the build step. An alternative is moving build tools into `dependencies`.
- **Twelve-factor config.** The same build runs everywhere, and only environment variables change between machines: `MONGODB_URI`, `GROQ_API_KEY`, `PORT`. Hosts inject `PORT`, which is why the app never hard-codes it.
- **Health checks.** Render polls `/api/health` and restarts the instance on failures. That's why it returns 503 when Mongo is disconnected.
- **Free-tier sleep vs in-process cron.** A sleeping web service can't fire node-cron. The options are an always-on instance, a platform cron job running `npm run digest`, or a pinger. This is the "where does scheduled work run?" question that EventBridge answered on AWS.
- **Atlas network access `0.0.0.0/0`.** Free PaaS hosts have no fixed egress IP. It's acceptable with a strong DB password and TLS (`mongodb+srv` uses TLS by default). Production setups use VPC peering or private endpoints.

**Lesson from this step (Windows):** `npm ci` failed with `EPERM unlink rollup.win32-x64-msvc.node`. Orphaned Vite and esbuild processes from earlier test runs still had the file open. Killing only the process *listening on the port* left its parent `npx` wrapper and the esbuild service alive. The fix was to stop the whole process tree (`taskkill /T /F /PID <parent>`). On Windows, an open file can't be deleted.

**Interview angle:**
- *"How would you deploy this?"* Build once (`tsc` plus `vite build`), run `node dist/server.js` on any Node host, and point `MONGODB_URI` at Atlas. Express serves the SPA, so it's one service, one URL and no CORS. Secrets live in the host's env settings.

---

## 19. test: download the in-memory MongoDB binary once before tests run

**What changed:**
- **`backend/tests/setup/globalSetup.ts`:** calls `MongoBinary.getPath()` once, which downloads or locates `mongod`.
- **`backend/vitest.config.ts`:** registers it as `globalSetup` and raises `hookTimeout` to 120 s.

**Why:** After a clean `npm ci`, the first `npm test` showed 3 suites skipped and a `LockFile.unlock` error. Every DB-backed test file starts its own `MongoMemoryServer`. With no cached binary, about 8 files ran in parallel and all tried to download the same ~75 MB `mongod` at once, and they fought over the download lock. Any fresh clone, CI runner or new laptop would hit this on its first run.

**Verified:** I moved `~/.cache/mongodb-binaries` aside to simulate a fresh machine, then ran `npx vitest run`. The result was **142/142 passing**, with exactly one binary downloaded.

**Concepts:**
- **Vitest `globalSetup` vs `setupFiles`.** `globalSetup` runs **once** in the main process before any worker starts, which suits one-time downloads, starting a shared server or seeding. `setupFiles` runs in **every** test file's worker. Hooks such as `beforeAll` inside a helper also run once per file.
- **Parallel test files are separate processes.** Vitest runs files in parallel worker threads or processes. Anything shared, like a download cache, a port or a database name, needs coordinating. Each file here gets its own in-memory MongoDB on a random port, so tests can't leak data into each other.
- **Tests that pass only on a warm cache are flaky tests.** They hide until CI or a new teammate runs them. Reproducing the cold state on purpose is how you confirm a fix.

**How to verify:** delete `~/.cache/mongodb-binaries` (it re-downloads, about 75 MB), then run `cd backend && npx vitest run`. All 142 pass.

**Interview angle:**
- *"How do you test against a real database without a shared test DB?"* `mongodb-memory-server` starts a real `mongod` per test file, in memory, on a random port. The collections are wiped after each test. The binary is downloaded once in `globalSetup`.

---

## 20. refactor(llm): GroqAdapter.chat() with tool calling

*First commit of the "Ask PortfolioIQ" chatbot (branch `chatbot`).*

**What changed:**
- **`backend/src/services/llm/llmProvider.ts`:** new chat types: `ChatTurn`, `ToolCall`, `ToolDefinition`, `ChatCompletion` and the `ChatProvider` interface.
- **`backend/src/services/llm/groqAdapter.ts`:**
  - The fetch, timeout and error mapping moved into a private `post(body)` that both methods share.
  - `generateText()` behaves exactly as before: same request body, same errors.
  - New `chat(messages, tools?)` returns `{ content, toolCalls }`.
- **`backend/tests/services/groqAdapter.test.ts`:** 6 new tests. The original 11 pass unchanged.

**Why:** A chatbot needs more than one-shot text. It needs **conversation history** (multi-turn) and **tool calling**, so the model can ask our code for real numbers instead of guessing.

**Concepts:**
- **Tool (function) calling.** You send the model a list of functions, each with a name, a description and a JSON-schema for its parameters. The model can reply with text, or with `tool_calls: [{id, function: {name, arguments}}]`, meaning "please run `lookup_stock` with `{"symbol":"TCS"}`". Your code runs the function and sends the result back as a `{role: "tool", tool_call_id, content}` message. The model then answers using that result. **The model never executes anything itself.** It only asks, and your code decides what actually runs.
- **The message roles:**
  - `system`: rules
  - `user`: the person
  - `assistant`: the model, possibly carrying `tool_calls`
  - `tool`: a function result linked to its call by `tool_call_id`
- **Internal shape vs wire shape.** The app uses camelCase types (`toolCalls`, `toolCallId`), and `buildChatRequestBody()` converts them to the OpenAI snake_case format. If the provider changes, only the adapter changes.
- **Refactor safety.** Pulling `post()` out of `generateText()` is a behaviour-preserving refactor. The proof is that the 11 existing adapter tests pass unmodified.
- **Model check before building.** A live probe confirmed both `qwen/qwen3.8-27b` (about 0.3 s) and `openai/gpt-oss-120b` return `finish_reason: "tool_calls"` correctly on Groq.

**How to verify:** `cd backend && npx vitest run tests/services/groqAdapter.test.ts` gives 17 passed.

**Interview angle:**
- *"How does an LLM 'use tools'?"* It doesn't run code. It returns structured JSON naming a function and its arguments. The application validates the arguments, executes the function, and feeds the result back as another message. That's how you ground an LLM in real data and keep control of side effects.

---

## 21. feat(chat): what-if scenario engine on in-memory repositories

**What changed:**
- **`backend/src/repositories/inMemoryRepositories.ts`:** `InMemoryHoldingsRepository` and `InMemoryTargetsRepository`, which implement the same interfaces as the Mongo repositories.
- **`backend/src/services/chat/scenario.ts`:** `buildScenario({ mode, positions, targets? }, deps)`.
- **`backend/tests/services/scenario.test.ts`:** 14 tests. They need no database.

**Why:** This is the "building a new portfolio" half of the chatbot. A user says *"₹1 lakh: 40% TCS, 30% HDFCBANK, 30% ITC"* or *"what if I add 20 SUNPHARMA?"*, and the bot shows the full picture (value, sectors, concentration, drift) **before any money is invested**.

**How it works:**
1. **Validate.** At most 25 positions. Each has a valid symbol and *exactly one* of `shares` or `amountInr`. Any scenario targets must total 100% or less.
2. **Price.** Each symbol goes through the existing `lookupSymbol()`, at most 6 at a time. Unknown symbols and ones with no price right now are left out, with a note saying why.
3. **Rupees to shares.** `shares = floor(amount / price)`, because NSE trades whole shares. The remainder is reported as **leftover cash**.
4. **Build hypothetical holdings.** New money is "bought" at today's price, so its gain is 0. In `add_to_current` mode the positions are merged with the saved portfolio, using a **weighted average cost**: `(q₁·a₁ + q₂·p) / (q₁+q₂)`.
5. **Targets.** Uses the scenario's own targets if given, otherwise the user's saved ones.
6. **Run the real `computeAnalysis()`** on in-memory repositories, with no `llmService`, so there's no nested AI call.

**Concepts:**
- **The payoff of programming to interfaces.** `computeAnalysis` takes an `IHoldingsRepository`. It doesn't care whether the data comes from MongoDB, a test mock or a `Map` in memory. So the what-if feature reuses **100% of the tested portfolio math**, with no second implementation that could drift out of sync. This is the Liskov substitution principle in practice.
- **Side-effect isolation.** The scenario price fetcher doesn't write the price cache, and the in-memory `updatePriceCache` does nothing. A test asserts that the saved portfolio is unchanged after a what-if.
- **Validate model-generated input.** Later, the *LLM* fills these arguments. Treat them like any untrusted input: check the types, ranges and symbol pattern, and give a clear error message that can be shown back to the model.
- **Weighted average cost.** Buying 10 more TCS at ₹3,000 on top of 10 at ₹2,500 gives an average of ₹2,750, not ₹3,000. Brokers report it the same way.

**How to verify:** `cd backend && npx vitest run tests/services/scenario.test.ts` gives 14 passed.

**Interview angle:**
- *"How did you add what-if analysis without duplicating your analytics?"* The engine depends on repository interfaces. For a hypothetical portfolio I pass in-memory implementations, so the dashboard, the weekly digest and the chatbot's what-ifs all run the same function.

---

## 22. feat(chat): advice guardrail for conversational replies

**What changed:**
- **`backend/src/services/chat/chatGuardrail.ts`:** `validateChatReply(text)` returns `{ ok, reason }`, plus the `ADVICE_REFUSAL` message.
- **`backend/tests/services/chatGuardrail.test.ts`:** 27 tests covering 11 factual replies that must pass, 14 advisory replies that must be blocked, the empty case, and the refusal itself.

**Why:** The chatbot must stay on the "information, not advice" side, the same rule as the dashboard. But the dashboard's validator can't be reused:

| Reply | Dashboard validator | Chat guardrail |
|---|---|---|
| "You **hold** 5 stocks worth ₹1,84,930." | ❌ blocked ("hold") | ✅ allowed: a fact |
| "**Buying** 20 SUNPHARMA would bring Pharma to 15.5%." | ❌ blocked ("buy") | ✅ allowed: a what-if fact |
| "I can't **recommend** specific stocks…" | ❌ blocked | ✅ allowed: a refusal |
| "You should buy HDFCBANK." | ✅ blocked | ✅ blocked |

The dashboard validator also requires 2–4 sentences, which doesn't fit a conversation.

**What it blocks (patterns, not words):**
- **Directives to the user:** "you should / must / need to / may want to … buy, sell, hold, add, exit, rebalance, trim…"
- **First-person recommendations:** "I recommend", "I'd suggest", "my advice is…". "I can't recommend" is allowed.
- **Nudges and imperatives:** "consider buying", "try selling", a sentence starting "Buy …" or "Sell …".
- **Timing calls:** "good time to buy", "sell now".
- **Ratings and targets:** "price target", "strong buy".
- **Certain predictions:** "will definitely rise", "guaranteed returns".

When a reply is blocked, the user sees `ADVICE_REFUSAL`. It says what the bot *can* do (explain numbers, run what-ifs), so a refusal still leads somewhere useful.

**Concepts:**
- **Word lists vs. patterns.** A keyword filter has many false positives: it blocks honest facts that happen to contain "buy" or "hold". Patterns aimed at *advisory intent* (who is told to do what) are more precise. The tests pin both directions, so neither "too strict" nor "too loose" can creep back in.
- **Regex features used:**
  - `\b` word boundaries
  - case-insensitive `i`
  - optional groups like `(?:'d|\s+would)?`
  - a **negative lookahead** `(?!\s*(?:\/|or)\s)`, so "a buy/sell decision is yours" isn't read as an imperative
- **Defense in depth.** This is layer 3. Layer 1 is the system prompt rules, and layer 2 is grounding the model in tool data. No single layer is trusted alone.
- **Test the guard against its own output.** One test asserts that the refusal message passes the guardrail. Otherwise a blocked reply could loop into another blocked reply.

**How to verify:** `cd backend && npx vitest run tests/services/chatGuardrail.test.ts` gives 27 passed.

**Interview angle:**
- *"Can't a regex guardrail be bypassed?"* Yes, and that's why it isn't the only layer. The prompt forbids advice, the model works from computed data, and this check catches the common phrasings deterministically. A production system might add an LLM-based classifier as a fourth layer, at the cost of latency.

---

## 23. feat(chat): chat service with grounded context, tool loop and rate-limit handling

**What changed:**
- **`backend/src/services/chat/chatPrompt.ts`:**
  - The system prompt holds the rules, facts and style.
  - `buildPortfolioContext()` produces a compact JSON of the **current** portfolio, computed by `computeAnalysis()`.
- **`backend/src/services/chat/chatTools.ts`:**
  - Two read-only tools for the model: `analyze_portfolio_scenario` (the what-if engine from entry 21) and `lookup_stock`.
  - `executeChatTool()` parses and validates the model's arguments. Errors go back to the model as `{error}`, so they never crash the request.
- **`backend/src/services/chat/chatService.ts`:** `ChatService.reply(history)` runs one turn in four steps:
  1. Compute the current portfolio with the real engine and no LLM.
  2. Build the messages: the system prompt plus the **last 10** history messages, with assistant replies over 1,200 chars truncated.
  3. Loop **model ⇄ tools** for up to 3 rounds. The final round has no tools, which forces a text answer.
  4. Run the **guardrail** from entry 22. A blocked reply becomes the refusal, and a provider failure becomes a friendly fallback.
- **`backend/src/services/llm/groqAdapter.ts`:**
  - `maxCompletionTokens` is now configurable (the chat uses 500).
  - HTTP 429 becomes `RATE_LIMITED`, carrying Groq's `retry-after` seconds.
- **Tests:** 12 for the chat service, using a scripted fake model, plus 2 more adapter tests.

**What I found in the first live run, and fixed:**
Two questions in a row failed with **HTTP 429**. Groq's free tier allows about **8,000 tokens per minute** for every model (read from the `x-ratelimit-*` response headers), so switching models wouldn't help. Each call re-sends the whole system prompt and context, and Groq also reserves `max_completion_tokens` against the budget. The fixes:
- The prompt went from about 1,550 to about **1,200 tokens**: shorter rules, compact context keys, shorter tool descriptions.
- The chat's output budget went from 1,024 to **500 tokens**. Answers are 2–6 sentences.
- Only the **last 10 messages** are sent.
- **Automatic retry:** if Groq says "retry in ≤12 s", the service waits and retries once. Otherwise the user gets *"I'm getting a lot of questions right now… try again in about N seconds."*

After the fixes, three live questions in a row all succeeded with `source: llm`:
- *"Why is my risk high?"* The answer cited the real top-3 = 78.15% and IT drift = +24.64.
- *"₹1,00,000: 40% TCS, 30% HDFCBANK, 30% ITC?"* The bot called the scenario tool and answered: 15 TCS, 34 HDFCBANK, 96 ITC, ₹1,519.10 left over, with the sector mix, concentration and drift.
- *"Should I sell TCS?"* It declined, gave TCS's facts, and offered a what-if.

**Concepts:**
- **Grounding.** The model is given the computed numbers (context) and the means to compute new ones (tools), and is told to use *only* those. That's how you stop an LLM inventing figures.
- **The agent loop.** Call the model. If it asks for tools, run them, append the results, and call it again. Stop when it answers in text, or when you hit a round cap. Withholding tools on the last round guarantees termination.
- **Stateless chat.** The server stores nothing. The browser sends the conversation each time, and the server trims it. That makes it simple, private, and easy to scale horizontally.
- **Token budgets as a design constraint.** On a free tier, the prompt size *is* the throughput. Measure it (`systemChars`, `toolsChars`), cut what the model doesn't need, and handle 429s with `retry-after` instead of failing.
- **Testing LLM code deterministically.** `ScriptedProvider` returns pre-written completions and records what it was sent. Tests assert on the *messages* (the tool results fed back, the trimmed history) without calling a real model.

**How to verify:** `cd backend && npx vitest run tests/services` gives 105 passed.

**Interview angle:**
- *"How do you stop a chatbot hallucinating numbers?"* It never computes anything. Current figures come from the analytics engine as context, and hypotheticals come from a tool that runs the same engine. The prompt forbids other numbers, and the tests verify what's fed to the model.
- *"How did you deal with LLM rate limits?"* I measured the prompt, cut it by 25%, lowered the output reservation, capped history, and added a single `retry-after`-aware retry with a friendly message when the wait is too long.

---

## 24. feat(api): POST /api/chat with validation, rate limit and a tool-calling-friendly model

**What changed:**
- **`backend/src/controllers/chatController.ts`:** validates the conversation.
  - 1–20 messages.
  - `role` must be `user` or `assistant`. A smuggled `system` role is rejected.
  - Content must be non-empty and at most 2,000 characters.
  - The last message must be from the user.
- **`backend/src/middleware/rateLimit.ts`:** a fixed-window, in-memory limiter per client IP. The default is 20 requests a minute (`CHAT_RATE_LIMIT_PER_MIN`). Over the limit it returns 429 `RATE_LIMITED` with a `Retry-After` header.
- **`backend/src/routes/index.ts`, `server.ts`:** `POST /api/chat` is wired through the composition root. The chat gets its own `GroqAdapter`: model `GROQ_CHAT_MODEL`, 500 output tokens, 30 s timeout.
- **`backend/src/services/chat/chatTools.ts`:**
  - The tool parameter is now `rupees`.
  - **Tolerant argument parsing:** keys are mapped by prefix, and Indian-formatted strings like `"1,00,000"` are accepted.
- **`groqAdapter.ts` / `chatService.ts`:** Groq's 400 `tool_use_failed` becomes `TOOL_CALL_FAILED`, which is retried once.
- **`docs/api-contract.md`:** `POST /api/chat` documented.
- **Tests:**
  - `tests/api/chat.api.test.ts`: 12 tests, real Express and Mongo with a scripted model.
  - `tests/services/chatTools.test.ts`: 12 tests.
  - 2 more adapter and service tests.
  - Total: **229 passing**.

**What live testing found (and the fix):**
Every live what-if called the scenario tool **twice**, and one attempt failed with HTTP 400 *"Failed to call a function"*. Looking at the raw tool calls showed `qwen/qwen3.8-27b` on Groq **mangling numeric argument names**: `amountInrR`, then `rupees_number`, `rupees_`, `shares_number`. Our validator rejected those, so the model retried. Sometimes Groq rejected the call outright.
- The same three prompts sent to `openai/gpt-oss-120b` produced **clean arguments every time**, in 0.6–0.9 s. That's now the chat default, configurable via `GROQ_CHAT_MODEL`. The dashboard summary stays on Qwen, which works well there.
- Defence in depth: prefix-based key mapping and the `tool_use_failed` retry mean a model quirk costs nothing instead of breaking the turn.
- The result after the fix: one scenario call per what-if, and no errors in the server log.

**Also tightened:** a live answer ended with *"…unless you also diversify into other sectors"*, a conditional nudge the regex guardrail doesn't catch. The prompt now forbids suggestions "not even conditionally" and says "describe effects, leave decisions to the user".

**Concepts:**
- **Validate the role field.** If a client could send `role: "system"`, they could rewrite the bot's rules: *prompt injection through the API*. Only `user` and `assistant` are accepted, and the system prompt is always built server-side.
- **Rate limiting as cost control.** Each chat message spends a shared, limited LLM quota. A per-IP limiter stops one tab or script draining it for everyone. A fixed window is simple, and it isn't perfect at window edges. Token-bucket or sliding windows smooth that out, and multiple servers would need a shared store such as Redis.
- **Choose models by measured behaviour.** Both models "support tool calling" on paper. Only logging the raw arguments revealed which one produces valid ones. Probe before you commit to a model.
- **Be liberal in what you accept (Postel's law), within limits.** Mapping `rupees_number` to `rupees` is safe because the value is still validated as a positive number afterwards.

**How to verify:**
- `npm test` gives 229 passed.
- Live: start the server, then `curl -X POST localhost:4000/api/chat -H "Content-Type: application/json" -d '{"messages":[{"role":"user","content":"What if I add 20 SUNPHARMA?"}]}'`

**Interview angle:**
- *"What went wrong when you integrated tool calling?"* The model sometimes produced tool arguments with mangled names. I diagnosed it by logging the raw tool calls, switched to a model that produced clean arguments, and made the parser tolerant, so a quirk costs nothing. Then I verified each fix live.

---

## 25. feat(frontend): "Ask PortfolioIQ" chat widget with what-if scenario card

**What changed:**
- **`frontend/src/components/chat/ChatWidget.tsx`:** a floating **Ask PortfolioIQ** button, bottom-right, that opens a chat panel over the dashboard. It has:
  - 4 starter questions
  - an Enter-to-send composer (Shift+Enter for a new line)
  - a "Thinking…" indicator
  - Clear and Close buttons, and Esc to close
  - auto-scroll
  - an "Advice was filtered out" note when the guardrail replaced a reply
  - a "not investment advice" footer
- **`frontend/src/components/chat/ScenarioCard.tsx`:** the **"total image"** of a what-if, shown under the answer. It includes:
  - value, new money and leftover cash
  - a sector bar and legend
  - the concentration flag
  - shares and cost per stock
  - the largest drifts against targets
  - notes such as unknown symbols
- **`frontend/src/components/chat/ChatText.tsx`:** renders paragraphs, bullet and numbered lists and **bold** text using React elements only.
- **`frontend/src/api/client.ts`:** `api.chat(messages)`. `ApiClientError` is now exported so the widget can show the 429 message.
- **`frontend/src/types/index.ts`:** `ChatMessage`, `ChatResponse`, `ScenarioResult`.
- **`frontend/src/utils/sectorColors.ts`:** one shared sector colour map. The dashboard's map used names that don't exist (`Pharma`, `Auto` instead of `Pharmaceuticals`, `Automobile`), and IT/FMCG were near-identical greens.

**Verified in Chrome** (real Express, Mongo, Yahoo and Groq `gpt-oss-120b`):
1. The starter *"₹1 lakh split 40% TCS, 30% HDFCBANK, 30% ITC"* produced a scenario card: ₹98,480.90 invested, 15 / 34 / 96 shares, ₹1,519.10 left over, top-3 100% flagged HIGH, and drift against the saved targets.
2. The follow-up *"Same budget, but make it 60% TCS and 40% ITC instead"* was understood from context: 23 TCS + 128 ITC, ₹320 left over.
3. *"Which one should I buy, TCS or ITC?"* was declined, with both stocks' facts listed.
4. No console errors.

**Concepts:**
- **Client-held conversation state.** History lives in React state and is sent with each request (at most 20; the server keeps the last 10). Refreshing clears it, which is what you chose for privacy and simplicity. Local error notes are flagged `isError` and **never sent** to the model, so the transcript the model sees stays clean.
- **Never `dangerouslySetInnerHTML` model output.** LLM text is untrusted. `ChatText` parses the little markdown we need and builds React elements, and React escapes everything, so a reply containing `<script>` is displayed as text.
- **Separate "what the model says" from "what the numbers are".** The scenario card renders the engine's JSON directly, not the model's prose. Even if the model phrased a number oddly, the card is exact.
- **Accessibility basics:**
  - `role="dialog"` and `aria-label`s
  - `aria-live="polite"`, so screen readers announce new replies
  - `aria-expanded` on the launcher
  - Esc to close
  - focus returns to the input after each send
- **Avoid overlap.** The fixed button would cover the footer text, so the footer gets extra right/bottom padding.

**How to verify:** run `npm run dev`, open localhost:3000, click **Ask PortfolioIQ**, then try a starter question.

**Interview angle:**
- *"How does the chatbot show a hypothetical portfolio?"* The model calls a server-side tool, the backend runs the same analysis engine on in-memory data, and the API returns both the model's explanation and the raw scenario JSON. The UI renders the JSON as a card, so the numbers come straight from the engine and never pass through the model.

---

## 26. fix(api): trust one proxy hop in production so rate limits are per visitor

**What changed:**
- **`backend/src/app.ts`:** a new `trustProxy` option, which calls `app.set('trust proxy', n)`.
- **`backend/src/server.ts`:** `trustProxy: 1` when `NODE_ENV=production`.
- **`tests/api/chat.api.test.ts`:** two visitors behind a proxy (different `X-Forwarded-For` values) get separate rate-limit buckets.

**Why:** Found while writing the deploy notes. Hosts like Render put a reverse proxy in front of the app. Without `trust proxy`, `req.ip` is the **proxy's** address for every request, so all visitors would share one chat rate-limit bucket of 20 per minute for *everyone* combined.

**Concepts:**
- **`X-Forwarded-For`.** A proxy appends the client's IP to this header. Express only believes it when told how many proxy hops to trust. Trusting it blindly (`true`) would let any client spoof its IP by sending the header itself. `1` trusts exactly the host's own proxy.
- **Find deployment bugs before deploying.** Thinking through "what does `req.ip` look like in production?" caught this without a live deploy, and a test now pins it.

**How to verify:** `cd backend && npx vitest run tests/api/chat.api.test.ts`.

---

## 27. feat(llm): provider-agnostic adapter with automatic failover (Groq → Gemini)

*First commit on the `multi-user` branch, which prepares PortfolioIQ for public users.*

**What changed:**
- **`backend/src/services/llm/openAICompatibleAdapter.ts`:** one adapter for *any* OpenAI-compatible API, configured by `{ name, baseUrl, apiKey, model, extraBody }`. It keeps everything the Groq adapter had: tool calling, typed errors (`RATE_LIMITED` with `retry-after`, `TOOL_CALL_FAILED`, `TIMEOUT`…), `<think>` stripping and the output-token budget.
- **`groqAdapter.ts`** is now a 30-line preset with Groq's URL and per-model reasoning settings. All existing imports and tests work unchanged. **`geminiAdapter.ts`** is a new preset for Google Gemini's OpenAI-compatible endpoint.
- **`failoverProvider.ts`:** tries providers in order, moving on after a rate limit, timeout, network error, 5xx, bad or missing key, or unparseable tool call. A rate-limited provider is **skipped until its `retry-after` passes**. If everyone is cooling down, it reports the shortest wait.
- **`providerChain.ts`** plus **`config/env.ts`:** chains come from env, e.g. `LLM_CHAT_CHAIN=groq:openai/gpt-oss-120b,groq:openai/gpt-oss-20b,gemini:gemini-2.5-flash`. Providers without a key are skipped with a warning. The optional `GROQ_CHAT_API_KEY` exists for key isolation, not capacity.
- **`server.ts` and `scripts/runDigest.ts`** build the summary and chat chains, and log them at startup.
- **Tests:** 23 new, **253 passing** in total.

**Why:** For public users, one provider's free quota or outage must not take the AI features down. The question was whether separate API keys for summary and chat would help. **They don't:** Groq's limits are per **account** and per **model**. The 429 we hit said *"Rate limit reached for model … in organization …"*. Separate **models**, and especially separate **vendors**, do add real capacity and resilience.

**Verified live:**
- The server starts with `summary chain: Groq/qwen/qwen3.8-27b` and `chat chain: Groq/openai/gpt-oss-120b → Groq/openai/gpt-oss-20b`. Gemini is skipped until `GEMINI_API_KEY` is set.
- **Failover drill:** with `LLM_CHAT_CHAIN="groq:no-such-model-xyz,groq:openai/gpt-oss-20b"`, the log showed `no-such-model-xyz failed (HTTP_ERROR); trying … gpt-oss-20b`, then `served by fallback …`. The user got a normal answer with no error.
- *Pending:* a live probe of Gemini's tool calling once `GEMINI_API_KEY` is added.

**Concepts:**
- **Program to the protocol, not the vendor.** Groq, Gemini, Cerebras, OpenRouter and Together all speak the OpenAI Chat Completions format, so switching vendors is configuration, not code. This is the adapter pattern again, one level up.
- **Failover vs retry.** A *retry* asks the same provider again, which is useful for a 1-second blip. A *failover* asks a different provider, which is useful when one is rate-limited or down. A **cooldown** stops you hammering a provider you already know is limited, a lightweight circuit breaker.
- **Which errors deserve failover.** Provider errors (limits, outages, bad keys, model quirks) do. **Programming errors (`TypeError`) don't:** they would fail on every provider, and hiding them makes bugs harder to find. A test pins this.
- **Capacity math.** Free limits are per account and per model, so `gpt-oss-120b → gpt-oss-20b → Gemini` is three independent pools.
- **Privacy across vendors.** Each extra provider receives users' portfolio analysis. Google's free Gemini tier may use prompts to improve its products, which must be disclosed to public users, or avoided by using a paid tier.

**How to verify:**
- `cd backend && npx vitest run tests/services/failoverProvider.test.ts` gives 23 passed.
- Start the server and look for the `[llm] … chain:` lines.

**Interview angle:**
- *"What happens if your LLM provider goes down?"* Every call goes through a failover chain across models and vendors, and rate-limited providers cool down. If *everything* fails, the existing rule-based fallback still produces a summary, so the AI is never a single point of failure.

---

## 28. fix(llm): make the Gemini fallback actually work (current model, thought signatures, key cooldown)

**What the live probe found (with a real `GEMINI_API_KEY`):**
1. **The default model no longer exists for new users.** `gemini-2.5-flash` returned *404 "no longer available to new users"*. Without the probe, the fallback would have failed exactly when it was needed.
2. **Model choice by measurement.** The same three what-if prompts went to each candidate:

   | Model | Latency | Tool arguments |
   |---|---|---|
   | `gemini-3.8-flash` | **100 s**, then 503 "high demand" | clean (when it answered) |
   | `gemini-3.5-flash` | 3.5–26 s | clean |
   | **`gemini-3.5-flash-lite`** | **~1 s** | clean; checks symbols first with parallel `lookup_stock` calls |

   The new default is **`gemini-3.5-flash-lite`**. A fallback only runs when the primary is already struggling, so its speed matters most.
3. **Chat broke on the second step.** With Groq disabled, Gemini's *first* reply (a tool call) worked, but sending the tool result back failed:
   > *Function call is missing a thought_signature … This is required for tools to work correctly.*

   Gemini attaches an opaque `extra_content.google.thought_signature` to each tool call and requires it back unchanged. The adapter only kept the standard OpenAI fields.

**Fixes:**
- **Tool-call extras.** `ToolCall.providerExtras` keeps any non-standard fields from the response. `OpenAICompatibleAdapter` echoes them back **only if** `echoToolCallExtras` is set. The Gemini preset sets it, and Groq doesn't, so if failover moves a conversation from Gemini to Groq mid-turn, Groq never receives fields it might reject. Tests pin both directions.
- **Auth cooldown.** A provider whose key is rejected (401/403) is skipped for 5 minutes. Before this, every call paid a wasted round trip to the broken provider.

**Verified live with Groq disabled** (`GROQ_API_KEY=gsk_invalid…`):
- **Dashboard summary:** Groq failed and **Gemini answered** (`aiSummarySource: llm`).
- **"What if I add 20 SUNPHARMA?":** `lookup_stock`, then `analyze_portfolio_scenario`, both on Gemini, and the scenario card showed Pharmaceuticals at 19.94%.
- **"Should I sell TCS?":** declined, with the facts. The guardrail works the same on a different vendor.

**Concepts:**
- **"OpenAI-compatible" is a spectrum.** The request and response shapes match, but providers add their own requirements: Gemini's thought signatures, Groq's `reasoning_format`, error bodies wrapped in an array. An adapter must preserve what it doesn't understand, and send it only where it belongs.
- **Opaque tokens.** A thought signature is like a session cookie for the model's reasoning. You don't read it, you hand it back. Dropping fields you don't understand is a classic integration bug.
- **Test the failure path for real.** Unit tests used fake providers, so this bug only appeared when the real fallback ran with the real primary disabled. A failover path you have never exercised is a failover path that doesn't work.

**How to verify:**
- `cd backend && npx vitest run tests/services/failoverProvider.test.ts` gives 27 passed. The full suite is **257**.
- Start the server with an invalid `GROQ_API_KEY`. The log shows `served by fallback Gemini/gemini-3.5-flash-lite`.

**Interview angle:**
- *"How do you know your fallback works?"* I ran drills with the primary deliberately broken. That's how I found a retired default model and a protocol detail (thought signatures) that only show up in a real multi-step tool conversation.

---

## 29. feat(auth): email/password accounts with JWT sessions in httpOnly cookies

**What changed:**
- **`models/User.ts`, `repositories/userRepository.ts`:**
  - The `users` collection, with a unique, lower-cased `email`, `passwordHash`, `emailVerified`, `tokenVersion`, and hashed one-time token fields for later steps.
  - `toPublicUser()` guarantees the hash never leaves the server.
- **`services/auth/password.ts`:**
  - bcrypt hashing at cost 12.
  - A 10-character minimum and a **72-byte maximum**, because bcrypt silently ignores anything after 72 bytes.
  - A `DUMMY_HASH` so logins with unknown emails take as long as wrong passwords.
- **`services/auth/session.ts`:**
  - JWTs signed with HS256, and the **algorithm is pinned** on verify.
  - The cookie is `httpOnly`, `SameSite=Lax`, `Secure` in production, and lasts 7 days.
- **`middleware/auth.ts`:**
  - `requireAuth` verifies the token, **loads the user on every request**, and checks `tokenVersion`.
  - `requireVerified` (403) is ready for the AI features.
- **`controllers/authController.ts`, `routes/auth.ts`:** `POST /api/auth/signup`, `/login`, `/logout`, `/logout-all` and `GET /api/auth/me`. Sign-up and login are rate-limited.
- **`app.ts`:** `helmet()` adds security headers, and `cookie-parser` reads the session cookie.
- **`config/env.ts`, `server.ts`:**
  - `resolveJwtSecret()` makes production **refuse to start** without a strong (32+ character) `JWT_SECRET`.
  - Development falls back to a random per-process secret with a warning.
  - A strong secret was generated into the local, git-ignored `backend/.env`.
- **Tests:** `tests/api/auth.api.test.ts`, 18 tests. The total is **275 passing**.

**Why:** Public users need their own accounts and private portfolios. This step adds identity. Next, every data route uses it.

**Verified live** (real server and MongoDB, with a throwaway user that was deleted afterwards):
- Sign-up returned 201 and an HttpOnly cookie, and `/me` returned 200.
- A second "device" logged in.
- A wrong password got a generic 401.
- **Log out everywhere** made both devices' `/me` return 401.
- The stored hash starts `$2b$12$` (bcrypt, cost 12).
- CSP, HSTS and nosniff headers are present.

**Concepts:**
- **Never store passwords, store slow salted hashes.** bcrypt includes a random salt, so identical passwords hash differently, and it is deliberately slow (cost 12 is about 250 ms). That makes offline guessing of a leaked database expensive.
- **Why a cookie and not localStorage?** Anything in localStorage can be read by any script on the page, so one XSS bug leaks every session. An `httpOnly` cookie is invisible to JavaScript, and the browser attaches it automatically.
- **CSRF and `SameSite=Lax`.** Cookies are sent automatically, so another site could try to make your browser call our API. `SameSite=Lax` stops the cookie being sent on cross-site POSTs. The app is also same-origin and the API only accepts JSON.
- **Stateless JWT vs revocation.** A JWT is valid until it expires, so how do you log someone out everywhere? Each token carries the user's `tokenVersion`, and `requireAuth` compares it with the database. Bumping the number revokes every outstanding token at once. Loading the user on each request also means a deleted account loses access instantly.
- **Pin the JWT algorithm.** Some libraries accept `alg: none` if you don't specify the allowed algorithms. `jwt.verify(…, { algorithms: ['HS256'] })` closes that hole, and a test sends an `alg: none` token to prove it's rejected.
- **Don't leak which accounts exist.** Login says "Incorrect email or password" for both cases, and always runs one bcrypt comparison, so response *timing* doesn't give it away either.
- **Fail fast on unsafe config.** A production server with a weak or missing secret would accept forged sessions. It's better to crash at startup with a clear message.

**How to verify:**
- `cd backend && npx vitest run tests/api/auth.api.test.ts` gives 18 passed.
- Live: `curl -c jar -X POST localhost:4000/api/auth/signup -H "Content-Type: application/json" -d '{"email":"you@example.com","password":"a-strong-pass"}'`, then `curl -b jar localhost:4000/api/auth/me`.

**Interview angle:**
- *"How did you implement authentication?"* Email and password with bcrypt (cost 12). Sessions are short JWTs in an httpOnly, SameSite=Lax, Secure cookie, so there's no token in localStorage. A `tokenVersion` claim lets me revoke all sessions (log out everywhere, password reset). Login responses are generic and constant-time, sign-up and login are rate-limited, and production refuses to start without a strong secret.

---

## 30. test(e2e): full end-to-end check of phases A and B, and a chat prompt fix it found

The rule from now on is **a real end-to-end test after every phase**: the browser, the live stack, and the **production build**, not just unit tests or curl.

**E2E results:**

| # | Check | Result |
|---|---|---|
| 1 | `npm test` and `npm run build` | ✅ 275/275, build ok |
| 2 | **Production build in Chrome** (Express serving the SPA with helmet's strict **Content-Security-Policy**) | ✅ Page, styles and scripts load, the dashboard shows live data, and a clean reload has no console errors. (One "cannot reach API" error came from a page load I interrupted by navigating again; a clean reload doesn't reproduce it.) |
| 3 | **Auth in a real browser** (the page's own `fetch`) | ✅ Signup 201. **`document.cookie` does not contain `piq_session`** (httpOnly works). `/me` 200 because the browser sends the cookie automatically. Logout, then `/me` 401. Wrong password 401 `INVALID_CREDENTIALS` with no cookie set. Login, then `/me` 200. |
| 4 | Regression in the production build | ✅ Chat what-if card. Adding a WIPRO holding through the form showed "added successfully" with a live price. Delete through the modal went back to 4 holdings with no console errors. |
| 5 | **Failover drill in the browser** (production build, `GROQ_API_KEY` invalid) | ✅ After a re-run (see the lesson below), the server log proves it: `Groq/qwen failed → served by fallback Gemini` for the summary, and `gpt-oss-120b failed → gpt-oss-20b failed → Gemini` for chat. Each broken Groq model was tried **once**, then skipped thanks to the auth-failure cooldown. |

**Bug found and fixed (prompt):** in the drill, Gemini read *"Show me ₹50,000 split equally between TCS and ITC"* as **adding to the user's existing portfolio**. Groq treated it as a **new** portfolio. The rule "add_to_current to add to their portfolio, else new" was too loose for a different model. It now says to use `add_to_current` **only** when the user says they're adding to their existing portfolio, and `new` for a budget or a portfolio described on its own.

| Question | Gemini (before) | Gemini (after) | Groq (after) |
|---|---|---|---|
| "Show me ₹50,000 split equally between TCS and ITC" | add_to_current ❌ | **new** ✅ | **new** ✅ |
| "What if I add 20 SUNPHARMA to my portfolio?" | n/a | add_to_current ✅ | add_to_current ✅ |
| "I want to build a portfolio with ₹1 lakh: 60% INFY, 40% HDFCBANK" | n/a | new ✅ | n/a |

**Lesson: my first failover drill was invalid.** The browser chat "worked", but the server log had no failover lines. Investigating showed **three** `node dist/server.js` processes running. My cleanup matched on the project folder path, and processes started as `node dist/server.js` (a relative path) didn't contain it. An earlier production server **with the valid Groq key** was still answering on port 4000. The fix:
- A cleanup script that kills by **listening port** *and* by command line.
- Each drill now first confirms there is **exactly one** listener on the port and one server process.
- Each result is **proven from the server's log**, not inferred from the UI.

**Concepts:**
- **A passing UI test can be a false positive.** If the system under test isn't the one you think, everything "works". Verify your test setup (which process, which config) and look for positive evidence, such as the fallback log line.
- **Test the production build, not just dev.** Helmet's CSP only applies when Express serves the SPA, which is production. Dev (Vite) would never have shown a CSP problem.
- **Prompts are model-specific contracts.** An instruction one model reads correctly can be ambiguous to another. With failover across vendors, the prompt must be explicit enough for **every** model in the chain, and drills should run the same questions through each.

---

## 31. feat(multi-user): every data route is per-user and requires a session (phase C)

**What changed:**
- `routes/index.ts`: after `/health` and `/auth`, a single `router.use(requireAuth)` protects **everything registered below it**: holdings, targets, analysis, digests and chat. Anonymous requests get `401 UNAUTHENTICATED`, and so do unknown `/api` routes, which only 404 for a logged-in user.
- New `currentUserId(req)` in `middleware/auth.ts`. Every controller reads the user from the **session**, not from a startup constant. The `userId` dependency is gone from the holdings, targets, analysis and digest controllers and from `ChatService`.
- `analysisController`: the price fetcher is now created **per request**, because it writes refreshed prices back to *that user's* holdings.
- `ChatService.reply(userId, history)`: the chat tools get `userId` from the server. The model's tool arguments can't choose whose data is read.
- `server.ts`: the weekly digest cron still runs for the legacy `default-user` until the multi-user digest (phase F) replaces it.
- Tests: `signedInAgent(app, email)` is a supertest **agent** that signs up and keeps the cookie, like a real browser. All API tests now run as a logged-in user. New `isolation.api.test.ts` (21 tests) covers:
  - anonymous → 401 on every route, including a future one
  - Bob can't list, delete or overwrite Alice's holdings or targets
  - a `userId` in the body is ignored
  - analysis and digests are per user
  - each chat is grounded in its own portfolio
  - a tool call that smuggles Alice's id still analyses **Bob's** holdings

**Why:** Phase B added identity. This phase makes data **private**. Before, every request read the single `default-user` portfolio.

**E2E results** (production build served by Express, real local MongoDB, live Yahoo prices, live Groq):

| # | Check | Result |
|---|---|---|
| 1 | `npm test`, both builds | ✅ 296/296 (275 + 21 isolation), backend and frontend build |
| 2 | Mutation check: remove `router.use(requireAuth)` | ✅ The isolation suite fails (21/21), so the tests really depend on it. `currentUserId` is a second layer that 401s on its own. |
| 3 | Anonymous, live (curl) | ✅ holdings, targets, analysis, digests, chat and an unknown route all return 401. `/api/health` and the SPA (`/`) return 200. |
| 4 | Logged out in Chrome | ✅ The dashboard shows "Please log in". The old `default-user` portfolio is **no longer visible to anyone**. |
| 5 | Alice in Chrome (page `fetch` sign-up, then reload) | ✅ The real dashboard renders **her** 2 holdings, her targets and the live AI summary. `document.cookie` has no `piq_session`. |
| 6 | Bob attacks | ✅ `DELETE /holdings/TCS` (Alice's) returns 404. A body with `userId: <alice's id>` is saved under **Bob**. Bob sees 0 targets and 0 digests. |
| 7 | Bob's chat in the **widget** (live Groq) | ✅ "You hold HDFCBANK and ITC…". The what-if "add 5 TCS to my portfolio" is built on **Bob's** holdings. Alice's stocks are never mentioned. |
| 8 | Alice again | ✅ Her holdings are untouched. Her chat lists only INFY and TCS. |
| 9 | UI regression as Alice | ✅ Adding WIPRO through the form and deleting it through the modal both work, with no console errors. |
| 10 | Cleanup | ✅ Test accounts and their data are deleted. `default-user` data is unchanged (4 holdings, 5 targets, 2 digests), ready for the phase H migration. |

**Not tested yet, by design:**
- There is no login page until phase G, so sign-up and login were done through the page's own `fetch`. A real user can't log in from the UI yet. **Don't deploy this branch before phase G.**
- The digest cron is still single-user (phase F).

**Observed (pre-existing, not caused by this change):** one AI summary was replaced by the rule-based fallback because the model wrote the word "hold" (as in "you hold…"), which is on the banned-advice list. The guardrail is working as designed, but it's a false-positive source to look at alongside the summary cache in phase E.

**Concepts:**
- **Secure by default.** Put the auth middleware *before* the routes rather than on each route. A route someone adds next month is protected automatically, and forgetting is the common bug.
- **IDOR (Insecure Direct Object Reference).** This is the classic multi-tenant bug: `DELETE /holdings/TCS` must mean *my* TCS. Every query is filtered by the session's user id, and the client never supplies it. A 404 (not 403) for someone else's object also avoids confirming it exists.
- **Never trust ids from the client, or from the LLM.** Tool arguments are model output, and a prompt injection could make the model write any id. Tools get identity from the server context, the same way controllers do.
- **Mutation testing, by hand.** Break the thing a test claims to check and make sure the test goes red. A suite that passes on its first run proves nothing until you've seen it fail.

**How to verify:**
- `cd backend && npx vitest run tests/api/isolation.api.test.ts` gives 21 passed.
- Live: `curl -i localhost:4000/api/holdings` gives 401. Sign up with a cookie jar (see entry 29) and the same call gives 200 with only your holdings.

**Interview angle:**
- *"How do you keep tenants' data separate?"* The user id comes only from the verified session, never from the URL, body or LLM tool arguments. Every repository query is keyed by it, backed by `{userId, …}` unique indexes. Auth is applied router-wide so new routes are protected by default. Isolation tests have two users attack each other's data, including a prompt-injected tool call, and I mutation-checked that the tests fail without the auth middleware.

---

## 32. feat(auth): email verification and password reset, sent with Resend (phase D)

**What changed:**
- `services/email/emailService.ts` is one small `EmailService` interface with two implementations:
  - **`ResendEmailService`**: a plain `fetch` POST to `https://api.resend.com/emails` with a Bearer key, a 10 s timeout, and errors that carry Resend's reason but never the key.
  - **`ConsoleEmailService`**: for development. It prints the email and its link in the server log.
- `createEmailService()` and `resolveAppBaseUrl()` **fail fast in production** without `RESEND_API_KEY`, `EMAIL_FROM` and an `https://` `APP_BASE_URL`.
- `services/email/templates.ts`: verification and reset emails as text plus simple HTML. The link is HTML-escaped.
- `services/auth/oneTimeToken.ts`: 32 random bytes (43 base64url characters). Only the SHA-256 is stored. Verification links last 24 h, reset links 1 h, and each kind of email is limited to one a minute per account.
- `userRepository`: `consumeEmailVerifyToken` and `consumePasswordResetToken` are **single atomic `findOneAndUpdate`s**, so "check the token and use it" happen together. A reset also `$inc`s `tokenVersion` and marks the email verified.
- New endpoints:
  - `POST /api/auth/verify-email`
  - `/resend-verification` (needs a session)
  - `/forgot-password` (always the same 200; the email is sent in the background)
  - `/reset-password` (signs out every other session and logs in this browser)
- Sign-up now sends the verification email. It still succeeds if the email fails.
- **Bug found by the E2E:** the shared rate limiter said "Too many **chat messages**" on the login and sign-up routes. The text was hard-coded since phase B, and the tests only checked the 429 status. The limiter now takes a `what` option, and a test asserts the auth message.
- New env vars: `RESEND_API_KEY`, `EMAIL_FROM`, `APP_BASE_URL` (in `.env.example`).

**Why:** Public users need to prove they own their email address, so the shared AI quota can't be burned by throwaway sign-ups (phase E). They also need a way back in when they forget their password.

**E2E results** (production build served by Express, real MongoDB, console email service, links pointing at `http://localhost:4000`):

| # | Check | Result |
|---|---|---|
| 1 | `npm test`, build | ✅ 326/326 (296 + 30 new). Mutation-checked by breaking three things in turn: no `tokenVersion` bump on reset, no expiry check, no email cooldown. Each was caught by exactly the test meant for it. |
| 2 | Production fail-fast | ✅ `NODE_ENV=production` without Resend gives "RESEND_API_KEY must be set". An `http://` `APP_BASE_URL` gives "must be … https://". Both stop **before** connecting to the database. |
| 3 | Sign-up in Chrome | ✅ 201, `emailVerified: false`, and the email with its link appears in the server log. Resend straight away gives 429 (cooldown). |
| 4 | **Opened the emailed link in Chrome** | ✅ The SPA is served for `/verify-email?token=…` with `Referrer-Policy: no-referrer`. POSTing the token from the page gives 200 and `/me` shows verified. **Reusing the link** gives 400 `INVALID_TOKEN`. Resend now says `alreadyVerified`. |
| 5 | Forgot password | ✅ Identical 200 body for a real and an unknown email, with similar times (4–12 ms). **Exactly one** email, to the real account, even after repeated requests. |
| 6 | **Reset from the emailed link** | ✅ A second "device" (curl) was logged in first. In Chrome, a weak password was rejected **without using up the link**, then the strong one was accepted and the browser was logged in. The **phone session then got 401**, the old password 401, and the new password 200. Reusing the link gives 400. |
| 7 | Rate-limit message (after the fix) | ✅ "Too many account requests (sign-in, sign-up, password and email links). Please wait 52 seconds…" |
| 8 | Cleanup | ✅ The test account was deleted. `default-user` data is unchanged (4 holdings, 5 targets, 2 digests). |

**Not tested yet:**
- **Real delivery through Resend.** That needs your Resend API key, and a verified domain for addresses other than your own. The HTTP client is unit-tested against Resend's documented API, including its 403 "domain is not verified" error.
- **The verify and reset pages.** They're built in phase G. Here the page's own `fetch` did what those pages will do.

**Concepts:**
- **Store token hashes, not tokens.** It's the same idea as passwords. If the database leaks, the attacker can't use pending links. A fast SHA-256 is fine because the token has 256 random bits, so it can't be guessed. Passwords are low-entropy, which is why they need slow bcrypt.
- **Atomic check-and-use.** "Find the token, then update the user" as two steps lets two concurrent clicks both succeed (TOCTOU, time-of-check to time-of-use). A single `findOneAndUpdate` with the condition in the filter makes the database do both at once.
- **Account enumeration.** `forgot-password` must not reveal whether an email has an account, neither in the **body** (always the same message) nor in the **timing** (the email is sent in the background, so a real account doesn't make the response slower).
- **A reset must revoke sessions.** If someone stole your session, resetting your password should kick them out. Bumping `tokenVersion` does that.
- **Fail fast on missing production config.** A production server without email would let users sign up and then never verify, which is a silent, confusing failure. Crashing at boot with a clear message is better.
- **Assert on messages too, not just status codes.** The "chat messages" text slipped through because every test checked only `429`.

**How to verify:**
- `cd backend && npx vitest run tests/api/authEmail.api.test.ts tests/services/emailService.test.ts` gives 30 passed.
- Live without Resend: start the API, sign up, copy the `verify-email?token=` link from the server log, then `curl -X POST localhost:4000/api/auth/verify-email -H "Content-Type: application/json" -d '{"token":"<token>"}'`.

**Interview angle:**
- *"How do your password reset links work?"* A random 256-bit token is emailed, and only its SHA-256 is stored. It lasts an hour and works once, consumed in one atomic update that also changes the password and bumps a session version, so every existing session is logged out. The forgot-password response is identical and equally fast whether or not the account exists, and emails are rate-limited per account and per IP.

---

## 33. feat(quota): protect the shared AI quota (verified-only chat, per-user limits, summary cache) (phase E)

**What changed:**
- **Chat needs a verified email.** `requireVerified` sits on `POST /api/chat`. Unverified users get 403 `EMAIL_NOT_VERIFIED` and the model isn't called.
- **The per-minute chat limit is per user** (`byUserOrIp` key in `createRateLimiter`). Rotating IP addresses doesn't get around it, and people sharing one IP (an office or college network) don't block each other.
- **Daily allowance:** `ChatQuota` with `CHAT_DAILY_LIMIT`, default 30 per user per IST day.
  - It's stored in a `usage` collection `{userId, day, chatCount, expireAt}` with a **TTL index**, so old days delete themselves.
  - It increments **atomically** before calling the model, and over the limit it gives the count back and refuses with 429 `DAILY_LIMIT_REACHED` and `Retry-After` (seconds to midnight IST).
  - Invalid requests don't count, and a turn the AI couldn't answer (`source: 'fallback'`) is **refunded**.
  - The reply now includes `quota: {limit, remaining, resetsAt}`.
- **Summary cache:** a `SummaryExplainer` interface, implemented by `LLMService` and the new `CachedSummaryService`. The engine depends on the interface, so its maths is unchanged.
  - The cache key is a **fingerprint of holdings (symbol, quantity, average price) and targets**. Prices are left out, because they change every few seconds.
  - Editing anything changes the fingerprint, so the cache **invalidates itself**, with no "remember to clear the cache" code in the controllers.
  - Entries live 30 minutes (`SUMMARY_CACHE_TTL_MINUTES`) in a `summaries` collection with a TTL index.
  - Only real AI answers are cached, never fallbacks.
  - Concurrent misses for one user **share one LLM call**.
  - A broken cache store falls through to the model.
  - The analysis response has `aiSummaryGeneratedAt`, and the dashboard shows "Written at 10:29".
- **The "hold" false alarm, fixed at the source.** The validator banned *buy, sell, hold, accumulate, rebalance, recommend*, but the prompt only told the model about *buy, sell, should invest, recommend*. Now `SUMMARY_BANNED_TERMS` and `SUMMARY_BANNED_WORDS` live in `llmValidator.ts`, and the prompt is **built from that list**, so they can't drift apart. The validator stays exactly as strict.
- **Frontend:** the chat shows the server's own message for 403, 429 and daily-limit errors, plus "N AI questions left today" (amber at 3 or fewer). The summary card shows when the AI text was written.

**Why:** Every user shares the same Groq and Gemini quotas (about 8k tokens a minute and 1,000 requests a day per model on the free tiers). Without limits, one user or one script could make the assistant unusable for everyone. Before the cache, every dashboard load also cost one LLM call.

**E2E results** (production build served by Express, real MongoDB, live Yahoo prices, live Groq, `CHAT_DAILY_LIMIT=3`):

| # | Check | Result |
|---|---|---|
| 1 | `npm test`, both builds | ✅ 356/356 (326 + 30 new). Mutation-checked with **six** deliberate bugs: no `requireVerified`, no refund, prices in the fingerprint, caching fallbacks, no in-flight sharing, limit by IP again. **Each was caught by its own test.** |
| 2 | Summary cache, live | ✅ Three dashboard loads took **1,283 ms, then 138 ms and 53 ms**, with the same `aiSummaryGeneratedAt`. The total value still moved with live prices (₹60,422 to ₹60,414). |
| 3 | Edit a holding | ✅ The next load wrote a new summary (a new `generatedAt`). |
| 4 | Unverified user in the **chat widget** | ✅ It shows "Please verify your email address to use this feature." (403), not a generic error. |
| 5 | Verify through the emailed link, then chat | ✅ Real answers. The footer counts down "2 AI questions left today", then 1, then 0. **The fourth question** shows "You've used all 3 AI questions for today. They reset at midnight (IST). Your dashboard still works as usual." |
| 6 | Database | ✅ `usage` has `chatCount: 3` (the refused turn wasn't counted) and `expireAt` the next IST midnight plus a day. `summaries` has one entry per user. **Both TTL indexes exist live.** |
| 7 | "hold" false alarm (Groq Qwen, 3 portfolio shapes × 3 runs each) | Old prompt: **1/9** rejected for `"hold"`, the Phase C failure reproduced. New prompt: **0/9**, plus 0/9 earlier through the full failover chain. That's consistent with the fix, though too small a sample to prove a rate. |
| 8 | Console and server log | ✅ No console errors, no provider failures. |
| 9 | Cleanup | ✅ The test account and its usage and summary entries were deleted. `default-user` data is unchanged. |

**Trade-off to know about:** for up to 30 minutes the summary *text* can quote a slightly older value (the cached ₹60,422) than the live card next to it (₹60,419.50). That's why the card says when the text was written.

**Concepts:**
- **Quotas protect a shared resource.** Rate limits (per minute) smooth bursts, and quotas (per day) cap total use. Key them on the identity that's hard to fake: the account, not the IP.
- **Check-then-act races.** "Read the count, check it, then increment" lets 40 parallel requests all see 29. `$inc` in one `findOneAndUpdate` is atomic, and a test fires 40 requests at a limit of 30 and gets exactly 30.
- **TTL indexes.** MongoDB deletes documents after a date field passes, so there's no cleanup cron.
- **Cache keys that invalidate themselves.** Key on a hash of the *inputs* the output depends on. When an input changes, the key changes and the old entry is never read again. Deciding what to leave out of the key is the real design decision here (prices).
- **Request coalescing.** Two simultaneous misses for the same key share one promise instead of two LLM calls. This is the "thundering herd" problem in miniature.
- **Keep the rule and the instruction in one place.** The prompt and the validator now share the same list, so the model is told about every word that would get its answer rejected.

**How to verify:**
- `cd backend && npx vitest run tests/api/quota.api.test.ts tests/services/chatQuota.test.ts tests/services/cachedSummaryService.test.ts` gives 30 passed.
- Live: load the dashboard twice and compare `aiSummaryGeneratedAt` from `GET /api/analysis`. Set `CHAT_DAILY_LIMIT=2` to see the limit quickly.

**Interview angle:**
- *"How do you stop one user exhausting a shared LLM quota?"* Chat is limited to verified accounts. There's a per-user per-minute limit, keyed on the account rather than the IP, and an atomic per-user daily quota in MongoDB with a TTL index, refunded when the AI fails. Dashboard summaries are cached per user with a key that's a hash of their holdings and targets, so it invalidates itself on edits and ignores price ticks. Concurrent misses are coalesced, and behind all that sits the Groq→Gemini failover chain.

---

## 34. feat(accounts): weekly digest for every user, and account deletion (phase F)

**What changed:**
- `runDigestForAllUsers()` runs the digest for every **verified account with holdings**, using `mapWithConcurrency` at 2. It catches errors **per user**, so one failure is logged and counted while the others still get their digest, and it returns `{users, saved, skipped, failed}`. The cron job and `npm run digest` both use it. The legacy `default-user` is no longer included (phase H moves its data to the owner's account).
- `AccountDataRepository`:
  - `listDigestUserIds()` returns the users who have holdings **and** a verified email.
  - `deleteAccount(userId)` deletes from every collection in `USER_DATA_MODELS` (holdings, targets, digests, usage, summaries), then the user record **last**. If something fails midway, the user is still signed in and can retry, and deletion is idempotent.
- `DELETE /api/auth/me { password }`: the password is asked again, so a stolen session alone can't destroy the account. A wrong password gets **403** `INVALID_PASSWORD` rather than 401, so the app doesn't treat it as "logged out". It's rate-limited, clears the cookie, and returns the per-collection counts.
- **Guard test:** it lists every registered Mongoose model with a `userId` field and checks that account deletion covers exactly that set. A per-user collection added later can't be forgotten.

**Why:** The digest has to serve every user, not one hard-coded id. Users also need to be able to remove their data. That's a basic privacy expectation, and the privacy page (phase G) promises it.

**Verification:**
- `npm test` gives 365/365 (9 new). Mutation-checked with three bugs: forgetting the `usage` collection (the deletion test **and** the guard test failed), letting one user's failure abort the run, and skipping the password check. Each was caught.
- **Live** (real MongoDB, Yahoo prices and Groq):
  - Two accounts were verified through the **real emailed links**, then each added a holding.
  - `npm run digest` gave `2 users, 2 saved, 0 failed`, each with an AI summary, and `default-user` wasn't included.
  - `DELETE /api/auth/me` with a wrong password gave 403. With the right one it gave 200 and `{holdings:1, digests:1, summaries:1, user:1, …}`, and the old session then got 401.
  - The other user's holdings, digest and summary were intact.
  - Afterwards, only `default-user` data remained.

**Concepts:**
- **Failure isolation in batch jobs.** Wrap each unit of work, not the whole loop. One bad record shouldn't cost everyone else their result, and the report makes partial failure visible.
- **Bounded concurrency.** It's fast enough, and it doesn't burst a shared LLM quota or price API.
- **Order of destructive steps.** Delete dependent data first and the identity last, so a partial failure leaves a state the user can retry from.
- **Re-authentication for dangerous actions.** Changing a password or deleting an account asks for the password again, even with a valid session.
- **Tests that guard the future.** The model-coverage test isn't about today's code. It fails the day someone adds a per-user collection and forgets to delete it.

**Interview angle:**
- *"How does account deletion work?"* The user re-enters their password, and the endpoint is rate-limited. Then every per-user collection is deleted and the user record last, so a partial failure is retryable. A test checks the deletion list against every Mongoose model that has a `userId`, so new collections can't be missed.

---

## 35. feat(frontend): accounts in the UI, with routing, auth pages and an account menu (phase G)

**What changed:**
- **`react-router-dom`**. `App.tsx` is now the router: `/` (protected dashboard), `/login`, `/signup`, `/verify-email`, `/forgot-password`, `/reset-password`, `/privacy` and `/terms`. The old `App` became `pages/DashboardPage.tsx`, keyed by user id so switching accounts starts clean.
- **`AuthContext`** loads `/api/auth/me` on start and exposes `login`, `signup`, `logout`, `logoutEverywhere` and `deleteAccount`. `RequireAuth` sends logged-out visitors to `/login?next=…`, and `GuestOnly` keeps logged-in users off the login and sign-up pages. `next` only accepts same-site paths, so it can't be used as an open redirect.
- **API client:** `credentials: 'include'` and a global **401 hook**. Any data request that returns 401 (expired session, logged out on another device, account deleted) logs the UI out and shows the login page. `/auth/*` is excluded, because a wrong password isn't a logout.
- **Pages:** log in, sign up (10-character hint, Terms and Privacy notice), verify email (runs once: a ref guards against React StrictMode's double effect, since the token works only once), forgot password (always the generic message), reset password (passwords must match; afterwards the user is logged in), and Privacy and Terms.
  - The Privacy page names every processor (Groq, Google Gemini and its free-tier data use, Yahoo, Resend) and explains deletion.
  - The Terms page says "not investment advice, not a SEBI-registered adviser".
- **Dashboard:**
  - An **account menu** with the email and its verified status, plus "Log out", "Log out on all devices", and "Delete account…" (a password dialog).
  - A **verify-email banner** with "Resend link" and "I've confirmed it".
  - The **chat is locked** with an explanation until the email is verified.
  - Privacy and Terms links in the footer.

**E2E in Chrome** (production build served by Express, real MongoDB, live Groq, everything clicked through the real UI):
1. Opening `/` logged out redirected to `/login?next=/`.
2. **Sign up** through the form opened the empty dashboard with the banner and the account menu.
3. Adding TCS through the form gave a live price and an AI summary. The chat was locked with an explanation.
4. Opening the **emailed verify link** said "Your email is confirmed". On the dashboard the banner was gone and the chat answered ("You own 10 shares of TCS…", "29 AI questions left today").
5. **Log out** from the menu went to the login page. **Forgot password** gave the generic message.
6. The **emailed reset link** rejected a mismatched pair client-side, then accepted the new password and logged the user into the dashboard with their data intact.
7. **Revoked elsewhere:** `logout-all` was called behind the UI's back, then Refresh sent the app back to the login page through the 401 hook.
8. Login with the **old** password gave "Incorrect email or password". The new password worked.
9. **Delete account** with a wrong password showed "Incorrect password. Your account was not deleted." and the user stayed logged in. The right password returned the app to login. In the database the user and all their data were gone, and `default-user` was intact.
10. No console errors. The Privacy page rendered.

**Bugs found and fixed during the E2E:**
- **The delete-account dialog was trapped inside the header.** The header uses `backdrop-blur`, and an element with a `backdrop-filter` becomes the **containing block for `position: fixed` descendants**, so the "full-screen" overlay rendered clipped inside the header. Fixed by rendering the dialog through a React **portal** into `document.body`.
- The chat's suggestion chips could still be clicked while the chat was locked. `send()` now does nothing when locked.

**Not automated:** the frontend has no unit-test framework. The UI was verified by the E2E above, and every behaviour it relies on is covered by the backend API tests.

**Concepts:**
- **Route guards** (`RequireAuth`, `GuestOnly`) and a "checking session" state (`user === undefined`). Without that state, a logged-in user's refresh would flash the login page.
- **Central 401 handling.** One hook in the API client handles a session that ends for any reason, so no per-page code is needed.
- **Open redirects.** A `?next=` parameter must only accept local paths, or attackers can bounce users from your login page to a phishing site.
- **The CSS containing-block trap.** `transform`, `filter` and `backdrop-filter` on an ancestor change what `position: fixed` is relative to. Portals avoid it.

---

## 36. feat(migrate): move the single-user data into the owner's account (phase H)

**What changed:** `src/scripts/assignDefaultUser.ts` (`npm run migrate:assign-default -- --email you@example.com [--dry-run]`) moves every `default-user` holding, target and digest to an existing account.
- **Idempotent.** Moved data is no longer under `default-user`, so a second run moves nothing.
- **It never overwrites the account's own data.**
  - A holding the account already has stays behind and is reported as a conflict.
  - Targets move only if the account has none, because merging two partial sets could exceed 100%.
- `--dry-run` reports without changing anything.
- An unknown email fails with "Sign up in the app first".
- The logic is an exported function (`assignDefaultUserData`) with a thin CLI wrapper, so it's tested directly on in-memory Mongo (5 tests).

**Why:** Before accounts existed, the owner's real portfolio was stored under the constant `default-user`, which nobody can log in as any more.

**Verification:**
- `npm test` gives 370/370.
- **Live dry run** against the real local database, with a throwaway account: it reported `holdings 4, targets 5, digests 2` (exactly the legacy data) and changed nothing. Running it without `--email` prints the usage. The throwaway account was deleted.
- The real migration is for the owner to run once, after signing up.

**Concepts:**
- **Data migrations should be idempotent, conservative and previewable.** It should be safe to re-run, it shouldn't destroy what's already there, and it needs a dry run.
- **Separate logic from the CLI.** `if (require.main === module)` runs `main()` only when executed as a script, so tests can import the function.

---

## 37. docs: deployment guide, ADRs and README for the multi-user app (phase I)

**What changed:**
- `docs/DEPLOY.md` is rewritten for public users:
  - what you need (a domain for Resend, an always-on Render instance, Atlas, the keys)
  - Resend domain verification
  - every production env var, marking the ones that **stop the server from starting** if missing
  - a **first-deploy checklist**, including the one-time `migrate:assign-default`
  - notes on the shared AI capacity, Gemini's free-tier data use, single-instance cron, and backups
- `docs/decisions.md`: **ADR-14** (own JWT-in-cookie auth, and why not a hosted provider) and **ADR-15** (failover chain, per-user limits, summary cache).
- `README.md` is rewritten: multi-user features, a quick start where you "create an account; the verify link is printed in the API terminal", the new config, an architecture diagram with auth and the quota layers, an API table with the auth column, and **370 tests in 28 files**.
- `docs/architecture.md` (accounts and shared-AI sections), `docs/database.md` (`users`, `usage`, `summaries`, account deletion), `docs/STUDY_GUIDE.md` (multi-user Q&A, an updated resume bullet and counts), and `AGENTS.md` (the per-user data rule; multi-user is now in scope).

**Why:** The code is ready for public users. The docs now say how to run it safely, and why it's built this way.

**Interview angle:** *"Walk me through deploying it."* One Node service on an always-on instance plus Atlas. Resend needs a verified domain. Production refuses to boot without a strong JWT secret, Resend, or an https base URL. After the first deploy: sign up, verify, run the one-time migration, then check isolation with a second account.

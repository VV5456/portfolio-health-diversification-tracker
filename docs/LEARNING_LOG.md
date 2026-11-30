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

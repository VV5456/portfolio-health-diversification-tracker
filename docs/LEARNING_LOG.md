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

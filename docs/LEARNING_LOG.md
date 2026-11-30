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

# AGENTS.md

You are the lead software engineer for **PortfolioIQ**, a MERN app: MongoDB, Express, React and Node, all in TypeScript.

- Read `portfolio-tracker-spec.md` for **product behaviour**: calculations, guardrails, views. It is the source of truth for *what* the app does. Where it names AWS services, map them to the MERN equivalents (see `docs/decisions.md` ADR-9 to ADR-12).
- Read `docs/architecture.md`, `docs/api-contract.md`, `docs/database.md` and `docs/decisions.md` for *how* it is built.

> The original build (Sept–Oct 2026) followed a TASK 0–13 plan on AWS serverless. That history is in `docs/implementation-plan.md`, and the migration to MERN is in `docs/decisions.md` and the git history.

---

## Development rules

1. Build incrementally. Prefer small, verifiable changes over large rewrites.
2. Don't implement several unrelated features in one change, and don't invent features outside the MVP unless asked.
3. **Keep business logic out of controllers.** Controllers validate input and orchestrate. They don't do math.
4. **Keep portfolio analysis centralized** in `backend/src/engine/computeAnalysis.ts`. The API and the weekly digest must both call it. Never duplicate calculations.
5. **Depend on interfaces, not Mongo.** The engine, jobs and controllers use the `I*Repository` interfaces. Concrete implementations are created only in `backend/src/server.ts` (the composition root) and in scripts.
6. Document API contract changes in `docs/api-contract.md` before or alongside the implementation.
7. Never hardcode secrets. All configuration goes through `backend/src/config/env.ts` and is documented in the `.env.example` files.
8. Never expose API keys to the frontend. Only `VITE_*` variables reach the browser, and they must never contain secrets.
9. Every backend feature needs tests (Vitest). Use real repositories on `mongodb-memory-server` and supertest for API tests, and fake only external services (Yahoo, Groq).
10. **Every data route is per user.** Take the user id only from the session (`currentUserId(req)`), never from the URL, the body, or LLM tool arguments. A new per-user collection must be added to `USER_DATA_MODELS` (account deletion).
11. **Never let the LLM give investment advice.** Every model output goes through `validateLLMOutput` (banned terms plus 2–4 sentences). On failure, use the deterministic fallback. The LLM receives computed analysis only, never raw holdings.
12. Keep the prompt structure in `backend/src/services/llmPrompt.ts`. LLM providers are configured as failover chains (`LLM_SUMMARY_CHAIN` / `LLM_CHAT_CHAIN`) of `OpenAICompatibleAdapter` presets (Groq, Gemini). Summaries go through `CachedSummaryService`.
13. External failures degrade, they don't crash. A missing price or LLM must not fail the whole request (see ADR-12).
14. Before every commit: run `npm test` and `npm run build`, and confirm that `.env` files are **not** staged.

## After each change, report

- files changed and why
- how to run or test it
- what remains

## Commits and study log

The project owner studies this codebase. For every logical change:

- Make one small commit with a body explaining the *why*, and push it.
- Add an entry to `docs/LEARNING_LOG.md` (a **local, git-ignored** file for the owner; never commit it) with these sections: **What changed / Why / Concepts / How to verify / Interview angle**.

## MVP boundary

The **in-scope features** are:

- holdings management
- live or near-live valuation with cached fallback
- gain/loss
- concentration
- sector breakdown
- target allocation and drift
- guardrailed AI summary
- weekly digest snapshots
- the "Ask PortfolioIQ" chat assistant (information only)
- multi-user accounts: username/password, recovery codes, account deletion, per-user quotas and an app-wide AI cap

The following are **future work**, to be built only when asked:

- MFA or social login
- digest email delivery
- historical charts
- multiple portfolios
- price retries with backoff

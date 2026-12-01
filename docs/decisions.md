# Architectural Decisions & Compliance Matrix

> **Nov 2026: the project moved from AWS serverless to MERN.** ADR-1, ADR-3 and ADR-8 are **superseded** by ADR-9 to ADR-12 (at the end of section 1). ADR-2, 4, 5, 6 and 7 still apply, with the storage and provider names updated. The compliance matrix in section 2 describes the original AWS design and is kept for history.

## 1. Summary of Architectural Decisions (ADRs)

### ADR-1: Application Stack & Runtime Selection
* **Status:** Superseded by ADR-9 (MERN)
* **Context:** Need a reliable, type-safe stack for backend Lambdas and a fast, responsive frontend UI with modern utility-first styling.
* **Decision:**
  * **Backend:** Node.js 20.x runtime with TypeScript. TypeScript guarantees type safety across domain models, API DTOs, calculation engine outputs, and DynamoDB items.
  * **Frontend:** React 18 + Vite with TypeScript and Tailwind CSS for styling.
  * **Infrastructure as Code:** AWS SAM (Serverless Application Model) for defining API Gateway, DynamoDB tables, Lambda functions, and EventBridge rules.
* **Impact:** Clean frontend styling system, consistent TypeScript interfaces across backend, and standard SAM serverless deployment workflow.

---

### ADR-2: Centralized Analysis Engine Decoupling
* **Status:** Specification Mandated
* **Context:** `portfolio-tracker-spec.md` Section 3.3 and `AGENTS.md` Task 5 dictate that the portfolio analysis calculation logic must be centralized and completely independent of Lambda handler execution contexts.
* **Decision:** Implement `computeAnalysis(userId)` in a pure TypeScript domain module (`backend/src/engine/computeAnalysis.ts`). Handlers for `GET /analysis` and EventBridge `scheduledAnalyzer` will import and invoke this exact function without duplicating math logic.
* **Impact:** 100% testable unit engine using deterministic mocked data without needing mock HTTP or Lambda context objects.

---

### ADR-3: Dual LLM Provider Architecture (Gemini Dev / Bedrock Production)
* **Status:** Superseded by ADR-10 (Groq only). The `LLMProvider` interface, validator and fallback described here are kept.
* **Context:** Development environment uses Google Gemini via `@google/genai` SDK (`gemini-2.5-flash`); AWS production environment uses Amazon Bedrock (`@aws-sdk/client-bedrock-runtime` via `ConverseCommand` targeting `anthropic.claude-3-haiku-20240307-v1:0`). Prompt structure and defensive validation must be identical across both environments.
* **Decision:** Implement an `LLMProvider` interface with `GeminiAdapter` (`backend/src/services/llm/geminiAdapter.ts`) and `BedrockAdapter` (`backend/src/services/llm/bedrockAdapter.ts`) selected via `LLM_PROVIDER=gemini|bedrock` environment variable. All LLM responses pass through defensive keyword validation (`llmValidator.ts`) and sentence count bounds checks (2–4 sentences), falling back to safe deterministic summary templates (`llmFallback.ts`) if validation fails or API errors occur.
* **Impact:** Zero code drift when transitioning from local Gemini prototyping to production Amazon Bedrock deployment. Absolute protection against non-compliant investment advice or unhandled model failures.

---

### ADR-4: Price Provider Isolation & Fallback Caching Strategy
* **Status:** Implemented Decision (TASK 6)
* **Context:** External free stock market data APIs (e.g. Yahoo Finance wrappers for Indian NSE/BSE equities) may experience transient failures, network latency, or rate limits.
* **Decision:** Encapsulate market data fetching within `MarketDataService` (`backend/src/services/marketDataService.ts`).
  * **Provider Selected:** Yahoo Finance v8 Chart API (`https://query1.finance.yahoo.com/v8/finance/chart/{symbol}`).
  * **Symbol Format:** Indian equities map to exchange symbols with `.NS` suffix (e.g., `TCS.NS`, `HDFCBANK.NS`, `RELIANCE.NS`). Tickers with existing exchange suffixes (e.g., `.BO`) are preserved as-is.
  * **Headers:** Requests set a standard `User-Agent` header to prevent HTTP 403 blocks.
  * **Cache & Fallback Behavior:** On API failure, retrieve `lastKnownPrice` and `lastFetchedAt` from the DynamoDB `Holdings` item, set `isCached = true`, and return cached valuation without throwing a server error. On success, return fresh price with `isCached = false` and update `lastKnownPrice` and `lastFetchedAt` in DynamoDB via `HoldingsRepository.updatePriceCache()`. If fetch fails and no cached price exists, throw a controlled `MarketDataError`.
* **Impact:** Dashboard remains 100% operational even during third-party price provider outages while isolating provider details from Lambda handlers and frontend clients.

---

### ADR-5: Defensive Keyword Checks on LLM Summary Generation
* **Status:** Specification Mandated
* **Context:** Legal compliance (SEBI regulatory boundary in India) requires that the application never provide investment advice, buy/sell recommendations, or price targets.
* **Decision:** All LLM outputs pass through `llmValidator.ts`. If any banned term (e.g. `buy`, `sell`, `should invest`, `recommend`, `price target`) is detected in the response string, the engine rejects the generated text and substitutes a safe, deterministic template sentence.
* **Impact:** Prevents any accidental hallucination or regulatory non-compliance during live usage.

---

### ADR-6: Static Sector Lookup Table Strategy
* **Status:** Specification Mandated
* **Context:** Classifying stock symbols into sectors requires sector metadata without adding external paid API dependencies.
* **Decision:** Maintain a bundled JSON mapping (~50 prominent Indian stock tickers mapped to sectors) in `backend/src/config/sector-mapping.json`. Unlisted tickers default to sector `"Other"`.
* **Impact:** Zero operational cost for sector classification during MVP evaluation.

---

### ADR-7: Single Partition Key `userId = "default-user"` for Single-Tenant MVP
* **Status:** Proposed Decision
* **Context:** The MVP targets single-user demonstration without requiring complex authentication setup (Cognito/Auth0) initially.
* **Decision:** Use `"default-user"` as the default partition key (`userId`) across DynamoDB tables while preserving full `userId` indexing in schema definitions.
* **Impact:** Simple local development and demonstration while retaining immediate readiness for multi-tenant auth upgrades in future versions.

---

### ADR-8: Database & AWS SAM Infrastructure Foundation (TASK 2)
* **Status:** Superseded by ADR-9 (MongoDB). The SAM template was removed from the repo, and the deployed stack is torn down separately (see `e2e-report.md`).
* **Context:** Infrastructure definition for DynamoDB database structures and serverless compute handlers required for MVP foundation.
* **Decision:**
  * Defined `PortfolioHoldings` table (PK: `userId`, SK: `stockSymbol`) with support for price caching (`lastKnownPrice`, `lastFetchedAt`) in `infra/template.yaml`.
  * Defined `PortfolioTargetAllocation` table (PK: `userId`, SK: `category`) in `infra/template.yaml`.
  * Excluded `SnapshotsTable` from `infra/template.yaml` to strictly enforce MVP scope boundaries (Snapshots infrastructure will be added if historical tracking is introduced post-MVP).
  * Wired API Gateway HTTP API and 7 serverless Lambda function scaffolding routes with least-privilege IAM policies (`DynamoDBReadPolicy`, `DynamoDBCrudPolicy`, Bedrock InvokeModel statement).
* **Impact:** Clean, minimal Infrastructure-as-Code (IaC) setup using AWS SAM adhering strictly to MVP boundary rules without unneeded resources.

---

### ADR-9: Migrate from AWS serverless to MERN (MongoDB, Express, React, Node)
* **Status:** Accepted (Nov 2026)
* **Context:** The AWS deployment kept billing while it was idle, and an E2E audit showed the Bedrock path had **never worked**: every summary was the fallback. The owner also wanted a stack they can explain end to end in interviews and run locally without a cloud account.
* **Decision:**
  * **Express 5** replaces API Gateway and the 7 Lambdas. Controllers are thin. `createApp(deps)` is kept separate from `server.ts`, which is the composition root.
  * **MongoDB 7 / Mongoose 8** replaces DynamoDB. Unique compound indexes `{userId, stockSymbol}` and `{userId, category}` reproduce the old partition and sort keys.
  * **Persistence sits behind interfaces** (`IHoldingsRepository`, `ITargetsRepository`, `IDigestRepository`), so the engine and controllers don't know about Mongo.
  * **React is unchanged** apart from fixes. It calls a relative `/api`: a Vite proxy forwards it in dev, and Express serves the SPA in production.
  * **Local dev:** Mongo runs in Docker Compose. **Production:** one Node web service plus MongoDB Atlas (see `DEPLOY.md`).
* **Consequences:**
  * Cost is $0 locally and on free tiers.
  * Express is a long-running process, unlike Lambda, which scales to zero. Cron runs in-process (see ADR-11).
  * The analysis engine, market-data service and LLM guardrail moved over unchanged, apart from bug fixes, and their tests carried over.

---

### ADR-10: Groq as the only LLM provider
* **Status:** Accepted (Nov 2026). Supersedes ADR-3.
* **Context:** Bedrock failed in production, and keeping two providers (Gemini for dev, Bedrock for prod) doubled the configuration and failure modes.
* **Decision:**
  * **One adapter.** `GroqAdapter implements LLMProvider` calls Groq's OpenAI-compatible `POST /openai/v1/chat/completions` using built-in `fetch`, with no SDK.
  * **Model.** The default is `qwen/qwen3.8-27b`, configurable through `GROQ_MODEL`. `llama-3.3-70b-versatile` had been retired by Groq.
  * **Request settings.** `temperature 0.2` and `max_completion_tokens 1024`. Reasoning is hidden (`reasoning_format: hidden` for Qwen, `reasoning_effort: low` for gpt-oss), and any `<think>` block is stripped.
  * **Errors.** These are typed as `LLMProviderError` with codes `NOT_CONFIGURED`, `TIMEOUT`, `NETWORK_ERROR`, `HTTP_ERROR` and `MALFORMED_RESPONSE`. The key never appears in error messages or logs.
  * **Visibility.** `LLMService.explain()` returns `source: 'llm' | 'fallback'` and a reason, and the API exposes `aiSummarySource`, so a silently broken provider (the Bedrock failure mode) is visible immediately.
* **Consequences:** It is free-tier friendly and fast. Swapping providers means writing one new adapter.

---

### ADR-11: Weekly digest with node-cron, stored in MongoDB
* **Status:** Accepted (Nov 2026). Replaces the EventBridge rule plus the analyzer Lambda, which was a stub.
* **Decision:**
  * `startDigestCron()` schedules `runDigest()` in the API process. The default is `0 9 * * 1` in `Asia/Kolkata`, with `noOverlap`. An invalid expression stops startup with a clear error.
  * `runDigest()` calls the **same** `computeAnalysis` as `GET /api/analysis` and saves a snapshot to `digests`, which `GET /api/digests` reads.
  * `npm run digest` runs one immediately.
  * Email delivery (the original SES/SNS idea) is out of scope. Snapshots can be emailed later.
* **Consequences:** With more than one API instance, the job would run once per instance. The fix would be a single worker, a DB lock or a platform cron job. That's acceptable for a single-instance app.

---

### ADR-12: Degrade per holding instead of failing the whole analysis
* **Status:** Accepted (Nov 2026). Amends ADR-4.
* **Context:** On AWS, one unknown ticker with no cached price made `GET /analysis` return 502 for the whole portfolio (audit #2).
* **Decision:**
  * **On save:** a *new* symbol is checked with Yahoo. A 404 gives 400 `UNKNOWN_SYMBOL`. If the provider is down, the holding is saved with `warnings`.
  * **On analysis:** prices resolve live, then cached, then unavailable, and this never throws. Unavailable holdings are flagged (`isPriceUnavailable`), listed in `unpricedSymbols`, and excluded from **both** value and cost basis, so the totals stay consistent.
  * **Pricing runs in parallel**, at most 6 at a time, through `mapWithConcurrency`. Unbounded bursts to Yahoo caused failures.
  * **Price-cache writes** use `updateOne` without upsert, so they can never create a ghost holding.
* **Consequences:** The dashboard always loads. The UI shows exactly what is missing and why.

---

### ADR-13: "Ask PortfolioIQ" chatbot: grounded tool calling, information only
* **Status:** Accepted (Nov 2026)
* **Context:** Users want to ask free-form questions about their portfolio, and to see the full picture of a portfolio they are *planning*, before investing. The product rule ("information, not advice") must still hold.
* **Decision:**
  * **`POST /api/chat`** is stateless: the browser sends the conversation and the server stores nothing. It is **read-only**, with no write tools.
  * **Grounding.**
    * The current portfolio is computed by `computeAnalysis()` and sent as context.
    * Hypotheticals go through the `analyze_portfolio_scenario` tool, which runs the **same engine** on in-memory repositories. `lookup_stock` checks symbols.
    * The model is told to use only numbers from the context or tools.
  * **Three layers against advice:**
    1. Prompt rules, including "not even conditionally".
    2. Grounded data.
    3. `validateChatReply()`, an advisory-*pattern* check. The dashboard's single-word check would block facts like "you hold 5 stocks". A blocked reply is replaced by a refusal that points to facts and what-ifs.
  * **Model: `openai/gpt-oss-120b` for chat** (`GROQ_CHAT_MODEL`). In live tests `qwen/qwen3.8-27b` mangled numeric tool-argument names (`amountInrR`, `rupees_number`), causing extra rounds and Groq `tool_use_failed` errors. gpt-oss produced clean arguments. The argument parser is also tolerant (prefix mapping, `"1,00,000"`), and `tool_use_failed` is retried once.
  * **Free-tier budget** (~8k tokens/min, every model):
    * a compact prompt (~1.2k tokens)
    * 500 output tokens
    * the last 10 messages only
    * at most 3 tool rounds
    * a `retry-after`-aware single retry
    * a per-IP rate limit (20/min)
  * **No streaming,** because each reply must pass the guardrail before the user sees it.
* **Consequences:** Answers cite real, current numbers, and what-ifs are exact (whole shares, leftover cash). Throughput is bounded by the Groq free tier, which allows a few questions per minute. A paid tier or caching would raise that.

---

### ADR-14: Multi-user accounts with our own JWT-in-cookie auth
* **Status:** Accepted (Nov 2026). Supersedes the single-user `default-user` model. **Its email parts (verification, emailed reset) are superseded by ADR-16.**
* **Context:** The app was going to real public users, who need private portfolios. The options were a hosted identity provider (Auth0, Clerk, Cognito) or our own email-and-password auth.
* **Decision:** Own auth.
  * **Passwords:** bcrypt at cost 12, from 10 characters up to the 72-byte bcrypt limit. Login always runs one bcrypt comparison, so timing doesn't reveal accounts.
  * **Sessions:** an HS256 JWT `{sub, v: tokenVersion}`, pinned algorithm, 7 days, in an **httpOnly, SameSite=Lax, Secure** cookie and never in localStorage. `requireAuth` loads the user on every request, so bumping `tokenVersion` (log out everywhere, password reset) or deleting the account takes effect immediately.
  * **Email ownership:** single-use 256-bit tokens, stored only as SHA-256, consumed atomically. Verification links last 24 h and reset links 1 h. Sent with Resend, or printed to the console in development.
  * **Data isolation:** `router.use(requireAuth)` protects every data route by default. The user id comes **only** from the session, never from the URL, the body, or LLM tool arguments.
  * **Abuse limits:** per-IP limits on account endpoints, one email of each kind per account per minute, and password re-entry to delete an account.
  * **Fail fast:** production refuses to start without a strong `JWT_SECRET`, Resend, and an https `APP_BASE_URL`.
* **Consequences:** No vendor lock-in or per-user cost, and every security property is visible and tested. We own password storage and its risks, so there's no MFA or social login yet; a provider would be the way to add those later. The per-minute limits are in memory, so a single instance is assumed.

---

### ADR-15: Protect the shared AI quota (failover chain, per-user limits, summary cache)
* **Status:** Accepted (Nov 2026). Extends ADR-10, since Groq is no longer the only provider. **The verified-email requirement for chat is replaced by the app-wide cap in ADR-16.**
* **Context:** Every user shares the same free-tier LLM quotas. Groq limits are per **account and model** (about 8k tokens a minute and 1,000 requests a day), so extra keys add no capacity. Without protection, one user or script could make the AI unusable for everyone, and every dashboard load cost an LLM call.
* **Decision:**
  * **Provider-agnostic adapter.** `OpenAICompatibleAdapter` with Groq and Gemini presets, behind a **`FailoverProvider`**. It tries the next provider on rate limits, timeouts, 5xx or auth errors, with cooldowns (`retry-after` for rate limits, 5 min for auth failures). The chains are configured by `LLM_SUMMARY_CHAIN` / `LLM_CHAT_CHAIN`.
  * **Chat limits.** Verified emails only. A per-**user** per-minute limit. An atomic per-user **daily allowance** in a TTL-indexed `usage` collection, refunded when the AI couldn't answer.
  * **Summary cache.** `CachedSummaryService` behind a `SummaryExplainer` interface.
    * The key is a hash of the user's holdings and targets, so it invalidates itself on edits and ignores price ticks.
    * Entries live 30 minutes. Only AI answers are cached, never fallbacks, and concurrent misses are coalesced.
  * The summary **prompt is generated from the validator's banned-word list**, so the model is told about every word that would get its answer rejected.
* **Consequences:** Capacity is roughly the sum of all models in the chain. Abuse is bounded per account. Dashboard loads mostly cost no LLM call. The summary text can be up to 30 minutes older than the live numbers, which is why the card says when it was written. Gemini's free tier may use prompts for training, and the Privacy page discloses that.

---

### ADR-16: Username accounts with recovery codes and an app-wide AI cap (no email)
* **Status:** Accepted (Dec 2026). Supersedes the email parts of ADR-14 and the verified-only chat in ADR-15.
* **Context:** The app is a portfolio project. Real email delivery needs a domain verified with a provider (Resend), which costs money and setup, and without it the verification and reset emails can't reach anyone. Email had been doing two jobs: **password recovery** and **spam protection** (chat was limited to verified emails, so mass-created accounts couldn't spend the shared AI quota).
* **Decision:** Sign up with a **username and password**, and collect no email.
  * **Recovery:** a one-time **recovery code**, shown once at sign-up (like 2FA backup codes).
    * 20 characters, ~99 bits, and only the SHA-256 is stored.
    * One atomic update checks the code, sets the new password, replaces the code and bumps `tokenVersion`.
    * A logged-in user can issue a new code by re-entering their password.
  * **Spam protection:** an **app-wide daily AI cap** (`GLOBAL_AI_DAILY_LIMIT`) covering chat turns and new dashboard summaries. It sits on top of the per-user minute limits, the per-user daily limits and the per-IP sign-up limit. It's the same atomic `$inc` counter as the per-user quota, under a reserved key. When it's reached, chat returns `AI_DAILY_CAP_REACHED` and summaries are rule-based until midnight IST; the numbers keep working.
* **Consequences:** There's no external email dependency, no domain, and no personal contact data stored, and sign-up takes seconds. If a user loses both the password and the code, the account can't be recovered. The worst case of abuse is that the AI pauses for everyone until midnight, not a provider bill or a ban. Email verification can come back later if the app gets real public users; that version is in the git history.

---

## 2. Specification Mandated vs. Proposed Decisions Matrix

| Topic | Specification Requirement | Proposed Implementation Detail |
|---|---|---|
| **Portfolio Math** | Must calculate valuation, gain/loss, weights, sector breakdown, top 1 & top 3 concentration, target drift | Implemented in `backend/src/engine/computeAnalysis.ts` as pure functions with zero side effects |
| **Data Models** | `Holdings` table (PK: `userId`, SK: `stockSymbol`), `TargetAllocation` table (PK: `userId`, SK: `category`) | Node.js `@aws-sdk/client-dynamodb` and `@aws-sdk/lib-dynamodb` v3 document client |
| **Price Integration** | Fetch live/near-live prices for Indian stocks, fallback to `lastKnownPrice` | Isolated in `marketDataService.ts` with Yahoo Finance wrapper & DynamoDB fallback |
| **LLM Guardrails** | Factual description only, 2-4 sentences, no buy/sell advice, banned term check | `llmValidator.ts` regex/keyword scanning with fallback template |
| **Frontend UI** | Entry forms for holdings & targets, dashboard displaying metrics & AI summary | React 18 + Vite SPA hosted on S3 / Amplify |
| **Backend Runtime** | AWS Lambda functions behind API Gateway | Node.js 20.x runtime with TypeScript |
| **Infrastructure** | Serverless AWS architecture | AWS SAM (`template.yaml`) for local invocation and deployment |

# E2E Audit Report: AWS version (before MERN migration)

**Date:** 2026-11-30
**Target:** live deployment `https://5gv00gm0g4.execute-api.ap-south-1.amazonaws.com/Prod` (SAM stack `portfolio-tracker-stack`, ap-south-1). The local frontend (`vite`, port 3000) was pointed at that API.
**Method:**
1. Backend unit tests.
2. Frontend production build.
3. A scripted smoke test of all 6 endpoints using Node `fetch`.
4. A manual browser run in Chrome: add, edit and delete a holding; an unknown ticker; targets over 100%.
5. A code review of the paths behind each failure.

## Baseline

| Check | Result |
|---|---|
| `backend: npx vitest run` | ✅ 88/88 tests pass across **11** test files. The README and resume say 10. |
| `frontend: npm run build` | ✅ Builds. Output is 205 kB JS / 29 kB CSS. |
| GET /holdings, GET /targets | ✅ 200, about 1.1 s on a cold start |
| GET /analysis | ✅ 200, **about 3.5 s**. Yahoo prices are fetched one after another. |
| POST /holdings validation (empty symbol, negative qty, non-JSON) | ✅ 400 with field-level `details` |
| POST /targets with targetPercent 150 | ✅ 400 |
| DELETE /holdings/DOESNOTEXIST | ✅ 404 |
| Add, edit and delete a holding in the UI | ✅ Works. The dashboard recalculates and the delete modal is a custom component, not `confirm()`. |
| Cached-price write-back | ✅ `lastKnownPrice` / `lastFetchedAt` update after each analysis |

## Findings

Severity: 🔴 high (a feature is broken or the data is wrong), 🟠 medium (wrong behaviour in an edge case), 🟡 low (cosmetic or cleanup).

| # | Sev | Finding | Evidence | Resolution in migration |
|---|---|---|---|---|
| 1 | 🔴 | **The LLM explanation has never worked in production.** Every `aiSummary` is the rule-based fallback template. | GET /analysis returned "Your portfolio has a total valuation of ₹53,970 with an overall gain/loss of 31.63%. Concentration risk is evaluated as high…", which is exactly `generateFallbackSummary()`. The Bedrock call is failing, and the error is caught silently in `LLMService.generateExplanation`. Root cause: see the CloudWatch section. | Replace Bedrock/Gemini with **Groq**. Add a log line that says which path produced the summary (`llm` or `fallback`). |
| 2 | 🔴 | **One unknown ticker breaks the whole dashboard.** POST /holdings accepts any symbol. With no price and no cache, GET /analysis then returns **502 for the entire portfolio** until that holding is deleted. | Smoke test: POST `ZZSMOKE`, then GET /analysis returned 502 `PRICE_UNAVAILABLE`. The UI showed "Portfolio Analysis Unavailable". | (a) Check the symbol against Yahoo **when it is saved**, and return a 400 `UNKNOWN_SYMBOL` if it doesn't resolve. (b) If a price later becomes unavailable, `computeAnalysis` leaves that one holding out of the totals and flags it as `priceUnavailable`, instead of failing the whole response. |
| 3 | 🟠 | **The UI shows an inconsistent state after finding #2.** The table lists 3 holdings, and the unknown ticker gets a made-up "Cached" ₹100 price because the frontend falls back to `avgBuyPrice`. Meanwhile the totals are stale and count only 2 holdings. | Browser run with `FAKEXYZ`. | Goes away with the #2 fix. The frontend will show the backend's `priceUnavailable` flag instead of inventing a price. |
| 4 | 🟠 | **Target allocations can add up to more than 100%.** The backend checks only each row (0–100). The UI shows a "120% (Target 100%)" warning but still saves. | POST `[IT 70, Banking 60]` returned 200. In the browser, IT set to 90 showed 120% with the Save button still enabled. | The backend rejects totals above 100% (400 `TARGETS_EXCEED_100`). The UI disables Save above 100%. Totals under 100% stay allowed, because the spec permits partial targets. |
| 5 | 🟠 | **Deleted targets come back.** Removing a row in the UI and saving only upserts the remaining rows. There is no delete path, so the removed category reappears on reload. | `TargetAllocationForm.handleSubmit` sends the remaining rows. `saveTargets` handler is upsert-only and there is no DELETE /targets. | POST /targets with an array now **replaces the full set**, so the UI form is the source of truth. A single-object POST still upserts one category. |
| 6 | 🟠 | **A background price-cache write can recreate a deleted holding.** `createProductionPriceFetcher` fires `updatePriceCache` without awaiting it. DynamoDB `UpdateItem` is an upsert, so if a holding is deleted while an analysis is running, a partial "ghost" row with only the price fields can be written back. | Code review: `marketDataService.ts` `createProductionPriceFetcher` and `holdingsRepository.updatePriceCache`. | The Mongo `updateOne` runs **without upsert**, so it can only update an existing holding. |
| 7 | 🟡 | The weekly scheduled analyzer is a stub. It computes the analysis and logs `totalValue`. There is no digest, no LLM and no SES/SNS. | `backend/src/handlers/scheduledAnalyzer.ts` (7 lines). | Replaced by a node-cron job that saves a full digest (analysis plus AI summary) to MongoDB. |
| 8 | 🟡 | The sector map has **36 symbols, not about 50**. The key `HUNVR` is a typo for `HINDUNILVR`, so Hindustan Unilever is tagged "Other". | `backend/src/config/sector-mapping.json` | Fix the typo and expand the map to at least 50 liquid NSE symbols. |
| 9 | 🟡 | The frontend has the AWS URL hard-coded as its fallback, and `VITE_API_BASE_URL=http://localhost:3000/api` is deliberately ignored. | `frontend/src/api/client.ts:3-5` | `API_BASE_URL = VITE_API_BASE_URL \|\| '/api'`, plus a Vite dev proxy. |
| 10 | 🟡 | `PRICE_PROVIDER` and `SNAPSHOTS_TABLE` appear in `.env.example` but no code reads them. The backend never loads `.env`. | grep of `process.env` | Clean up the env vars. The new `config/env.ts` loads `.env` with dotenv. |
| 11 | 🟡 | The sector target name inputs are too narrow ("Banking" shows as "Banl"). The holdings table scrolls sideways at 1400 px, so the Actions column is cut off. | Browser screenshots | Widen the category input and tighten the table columns. |
| 12 | 🟡 | The branding is inconsistent. The header says "BharatBuilds Portfolio Tracker" with a "Live AWS API" badge, the page title says "Portfolio Health & Diversification Tracker", and the resume says PortfolioIQ. The delete modal says "remove the holding from DynamoDB". | Browser | Rename to **PortfolioIQ** and remove the AWS wording. |
| 13 | 🟡 | `/analysis` latency is about 3.5 s because prices are fetched one at a time. | Smoke-test timings | Fetch prices in parallel with `Promise.all`. |

## CloudWatch / AWS account

### Teardown (2026-11-30)

The CLI's SSO login to the `portfolio-tracker` profile (account `…2954`, ap-south-1) had expired and could not be renewed, so the owner did the teardown in the AWS console:

| Step | Status |
|---|---|
| Deleted CloudFormation stack `portfolio-tracker-stack`: 7 Lambdas, HTTP API, both DynamoDB tables, IAM roles, EventBridge rule | ✅ Done by the owner in the console |
| Deleted the leftover `/aws/lambda/portfolio-tracker-stack-*` log groups (a stack delete doesn't remove them) | ✅ Done |
| Emptied and deleted the SAM artifact bucket `aws-sam-cli-managed-default-samclisourcebucket-…` and its stack `aws-sam-cli-managed-default` | ✅ Done |
| Independent check that the API is gone | ✅ `5gv00gm0g4.execute-api.ap-south-1.amazonaws.com` returns **NXDOMAIN** from public DNS (8.8.8.8). It answered normally that morning when the data was exported. |

### Billing findings

The bill was about **$2.35 in Oct 2026** and **$2.28 month-to-date in Nov** (forecast $2.34). Almost all of it is **AWS Key Management Service**, plus tax. The PortfolioIQ resources (Lambda, API Gateway and DynamoDB at demo traffic) stayed inside the free tier and barely show up.

**The KMS cost does not come from this project.** The SAM template defined only `AWS::Serverless::Function` ×7, `AWS::Serverless::HttpApi` and `AWS::DynamoDB::Table` ×2, and the DynamoDB tables used the default AWS-owned encryption, which is free. A customer-managed KMS key costs $1/month whether or not anything uses it, so the charge matches about 2 standalone keys, probably from another experiment (an AWS Glue line item also appears). As agreed, they have been **reported to the owner and not deleted**. Deleting a KMS key can't be undone, and any data encrypted with it becomes unreadable. The owner will review the alias, description, creation date and tags of each key before scheduling deletion (7–30 day waiting period).

### Bedrock root cause

This was not confirmed. The Lambda log groups were deleted during teardown before the error could be read. The most likely cause is that **model access for `anthropic.claude-3-haiku-20240307-v1:0` was never granted** in Bedrock for ap-south-1. That produces an `AccessDeniedException` on `Converse`, which `LLMService` caught silently, so every response used the fallback. The lesson carried into the MERN version: the summary source (`aiSummarySource`) is returned and shown in the UI, and provider errors are logged with a reason, so a silent fallback can't go unnoticed again.

## Data backup

The live data (2 holdings: BSE and RELIANCE; 2 targets: IT 70 and Banking 30) was exported to `scripts/seed/aws-export.json` before teardown.

---

# E2E re-test: MERN version (after migration)

**Date:** 2026-11-30
**Stack:** MongoDB 7 in Docker, Express 5 / Node 24, React 18 + Vite. Prices come from live Yahoo Finance and summaries from live Groq (`qwen/qwen3.8-27b`).
**Method:**
1. `npm test`, giving 142 backend tests.
2. `npm run build`.
3. `npm run seed`, which loads the demo portfolio: 5 holdings across 4 sectors.
4. curl against the real server.
5. A browser run in Chrome via the Vite proxy.
6. Failure drills with deliberately broken configuration.

## Status of each original finding

| # | Finding | Status | Proof |
|---|---|---|---|
| 1 | LLM never worked (always fallback) | ✅ Fixed | `GET /api/analysis` returns `aiSummarySource: "llm"` with a Groq-written summary that passes the validator (₹ figures, no advice). The UI shows an **AI · verified** badge. |
| 2 | One unknown ticker produced a 502 for the whole analysis | ✅ Fixed | `POST FAKECO` returns 400 `UNKNOWN_SYMBOL` (real Yahoo 404). A holding with no price is flagged in `unpricedSymbols` and the request returns 200. |
| 3 | Inconsistent UI after #2 | ✅ Fixed | A red banner names the unpriced symbol, the row shows "No price" and dashes, and totals exclude it consistently. |
| 4 | Targets could exceed 100% | ✅ Fixed | The API returns 400 `TARGETS_EXCEED_100`. In the UI, 165% turns red and Save is disabled. |
| 5 | Deleted targets came back | ✅ Fixed | Posting an array replaces the whole set, which an API test covers. |
| 6 | Cache write could recreate a deleted holding | ✅ Fixed | `updateOne` without upsert; a repository test covers it. |
| 7 | Scheduled analyzer was a stub | ✅ Fixed | node-cron job. `npm run digest` saved a full digest (₹184,129.50, concentration high, `llm` summary) to `digests`. |
| 8 | Sector map: 36 symbols, `HUNVR` typo | ✅ Fixed | 58 symbols across 19 sectors, each checked against Yahoo. |
| 9 | Hard-coded AWS URL in the frontend | ✅ Fixed | Relative `/api` plus a Vite proxy, and a single origin in production. |
| 10 | Unused env vars, `.env` never loaded | ✅ Fixed | `config/env.ts` (dotenv) and documented `.env.example` files. |
| 11 | Narrow target input, table overflow | ✅ Fixed | Two-line target rows, and a 7-column table that fits without a scrollbar (screenshot check). |
| 12 | Inconsistent branding and AWS wording | ✅ Fixed | PortfolioIQ everywhere. No AWS or DynamoDB text remains in the UI. |
| 13 | Latency of about 3.5 s | ✅ Fixed | Parallel pricing, capped at 6 concurrent requests. |

## Failure drills (real server, with broken configuration injected through environment variables)

| Drill | How | Result |
|---|---|---|
| Invalid Groq key | `GROQ_API_KEY=gsk_invalid…` | ✅ The server logs `[llm] provider error (Groq HTTP 401: Invalid API Key); using fallback summary`, with the key never printed. The response is 200 with `aiSummarySource: "fallback"`, and the UI shows a **Rule-based** badge. |
| Price provider down | `MARKET_DATA_BASE_URL=http://127.0.0.1:9/unreachable` | ✅ All 5 holdings show `isPriceCached: true` (amber **Cached** badges), and the totals are unchanged at ₹1,84,660.50. |
| Add a holding while the provider is down | `POST WIPRO` during the outage | ✅ 200 with `warnings: ["Market data provider is unavailable, so the symbol could not be verified."]`. WIPRO appears in `unpricedSymbols` with a "No price" badge and is excluded from totals. |
| Invalid input | empty symbol, quantity 0, quantity as a string, `<script>` symbol, malformed JSON, no body | ✅ 400 `INVALID_INPUT` with field `details`. Malformed JSON returns 400, not 500. These are covered by API tests. |
| Unknown route | `GET /api/nope` | ✅ JSON 404 `Route GET /api/nope does not exist.` |
| DB down | `GET /api/health` while Mongo is disconnected | ✅ 503 `{"status":"degraded"}` (API test). |

## Browser flow (Chrome, localhost:3000 to Vite proxy to Express :4000)

- ✅ The dashboard loads the seeded portfolio: totals, 7-column table, sector breakdown, concentration **HIGH** (top 3 = 67.1%) and drift per target.
- ✅ An unknown ticker gives an inline error, and no row is added.
- ✅ Targets over 100% are blocked client-side.
- ✅ Delete goes through the custom modal and the dashboard recalculates.
- ✅ The outage mode banners and badges render as described above.

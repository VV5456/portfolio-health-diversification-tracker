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

_To be completed after `aws login`: the Bedrock error from the Lambda logs, and the Cost Explorer breakdown._

## Data backup

The live data (2 holdings: BSE and RELIANCE; 2 targets: IT 70 and Banking 30) was exported to `scripts/seed/aws-export.json` before teardown.

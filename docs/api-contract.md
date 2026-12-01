# API Contract

Base path: **`/api`**. All requests and responses are UTF-8 JSON. In dev the browser calls `http://localhost:3000/api/...`, which Vite proxies to Express on `:4000`. In production, the API is on the same origin as the app.

Money is in INR. Percentages are numbers on a 0–100 scale, rounded to 2 decimal places.

**Authentication.** Every endpoint **except `GET /api/health` and `/api/auth/*`** needs a logged-in session (the `piq_session` cookie, see [Accounts](#accounts-apiauth)). Without one the response is `401 UNAUTHENTICATED`, and that includes unknown `/api` routes (they only 404 for a logged-in user). Every request reads and writes **only the logged-in user's data**. The user is taken from the session and never from the URL or body: a `userId` field in a request body is ignored.

## Error format (every non-2xx response)

```json
{ "error": { "code": "INVALID_INPUT", "message": "Invalid input fields provided.", "details": [{ "field": "quantity", "issue": "quantity must be a positive number greater than 0." }] } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `INVALID_INPUT` | Validation failure, missing body or malformed JSON |
| 400 | `UNKNOWN_SYMBOL` | New holding whose ticker does not exist on Yahoo (NSE) |
| 400 | `TARGETS_EXCEED_100` | The resulting target set would total more than 100% |
| 429 | `RATE_LIMITED` | Too many requests: `POST /api/chat` per **user** (default 20/min), or account requests per IP (default 10/min). A `Retry-After` header is set |
| 429 | `DAILY_LIMIT_REACHED` | The user has used today's AI questions (`CHAT_DAILY_LIMIT`, default 30, resets at midnight IST). `Retry-After` is the seconds until then |
| 429 | `AI_DAILY_CAP_REACHED` | The **app-wide** daily AI cap (`GLOBAL_AI_DAILY_LIMIT`, default 500) is used up, for everyone, until midnight IST |
| 401 | `UNAUTHENTICATED` | No valid session (missing, expired, logged out everywhere, or the account was deleted) |
| 404 | `NOT_FOUND` | Unknown `/api` route, or deleting a holding that doesn't exist **in your portfolio** (another user's holding is indistinguishable from a missing one) |
| 500 | `INTERNAL_SERVER_ERROR` | Unexpected error. Details are logged server-side and never returned. |

---

## `GET /api/health`

`200 {"status":"ok","db":"connected"}`, or `503 {"status":"degraded","db":"disconnected"}`.

## `GET /api/holdings`

`200 { "holdings": Holding[] }`, sorted by symbol.

```ts
interface Holding {
  userId: string; stockSymbol: string; quantity: number; avgBuyPrice: number;
  sector: string;           // from the symbol→sector map; "Other" if unmapped
  addedAt: string; updatedAt: string;          // ISO 8601
  lastKnownPrice?: number; lastFetchedAt?: string;  // price cache
}
```

## `POST /api/holdings`

This creates a holding, or updates it if the `stockSymbol` already exists.

```json
{ "stockSymbol": "TCS", "quantity": 15, "avgBuyPrice": 3100 }
```

**Validation:**
- `stockSymbol` is required. It is trimmed and upper-cased, and must match `^[A-Z0-9&.-]{1,20}$` (for example `M&M` or `BAJAJ-AUTO`).
- `quantity` and `avgBuyPrice` must be finite numbers greater than 0.

**Behaviour for a new symbol:** the ticker is checked with Yahoo.
- **Not found:** 400 `UNKNOWN_SYMBOL`, and nothing is saved.
- **Found:** saved, and the price cache is seeded.
- **Provider unavailable:** saved, with `warnings`.

**Behaviour for an existing symbol:** there is no lookup. `addedAt` and the price cache are kept.

`200` response:

```json
{ "status": "ok", "message": "Holding added successfully", "holding": { "...": "Holding" },
  "warnings": ["Market data provider is unavailable, so the symbol could not be verified."] }
```

`warnings` is present only when there is something to report.

## `DELETE /api/holdings/:stockSymbol`

The symbol is case-insensitive and URL-encoded, so `M&M` is sent as `M%26M`.

- `200 { "status": "ok", "message": "Holding for TCS deleted successfully", "stockSymbol": "TCS" }`
- `404 NOT_FOUND` if the holding doesn't exist.

## `GET /api/targets`

`200 { "targets": TargetAllocation[] }`, sorted by category, where each target is `{ userId, category, targetPercent, updatedAt }`.

## `POST /api/targets`

| Body | Semantics |
|---|---|
| `[{category, targetPercent}, …]` or `{ "targets": [...] }` | **Replace the whole set.** Categories not listed are deleted. `[]` clears all targets. This is what the UI sends. |
| `{ "category": "IT", "targetPercent": 30 }` | Upsert one category, leaving the others unchanged. |

**Validation:**
- `category` must be a non-empty string. It is normalized to the canonical sector spelling, so `"it"` becomes `"IT"`.
- `targetPercent` must be a number from 0 to 100.
- A category can't appear twice in one request.
- The **resulting** set must total 100% or less, otherwise 400 `TARGETS_EXCEED_100`. A total under 100 is allowed, and the remainder counts as unallocated.

**Responses:** `200 { "status": "ok", "message": "...", "targets": [...] }` for an array, or `{ ..., "target": {...} }` for a single object.

## `GET /api/analysis`

```ts
interface PortfolioAnalysis {
  totalValue: number; totalInvested: number; totalGainLoss: number; gainLossPercent: number;
  holdings: CalculatedHolding[];
  sectorBreakdown: Record<string, number>;       // % of total value per sector
  concentration: { top1Percent: number; top3Percent: number; top1Symbol: string | null;
                   flag: 'high' | 'moderate' | 'low'; flagReason: string };
  targetDrift: { category: string; targetPercent: number; actualPercent: number; driftPercent: number }[];
  aiSummary: string;                             // 2–4 sentences, never advice
  aiSummarySource: 'llm' | 'fallback';
  aiSummaryGeneratedAt?: string;                 // when the AI text was written (set when source is 'llm')
  unpricedSymbols: string[];                     // excluded from all totals/weights
}
interface CalculatedHolding extends Holding {
  currentPrice: number; investedValue: number; currentValue: number;
  gainLoss: number; gainLossPercent: number; weightPercent: number;
  isPriceCached: boolean;          // live fetch failed, using lastKnownPrice
  isPriceUnavailable?: boolean;    // no price at all; value fields are 0
}
```

**Rules:**
- Totals, weights, the sector breakdown and concentration include **priced holdings only**.
- Concentration `flag` is **high** when top3 > 60, **moderate** when top3 > 40, and **low** otherwise.
- `driftPercent` = actual − target, calculated for every target category. A target category with no holdings has actual 0.
- An empty portfolio returns zeros and a fallback summary, and the LLM is not called.
- **The AI summary is cached per user** while their holdings (symbol, quantity, average price) and targets are unchanged, for up to 30 minutes (`SUMMARY_CACHE_TTL_MINUTES`). The numbers are always live; only the text can be older, and `aiSummaryGeneratedAt` says when it was written. Editing a holding or a target writes a new summary on the next load. Fallback summaries are never cached. A newly written summary counts towards the app-wide daily AI cap; when the cap is used up, summaries are rule-based until midnight IST.

This endpoint always returns 200 unless something unexpected fails. Provider outages degrade the response but never fail it.

## `GET /api/digests?limit=5`

The weekly job (`DIGEST_CRON`, or `npm run digest`) saves one digest per **account that has holdings**, two users at a time. A failure for one user is logged and doesn't stop the others. Summaries come from the per-user summary cache when it's fresh.

`200 { "digests": Digest[] }`, newest first. `limit` is clamped to 1–52 and defaults to 5.

```ts
interface Digest {
  userId: string; generatedAt: string; holdingsCount: number;
  totalValue: number; totalInvested: number; totalGainLoss: number; gainLossPercent: number;
  sectorBreakdown: Record<string, number>; concentration: Concentration; targetDrift: TargetDrift[];
  aiSummary: string; aiSummarySource: 'llm' | 'fallback'; unpricedSymbols: string[];
}
```

Digests are written by the weekly cron job (Mondays 09:00 IST by default) or by `npm run digest`.

## `POST /api/chat`: "Ask PortfolioIQ" assistant

This is a stateless conversation endpoint. The browser sends the conversation, and the server stores nothing. The assistant is **read-only**: it never changes holdings or targets.

```json
{ "messages": [
  { "role": "user", "content": "What is my biggest risk?" },
  { "role": "assistant", "content": "Your top three holdings are 78% of the value..." },
  { "role": "user", "content": "What if I add ₹50,000 of SUNPHARMA?" }
] }
```

**Validation:**
- 1–20 messages.
- `role` must be `user` or `assistant`. `system` is rejected.
- `content` must be a non-empty string of at most 2,000 characters.
- The **last** message must be from the user.

Only the last 10 messages are sent to the model.

**Who may use it, and how much.** Every user shares the same AI provider quotas, so:
- **Per-minute limit per user:** 20, set by `CHAT_RATE_LIMIT_PER_MIN`. It's keyed by account, so switching IP addresses doesn't help, and people sharing one IP don't block each other. Over the limit you get 429 `RATE_LIMITED` with `Retry-After`.
- **Daily allowance per user:** 30 questions, set by `CHAT_DAILY_LIMIT`. It resets at midnight IST. Over the limit you get 429 `DAILY_LIMIT_REACHED` with `Retry-After` set to the seconds until midnight.
  - Invalid requests (400) don't count.
  - A turn the AI couldn't answer (`source: 'fallback'`) is refunded.
- **App-wide daily cap:** `GLOBAL_AI_DAILY_LIMIT` (default 500) AI operations a day across **all** users, counting chat turns and newly written dashboard summaries. Sign-up needs no email, so accounts are cheap to create, and this is what stops many accounts from using up the shared provider quota.
  - Over the cap, chat returns 429 `AI_DAILY_CAP_REACHED`, and the user's own allowance isn't charged.
  - Dashboard summaries fall back to the rule-based text until midnight IST.

**`200` response:**

```ts
interface ChatResponse {
  reply: string;
  source: 'llm' | 'guardrail' | 'fallback';
  scenario?: ScenarioResult;   // present when the assistant ran a what-if this turn
  toolsUsed: string[];         // e.g. ["analyze_portfolio_scenario"]
  quota: { limit: number; remaining: number; resetsAt: string };  // today's allowance after this turn
}
interface ScenarioResult {
  mode: 'new' | 'add_to_current';
  positions: { symbol: string; sector: string; price: number; shares: number; cost: number;
               requestedAmountInr?: number; leftoverInr?: number }[];
  newInvestment: number;        // ₹ spent on the new positions (whole shares)
  leftoverCash: number;         // ₹ not spent because only whole shares can be bought
  unknownSymbols: string[];     // not found on NSE
  unavailableSymbols: string[]; // could not be priced right now
  targetsSource: 'scenario' | 'saved' | 'none';
  notes: string[];
  analysis: Omit<PortfolioAnalysis, 'aiSummary' | 'aiSummarySource'>;  // same engine as GET /api/analysis
}
```

The three `source` values:

| `source` | Meaning |
|---|---|
| `llm` | The model's answer passed the advice guardrail |
| `guardrail` | The model's answer contained advice and was replaced with a standard refusal that points to facts and what-ifs |
| `fallback` | The model is unavailable (no key, error, timeout) or rate-limited. A friendly message is returned, still with status 200 |

**Tools the model can call (server-side):**
- `analyze_portfolio_scenario({ mode, positions: [{symbol, shares | amountInr}], targets? })` runs the analysis engine on a hypothetical portfolio, using in-memory data.
- `lookup_stock({ symbol })` returns whether the symbol exists, its sector and its live price.

## Accounts: `/api/auth`

Accounts are **username + password**. No email is collected, so there is no email verification. Forgotten passwords are handled with a **recovery code** that's shown once at sign-up.

Sessions use an **httpOnly, SameSite=Lax cookie** `piq_session`, which is `Secure` in production. It holds a signed JWT (HS256) with `{ sub: userId, v: tokenVersion }` and is valid for 7 days. Page JavaScript never sees the token.

```ts
interface PublicUser { id: string; username: string; createdAt: string }
```

| Method | Path | Auth | Body | Success | Errors |
|---|---|---|---|---|---|
| POST | `/api/auth/signup` | none | `{ username, password }` | `201 { user, recoveryCode }` and the session cookie. **The code is shown only here.** | 400 `INVALID_INPUT` (username not 3–20 of `a-z 0-9 _`; password not 10–72 bytes), 409 `USERNAME_TAKEN`, 429 |
| POST | `/api/auth/login` | none | `{ username, password }` | `200 { user }` and the session cookie | 401 `INVALID_CREDENTIALS` (the same message for an unknown username and a wrong password), 429 |
| POST | `/api/auth/recover` | none | `{ username, recoveryCode, newPassword }` | `200 { user, recoveryCode }`: the new password is set, **every other session is signed out**, this browser is logged in, and a **new** code is returned | 400 `INVALID_INPUT` (weak password; the code is *not* used up), 400 `INVALID_RECOVERY` (the same message for every mismatch), 429 |
| POST | `/api/auth/recovery-code` | session | `{ password }` | `200 { recoveryCode }`. Replaces a lost code, and the old one stops working | 401, 403 `INVALID_PASSWORD`, 429 |
| POST | `/api/auth/logout` | none | n/a | `200`, cookie cleared | n/a |
| POST | `/api/auth/logout-all` | session | n/a | `200`, **every** session on every device invalidated | 401 |
| GET | `/api/auth/me` | session | n/a | `200 { user }` | 401 `UNAUTHENTICATED` |
| DELETE | `/api/auth/me` | session | `{ password }` | `200 { status, message, deleted: { holdings, targets, digests, usage, summaries, user } }`, cookie cleared. **Permanent.** | 401, 403 `INVALID_PASSWORD` (nothing deleted; 403 so the app doesn't treat it as a logout), 429 |

**Rules:**
- Usernames are stored lower-cased, so they're unique case-insensitively.
- Passwords are hashed with bcrypt at cost 12 and never returned.
- **Recovery codes** look like `K7M2Q-9XWPA-H3TRV-B8NEZ`: 20 characters from a 31-character alphabet with no look-alikes (0/O, 1/I/L), about 99 bits of randomness.
  - Only their SHA-256 is stored.
  - Case, spaces and dashes are ignored when typing a code back.
  - Each code works **once**. Recovery is a single atomic database update that checks the code, sets the password, replaces the code and bumps `tokenVersion`.
- Sign-up, login, recovery, new-code and delete requests share a limit of 10 per minute per IP (`AUTH_RATE_LIMIT_PER_MIN`).
- A session stops working immediately if the account is deleted, or if its `tokenVersion` changes (log out everywhere, or recovery).
- If someone loses both the password and the recovery code, the account can't be recovered. There's no email to prove ownership.

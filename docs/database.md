# Database (MongoDB)

- **Engine:** MongoDB 7. Locally it runs with `docker compose up -d`: container `portfolioiq-mongo`, volume `portfolioiq-mongo-data`. In production it runs on MongoDB Atlas.
- **ODM:** Mongoose 8, with models in `backend/src/models`.
- **Database:** `portfolioiq`. The name comes from `MONGODB_URI`, and the default is `mongodb://localhost:27017/portfolioiq`.

All timestamps are stored as ISO-8601 strings, so the JSON API shape is identical to what is stored. `versionKey` is disabled, and `_id` is projected out of every API response.

## Collections

### `holdings` (`models/Holding.ts`)

| Field | Type | Notes |
|---|---|---|
| `userId` | string, required | The owning account's id (`users._id` as a string). Legacy single-user data used `"default-user"` until it's migrated |
| `stockSymbol` | string, required | NSE ticker, upper-case |
| `quantity` | number, required, > 0 | |
| `avgBuyPrice` | number, required, > 0 | INR |
| `sector` | string, required | Derived from `config/sector-mapping.json` |
| `addedAt`, `updatedAt` | string (ISO) | `addedAt` is kept on update |
| `lastKnownPrice` | number, optional | Price cache, used when Yahoo is down |
| `lastFetchedAt` | string, optional | When `lastKnownPrice` was fetched |

**Index:** `{ userId: 1, stockSymbol: 1 }` is **unique**. It enforces one row per stock per user and serves every holdings query.

The price-cache write uses `updateOne` **without upsert**, so a cache write can never recreate a deleted holding (audit finding #6).

### `targetallocations` (`models/TargetAllocation.ts`)

| Field | Type | Notes |
|---|---|---|
| `userId` | string, required | |
| `category` | string, required | Canonical sector name (`IT`, `Banking`…), or a custom category |
| `targetPercent` | number, 0–100 | The **sum** must be ≤ 100. This is enforced in the controller, because it is a rule across documents. |
| `updatedAt` | string (ISO) | |

**Index:** `{ userId: 1, category: 1 }` is **unique**.

`replaceTargets` runs a single `bulkWrite`: a `replaceOne` upsert for each submitted category, plus `deleteMany` for categories `$nin` the submitted list.

### `digests` (`models/Digest.ts`)

Each document is an immutable weekly snapshot of the analysis. It holds `userId`, `generatedAt`, `holdingsCount` and the totals, plus `sectorBreakdown`, `concentration` and `targetDrift` (stored as Mixed), `aiSummary`, `aiSummarySource` and `unpricedSymbols`.

**Index:** `{ userId: 1, generatedAt: -1 }` serves "latest N digests for a user", covering both the filter and the sort.

### `users` (`models/User.ts`)

| Field | Notes |
|---|---|
| `username` | Lower-cased, 3–20 of `a-z 0-9 _`, **unique** |
| `passwordHash` | bcrypt (cost 12). Never returned by the API |
| `recoveryCodeHash` | SHA-256 of the current one-time recovery code. Replaced on every use |
| `tokenVersion` | Carried in every session JWT. Bumping it revokes all sessions |
| `createdAt`, `updatedAt` | Mongoose timestamps |

No email or other contact details are stored.

### `usage` (`models/Usage.ts`)

`{ userId, day: "YYYY-MM-DD" (IST), chatCount, expireAt }`. The app-wide AI cap uses the same collection under the reserved key `userId: "__global_ai__"`. The index on `{userId, day}` is unique, and there's a **TTL index** on `expireAt`, so old days delete themselves. The count is changed with an atomic `$inc`.

### `summaries` (`models/SummaryCache.ts`)

`{ userId (unique), fingerprint, summary, generatedAt, expireAt }`. This is the latest validated AI summary per user. `fingerprint` is the SHA-256 of the holdings (symbol, quantity, average price) and the targets. There's a **TTL index** on `expireAt` (30 minutes).

**Account deletion** removes the user's documents from every collection that has a `userId` field. A test checks the deletion list against all registered models.

## Why these choices

- **Document model fits.** Each holding and target is a small, self-contained record, and there are no joins. The analysis combines the two collections in application code.
- **Unique compound indexes** reproduce the old DynamoDB primary keys: partition key `userId` plus sort key `stockSymbol` / `category`. Upserts are therefore idempotent, and duplicates are impossible even under concurrent requests.
- **Indexes are synced at startup.** `connectMongo()` calls `syncIndexes()` on every model, so a fresh database or Atlas cluster gets the right indexes automatically.
- **Mixed type for digest sub-objects.** Digests are written once and read whole, never queried by those inner fields, so a strict sub-schema would add work without benefit.

## Symbol → sector map

`backend/src/config/sector-mapping.json` holds **58 NSE symbols across 19 sectors**. Every symbol was checked against Yahoo (`<SYMBOL>.NS`) in Nov 2026. Unmapped symbols get the sector `Other`. Lookups accept `TCS`, `tcs`, `TCS.NS` and `TCS.BO`.

## Data from the AWS version

`scripts/seed/aws-export.json` contains the 2 holdings and 2 targets exported from DynamoDB before teardown. Restore them with `npm run seed -- --aws`. Load the demo portfolio instead with `npm run seed`.

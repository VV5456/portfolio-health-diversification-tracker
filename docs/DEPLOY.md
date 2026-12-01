# Deploying PortfolioIQ (multi-user)

The production shape is **one Node web service plus one MongoDB database**. Express serves both `/api` and the built React app from the same origin, so there's no CORS and the session cookie just works. You also need AI keys (**Groq**, plus **Gemini** as the fallback). **No email provider or domain is needed**: accounts are username + password, with one-time recovery codes.

This guide uses **Render** and **MongoDB Atlas**. Any Node host works the same way.

> Nothing is deployed yet. Allow about 30 minutes the first time.

## 0. What you need

| Thing | Why | Cost |
|---|---|---|
| Render **paid** web service (Starter) | Public users plus the weekly cron job need an always-on process. Free instances sleep and miss the digest. | ~$7/month |
| MongoDB Atlas M0 | Database | Free |
| Groq API key | Primary LLM | Free tier |
| Gemini API key | Fallback LLM | Free tier (see the privacy note) |

## 1. MongoDB Atlas

1. https://www.mongodb.com/cloud/atlas → **Create cluster** → **M0**, in a region near your host (e.g. AWS Mumbai `ap-south-1`).
2. **Database Access:** create a user with a long generated password and the role *Read and write to any database*.
3. **Network Access:** add `0.0.0.0/0`. Render has no fixed outbound IP, so the long password is the protection.
4. **Connect → Drivers:** copy the string and add the database name:
   `mongodb+srv://<user>:<password>@<cluster>.mongodb.net/portfolioiq?retryWrites=true&w=majority`
   URL-encode special characters in the password (`@` becomes `%40`).

Indexes are created automatically at startup (`syncIndexes()`). That includes the TTL indexes that expire usage counters and cached summaries.

## 2. Render web service

1. https://render.com → **New → Web Service** → connect the GitHub repo → instance type **Starter** (always on).
2. Settings:

| Setting | Value |
|---|---|
| Root directory | *(empty: repo root)* |
| Build command | `npm --prefix backend ci --include=dev && npm --prefix frontend ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/health` |

   `--include=dev` matters: with `NODE_ENV=production`, npm would otherwise skip `typescript` and `vite`, which the build needs.

3. **Environment variables** (store keys as secrets):

| Key | Value | Required |
|---|---|---|
| `NODE_ENV` | `production` | yes |
| `MONGODB_URI` | Atlas string from step 1 | yes |
| `JWT_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` | **yes**, the server refuses to start without one of 32+ characters |
| `GROQ_API_KEY` | Groq key | strongly recommended |
| `GEMINI_API_KEY` | Google AI Studio key | recommended (fallback) |
| `CHAT_DAILY_LIMIT` | `30` | optional (per user) |
| `GLOBAL_AI_DAILY_LIMIT` | `500` | optional (whole app; keep it under your Groq daily limits) |
| `CHAT_RATE_LIMIT_PER_MIN` / `AUTH_RATE_LIMIT_PER_MIN` | `20` / `10` | optional |
| `SUMMARY_CACHE_TTL_MINUTES` | `30` | optional |
| `DIGEST_TIMEZONE` | `Asia/Kolkata` | optional |

   Don't set `PORT` (Render provides it) or `CORS_ORIGIN` (production is same-origin).

4. **Custom domain** (optional): Render → Settings → Custom Domains.

## 3. First deploy checklist

- [ ] `curl https://<app>/api/health` returns `{"status":"ok","db":"connected"}`
- [ ] The Render log shows both `[llm] … chain:` lines and `[ai] app-wide daily cap: …`
- [ ] Sign up with a username. **Save the recovery code.** You land on the dashboard.
- [ ] Ask the chat a question
- [ ] Log out, then use **Forgot password?** with the recovery code. You get a new password and a new code.
- [ ] **Move your old single-user data** into your account (one time):
  ```bash
  MONGODB_URI="mongodb+srv://..." npm --prefix backend run migrate:assign-default -- --username yourname --dry-run
  MONGODB_URI="mongodb+srv://..." npm --prefix backend run migrate:assign-default -- --username yourname
  ```
- [ ] Sign up a second test account and confirm it sees **none** of your data, then delete it from the account menu

## 4. Things to know

- **Security defaults.**
  - Sessions are httpOnly, `Secure` and `SameSite=Lax` cookies.
  - Helmet sets CSP, HSTS and nosniff.
  - Express trusts one proxy hop, so rate limits see real client IPs.
  - Production refuses to start without a strong `JWT_SECRET`.
- **AI capacity is shared by all users.** Groq's free tier allows about 8k tokens a minute and 1,000 requests a day *per model*. The protections are:
  - per-user minute and daily limits
  - an **app-wide daily AI cap** (`GLOBAL_AI_DAILY_LIMIT`), because sign-up needs no email and accounts are cheap to create
  - a 30-minute summary cache
  - the chain fails over from Groq Qwen and gpt-oss models to Gemini

  Beyond a few hundred active users, move Groq to a paid tier.
- **Privacy.** Google's **free** Gemini tier may use prompts to improve its products. The Privacy page says so. Use a paid Gemini key, or drop `gemini` from `LLM_SUMMARY_CHAIN` / `LLM_CHAT_CHAIN`, if that's not acceptable.
- **The weekly digest** runs in-process with node-cron (Mondays 09:00 IST) for every account with holdings, two at a time. Only run **one** instance. With several, use a Render Cron Job running `npm --prefix backend run digest` and set `ENABLE_DIGEST_CRON=false`.
- **Rate-limit and quota state.** Per-minute limits are in memory (per instance). Daily quotas live in MongoDB, so they survive restarts.
- **Backups.** Atlas M0 has no automated backups. Use `mongodump` periodically, or move to M10+ when the data matters.

## 5. Running the production build locally

```bash
npm run build
cd backend && NODE_ENV=development node dist/server.js
# http://localhost:4000 serves UI + /api
```

`NODE_ENV=production` locally would need HTTPS, because the session cookie is `Secure` in production. That's on purpose.

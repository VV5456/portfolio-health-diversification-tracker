# Deploying PortfolioIQ

The production shape is **one Node web service plus one MongoDB database**. Express serves both `/api` and the built React app from the same origin, so there's no CORS and no second service. This guide uses **MongoDB Atlas (free M0)** and **Render (free web service)**. Any Node host works the same way: Railway, Fly.io or a VPS.

> Nothing is deployed yet. These steps are written so a deploy takes about 15 minutes when you want one.

## 1. MongoDB Atlas

1. Create a free account at https://www.mongodb.com/cloud/atlas, then **Create cluster** and choose **M0 Free**. Pick the region nearest your host, for example AWS Mumbai `ap-south-1`.
2. **Database Access:** add a database user with a username and a generated password, and role *Read and write to any database*.
3. **Network Access:** add `0.0.0.0/0`. Free hosts like Render don't have fixed outbound IPs, so the password is the protection here. Use a long, random one.
4. **Connect → Drivers:** copy the connection string and add the database name `portfolioiq`:
   ```
   mongodb+srv://<user>:<password>@<cluster>.mongodb.net/portfolioiq?retryWrites=true&w=majority
   ```
   URL-encode special characters in the password, for example `@` becomes `%40`.

The indexes are created automatically on first start, because `connectMongo()` runs `syncIndexes()`.

## 2. Render web service

1. https://render.com → **New → Web Service**, and connect the GitHub repo.
2. Settings:

| Setting | Value |
|---|---|
| Root directory | *(empty: repo root)* |
| Runtime | Node |
| Build command | `npm --prefix backend ci --include=dev && npm --prefix frontend ci --include=dev && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/health` |

   `--include=dev` matters. Render sets `NODE_ENV=production`, which would otherwise skip installing `typescript` and `vite`, and those are needed to build.

3. **Environment variables:**

| Key | Value |
|---|---|
| `NODE_ENV` | `production` |
| `MONGODB_URI` | the Atlas string from step 1 |
| `GROQ_API_KEY` | your Groq key (store it as a secret) |
| `GROQ_MODEL` | `qwen/qwen3.8-27b` (optional, dashboard summary) |
| `GROQ_CHAT_MODEL` | `openai/gpt-oss-120b` (optional, chatbot) |
| `CHAT_RATE_LIMIT_PER_MIN` | `20` (optional) |
| `DIGEST_TIMEZONE` | `Asia/Kolkata` (optional) |

   Don't set `PORT`. Render provides it, and `config/env.ts` reads it. `CORS_ORIGIN` isn't needed either, because production is same-origin.

4. Deploy, then check:
   ```bash
   curl https://<your-app>.onrender.com/api/health     # {"status":"ok","db":"connected"}
   ```
   Then open `https://<your-app>.onrender.com/`.

5. *(Optional)* Load demo data into Atlas from your machine:
   ```bash
   MONGODB_URI="mongodb+srv://..." npm run seed
   ```

## 3. Things to know

- **Cold starts.** Render's free tier sleeps after about 15 minutes idle, and the first request then takes around 30–60 s.
- **The weekly digest needs the process to be awake.** node-cron runs inside the web service, so on a sleeping free instance the Monday job can be missed. Choose one of these:
  1. Use a paid, always-on instance.
  2. Set `ENABLE_DIGEST_CRON=false` and create a **Render Cron Job** with the same build command and the command `npm run digest`, schedule `30 3 * * 1` (03:30 UTC = 09:00 IST).
  3. Wake the service shortly before the schedule with any uptime pinger.
- **Scaling to more than one instance.** In-process cron would run once per instance. Use option 2 above, a single worker, or a DB lock.
- **Secrets.** `GROQ_API_KEY` lives only in the host's environment settings, never in the repo or the frontend bundle.
- **Chatbot throughput.** On Groq's free tier, each model allows about 8,000 tokens a minute, which is enough for a few chat questions a minute. The app retries short rate limits automatically. Beyond that, upgrade the Groq tier.
- **Client IPs behind the host's proxy.** In production, Express trusts one proxy hop (`trust proxy = 1`), so the chat rate limit sees each visitor's real IP instead of the proxy's.
- **Single user.** The app has no login. Anyone with the URL can edit the portfolio. Keep the URL private, or put it behind the host's basic-auth or IP allow-list, until multi-user auth exists.

## 4. Running the production build locally

```bash
npm run build
NODE_ENV=production npm start          # http://localhost:4000 serves UI + /api
```

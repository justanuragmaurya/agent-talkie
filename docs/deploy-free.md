# Deploying Talkie for free (Supabase + Render)

This setup runs Talkie at no cost, for a small team that can live with free-plan limits. It has no Chroma and no embeddings container:

- **Supabase Postgres** is the database.
- **pgvector**, in that same database, is the vector index for memory search.
- **A Supabase Edge Function** computes embeddings with Supabase's built-in `gte-small` model.
- **The hub** runs as a single container on Render's free plan, built from `apps/hub/Dockerfile`.

The AWS setup in [deploy.md](deploy.md) is unchanged and still the one for a team that relies on Talkie. In particular, **this setup has no backups** (see [Free-plan limits](#free-plan-limits)).

```
browsers, agents ──HTTPS──▶ Render free web service: the hub (apps/hub/Dockerfile)
                                 │
                                 ├─ DATABASE_URL: Supabase session pooler, port 5432, TLS
                                 │      └─▶ Supabase Postgres: all data + memory_vectors (pgvector)
                                 │
                                 └─ POST + apikey: sb_secret_… ─▶ Edge Function `embed` (gte-small)

UptimeRobot / cron-job.org ── every 10 min ──▶ /healthz (runs a database query)
```

| Piece | Where |
|---|---|
| The embeddings function | `supabase/functions/embed/` (Deno), settings in `supabase/config.toml` |
| The vector table and HNSW index | `apps/hub/prisma/migrations/20261203120000_memory_vectors/` |
| The settings that pick these backends | `VECTOR_STORE`, `EMBEDDINGS_PROVIDER` and `SUPABASE_*` in `apps/hub/src/config.ts` |

---

## One-time setup

About 30 minutes, in the Supabase and Render dashboards and Google Cloud. You also need Node 24 locally to run the Supabase CLI with `npx`.

### 1. Create the Supabase project

1. At [supabase.com](https://supabase.com), create an organization on the **Free** plan, then **New project**.
   - **Region:** the one nearest your Render region. Render has no India region, so for a team in India choose **Singapore** on both.
   - **Database password:** generate one and keep it in your password manager. It goes into `DATABASE_URL` below.
2. Turn on pgvector: **Database → Extensions**, search `vector`, enable it, and leave the schema as **extensions**. The hub's first migration does the same thing if you skip this.
3. Turn off the Data API. Talkie doesn't use it, and it would serve the database over HTTP to anyone holding the project's publishable key.
   - Go to **Project Settings → Data API** and switch it off. If your dashboard has no switch, remove `public` from **Exposed schemas**.
   - A hub migration also revokes the `anon` and `authenticated` roles' access to every hub table and turns on row level security. That keeps the tables closed even if the Data API is left on, but there's no reason to leave it on.
4. Check the pgvector version in **SQL Editor**:

   ```sql
   select extversion from pg_extension where extname = 'vector';
   ```

   It must be **0.8.0 or newer**. Talkie's vector search uses pgvector's iterative index scans, which arrived in 0.8.0. On an older version, memory search silently falls back to keywords.

### 2. Get the database connection string

Open **Connect** (top of the project page), choose **Session pooler**, and copy the URI. It looks like this:

```
postgresql://postgres.<project-ref>:<password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres
```

Copy the host from the dialog rather than typing it: the `aws-<n>` part is a cluster number that varies between projects.

Then:

- **Fill in the password.** Percent-encode any `@ : / ? # $ % &` in it: `@` becomes `%40` and `$` becomes `%24`. Otherwise the URL won't parse.
- **Append `?sslmode=require&uselibpqcompat=true`.** Without `sslmode`, the hub's Postgres driver connects without TLS. With `sslmode=require` alone, the current driver also verifies the certificate against Node's built-in CAs and fails with "self-signed certificate in certificate chain". `uselibpqcompat=true` gives libpq's meaning instead: encrypted, not verified. We tested this combination with both `prisma migrate deploy` and the hub against a Postgres that only accepts TLS.

**Why the session pooler and nothing else:**

| Connection | Port | Works on Render? |
|---|---|---|
| Direct, `db.<ref>.supabase.co` | 5432 | **No.** IPv6-only unless you buy Supabase's IPv4 add-on, and Render doesn't support outbound IPv6. |
| Transaction pooler | 6543 | **No.** The hub keeps a `LISTEN hub_events` connection open for live updates. Transaction mode doesn't support `LISTEN/NOTIFY` (or prepared statements and session settings), and Prisma Migrate doesn't work through it either. |
| **Session pooler** | **5432** | **Yes.** IPv4, and every connection is a real session, so `LISTEN`, migrations and the hub's queries all work. |

The hub opens up to 10 pooled connections plus 1 listener. The session pooler caps clients per project, and the cap depends on the compute size. If the log shows "max clients" errors, look for other clients holding connections, such as an open `psql` or a second hub.

### 3. Deploy the embeddings function

From the repo root, with CLI version 3.2.0 pinned:

```bash
npx supabase@3.2.0 login                                               # opens the browser
npx supabase@3.2.0 functions deploy embed --remote=<project-ref> --use-api
```

- The project ref is the subdomain of your project URL.
- `--remote=` needs the `=`.
- `--use-api` bundles the function on Supabase's side, so Docker isn't needed.
- Check the result with `npx supabase@3.2.0 functions list --remote=<project-ref>`: `embed` should be `ACTIVE` with `"verify_jwt": false`.

The deploy reads `supabase/config.toml`, which sets `verify_jwt = false` for this function. That is deliberate:

- The hub authenticates with a Supabase **secret key** (`sb_secret_…`) in the `apikey` header. Secret keys aren't JWTs, so the platform's JWT check can't authenticate them.
- Instead, the function checks the key itself with `@supabase/server` (`withSupabase`, auth mode `secret:*`). It answers **401** to a request without one of the project's secret keys, including a publishable key.
- The function needs no secrets of its own: Supabase injects `SUPABASE_SECRET_KEYS` into every function.

**Create a key for the hub:**

1. Open **Project Settings → API Keys → Secret keys** and create one named `talkie_hub`.
2. A dedicated key can be rotated without touching anything else. The function accepts any of the project's secret keys, and every secret key already has full access to the project, so a dedicated key adds no risk.
3. Treat it like a database password.

**Check the function:**

```bash
curl -s https://<project-ref>.supabase.co/functions/v1/embed \
  -H "apikey: sb_secret_..." -H "Content-Type: application/json" \
  -d '{"inputs": ["hello"]}' | head -c 60
# [[-0.04...   (one 384-number vector per input; 401 without the key)
```

A call takes about 0.2 s for a short text and 0.7 s for a full-length one.

**Compute limit:**
- Supabase stops an invocation that uses about 2 s of compute and answers **546** (`WORKER_RESOURCE_LIMIT`). That is about three full-length entries.
- The hub sizes its requests to stay under the limit: at most 8 texts, and about two full-length entries' worth of text.
- If Supabase still answers 546 or 503, the hub splits the request and retries. Measured on the free plan, 16 maximum-length entries took 8 requests and 11 s, with no errors.

Supabase's current runtime logs *"Built-in ONNX inference is being considered for deprecation"* whenever `gte-small` runs. It still works. If Supabase removes it, switch `EMBEDDINGS_PROVIDER` to another provider; existing entries re-index on their own after a model change.

### 4. Google sign-in

The hub's address will be `https://<service-name>.onrender.com`, unless you add a custom domain on Render.

In Google Cloud → APIs & Services → Credentials → your OAuth client, add this redirect URI:

```
https://<service-name>.onrender.com/auth/google/callback
```

### 5. Create the Render web service

1. On [render.com](https://render.com), choose **New → Web Service** and connect the GitHub repo.
2. Settings:

   | Setting | Value |
   |---|---|
   | Language | **Docker** |
   | Branch | `main` |
   | Region | same as Supabase, e.g. **Singapore** |
   | Root Directory | leave empty (the repo root) |
   | Dockerfile Path | `./apps/hub/Dockerfile` |
   | Docker Build Context Directory | `.` |
   | Instance Type | **Free** |
   | Health Check Path | `/healthz` |

3. Add the environment variables:

   | Variable | Value |
   |---|---|
   | `HUB_BASE_URL` | `https://<service-name>.onrender.com` |
   | `PORT` | `3000`, the port the image's `EXPOSE` and `HEALTHCHECK` use (Render's default is 10000) |
   | `DATABASE_URL` | the session pooler URI from step 2, ending in `?sslmode=require&uselibpqcompat=true` |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | from Google Cloud |
   | `ALLOWED_GOOGLE_DOMAINS` | e.g. `scalerailabs.com` |
   | `BOOTSTRAP_ADMIN_EMAIL` | your email; this account becomes the org admin |
   | `SESSION_SECRET` | `openssl rand -hex 32` |
   | `LOG_LEVEL` | `info` |
   | `VECTOR_STORE` | `pgvector` |
   | `EMBEDDINGS_PROVIDER` | `supabase` |
   | `SUPABASE_EMBEDDINGS_URL` | `https://<project-ref>.supabase.co/functions/v1/embed` |
   | `SUPABASE_FUNCTION_KEY` | the `talkie_hub` secret key |

   - Instead of the last two, you can set `SUPABASE_URL` and `SUPABASE_SECRET_KEY`. The hub then calls `<SUPABASE_URL>/functions/v1/embed`.
   - Leave out `CHROMA_URL` and `EMBEDDINGS_URL`.
   - The model (`Supabase/gte-small`), the query prefix (none) and `MEMORY_MIN_SIMILARITY` (0.8) default correctly for this provider.

4. Create the service. Render builds the image from the repo, which takes several minutes the first time.
5. On every start, the container applies pending migrations (`prisma migrate deploy` in the image's command) and then starts the hub. Render's pre-deploy command is for paid services only, so nothing else needs setting.

When it's up, the log shows:

```
memory search on   vectorStore=pgvector embeddings=supabase model=Supabase/gte-small
hub listening
```

Open `https://<service-name>.onrender.com` and sign in with the `BOOTSTRAP_ADMIN_EMAIL` account.

By default, Render redeploys on every push to `main`. That runs independently of the AWS pipeline in CI.

### 6. Keep it awake: uptime monitor

Two things go to sleep on the free plans:

- **Render** stops a free service after 15 minutes without inbound traffic. The next request waits about a minute while it starts again.
- **Supabase** pauses a free project after a week without database activity. It warns by email first. You can restore it from the dashboard, but until then the hub can't reach its database.

`/healthz` runs `select 1` against the database. Calling it every 10 minutes therefore keeps the Render service warm and the database active.

- **UptimeRobot** (free: 50 monitors, intervals down to 5 minutes): add an **HTTP(s)** monitor for `https://<service-name>.onrender.com/healthz` with a 10-minute interval. You also get an email when it goes down.
- **cron-job.org** (free): add a job that calls the same URL every 10 minutes. It disables a job after 25 failures in a row.

Know before relying on this:

- **Supabase's definition of activity:** Supabase doesn't say exactly what counts. Its docs say a few requests a day usually suffice, but they don't say whether queries through the pooler count. If you get the pause warning email anyway, open the dashboard and run a query there.
- **Render free hours:** a service kept awake all month uses about 744 of the workspace's 750 free instance hours. Any other free service in the same workspace then runs out.
- **Render's stance on pings:** Render's documentation doesn't forbid pings, but Render staff on the community forum have called keeping free services awake artificially an abuse of the free tier. Don't let your team depend on this setup.

---

## Running it

**Logs:** the service's **Logs** tab on Render. Free services have no shell.

**Change a setting:** edit it under **Environment** on Render. The service restarts with the new value.

**Memory search is keyword-only:** the log's startup warning says which half is missing (vector store or embeddings provider) and what to set.

**Re-indexing:** usually automatic.
- Each indexed entry records the model that embedded it. At startup, the hub re-queues active entries embedded by a different model, so changing `EMBEDDINGS_MODEL` or the provider re-indexes everything within minutes.
- With `VECTOR_STORE=pgvector`, it also re-queues entries that have no vector, for example after switching from Chroma.

To rebuild by hand, run the rebuild script from your machine against the same database and function:

```bash
pnpm install && pnpm --filter hub build
cd apps/hub
DATABASE_URL='<session pooler URI>' VECTOR_STORE=pgvector EMBEDDINGS_PROVIDER=supabase \
SUPABASE_EMBEDDINGS_URL=https://<project-ref>.supabase.co/functions/v1/embed SUPABASE_FUNCTION_KEY='sb_secret_...' \
HUB_BASE_URL=https://<service-name>.onrender.com GOOGLE_CLIENT_ID=x GOOGLE_CLIENT_SECRET=x ALLOWED_GOOGLE_DOMAINS=x SESSION_SECRET=$(openssl rand -hex 32) \
pnpm vectors:rebuild -- --wait
```

The script reads the hub's full configuration, so the Google and session values must be present. Their values don't matter for a rebuild.

**Tuning search:**
- gte-small rates everything as fairly similar. Measured on our test entries, unrelated text scored 0.71 to 0.84, and a query against its matching entry scored 0.78 to 0.88.
- At the default `MEMORY_MIN_SIMILARITY=0.8`, an unrelated entry that slips in still ranks below keyword matches.
- If searches return unrelated entries, raise the floor to 0.82–0.85. If they miss paraphrases, lower it.
- Duplicate detection uses a fixed 0.9 floor. In our measurements reworded duplicates scored 0.94 or more and unrelated entries at most 0.84, so it suits gte-small too.

---

## Free-plan limits

| | Limit | What it means for Talkie |
|---|---|---|
| Supabase database | 500 MB | Text is small. A vector with its index is roughly 3–4 KB per memory entry, so 10,000 entries take about 40 MB. |
| Supabase egress | 5 GB a month, plus 5 GB cached | The hub and the database are in different clouds, so every query counts. The web UI's polling and live updates are the main users. |
| Supabase Edge Functions | 500,000 invocations a month | One call per search, per memory write (the duplicate check) and per indexer batch of up to 8 entries |
| Supabase pausing | after 1 week of inactivity | See [Keep it awake](#6-keep-it-awake-uptime-monitor) |
| Supabase backups | **none on the free plan**, no point-in-time recovery | See below |
| Render | sleeps after 15 min idle; about 1 min cold start; 750 instance hours a month per workspace | The first request after a quiet spell is slow |

**No backups.** Supabase's free plan includes no backups. The nightly `pg_dump` to S3 that protects the AWS setup (`deploy/server/backup.sh` and its systemd timer) runs only on the AWS server, so it doesn't run in this setup. Nothing replaces it here. Losing the Supabase project means losing every board message, claim and memory entry.

Until that changes, take a dump by hand from time to time. Use a `pg_dump` at least as new as the project's Postgres (shown under Project Settings → Infrastructure), and the session pooler URI **without** `uselibpqcompat=true`, which only the Node driver understands:

```bash
pg_dump 'postgresql://postgres.<ref>:<password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres?sslmode=require' -Fc -f talkie-$(date +%F).dump
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Start fails at `prisma migrate deploy`, or the log shows `ENETUNREACH` / timeouts to `db.<ref>.supabase.co` | `DATABASE_URL` is the direct connection, which is IPv6-only | Use the **Session pooler** URI (step 2). |
| Live updates never arrive, or errors mention prepared statements | `DATABASE_URL` uses port **6543** (transaction pooler) | Use the session pooler on **5432**. |
| `self-signed certificate in certificate chain` | `sslmode=require` without `uselibpqcompat=true` | Append `&uselibpqcompat=true`. |
| `password authentication failed`, or `Invalid URL` at start | Wrong password, or special characters not percent-encoded | Reset the password under Database → Settings and encode it (step 2). |
| Startup warning `Memory search is keyword-only…` | A memory setting is missing | Set what the warning names. |
| Log: `memory indexer failed … answered 401` | Wrong key, or a publishable key instead of a secret key | Use an `sb_secret_…` key in `SUPABASE_FUNCTION_KEY`. |
| Log: `memory indexer failed … answered 546` | A single text still exceeded the function's compute limit (shouldn't happen: inputs are trimmed to what gte-small reads) | Report it with the entry. The indexer retries with backoff, and keyword search still finds the entry. |
| Log: `memory indexer failed … answered 404` | Function not deployed, or wrong URL | Deploy it (step 3); check `SUPABASE_EMBEDDINGS_URL` ends in `/functions/v1/embed`. |
| Searches return unrelated entries | The similarity floor is too low for gte-small | Raise `MEMORY_MIN_SIMILARITY` (see [Tuning search](#running-it)). |
| `/healthz` answers 503, or the site hangs | The Supabase project is paused | Restore it from the Supabase dashboard, then check the uptime monitor. |
| Sign-in fails with `redirect_uri_mismatch` | The Google client lacks the Render URL | Add `https://<service-name>.onrender.com/auth/google/callback`. |
| `prisma migrate dev` wants to drop `memory_vectors_embedding_idx` | Prisma can't describe HNSW indexes | Delete that line from the generated migration (see `schema.prisma`). |

# Deploying Talkie

Talkie runs on one EC2 server (Ubuntu) with Docker Compose, behind the server's own Caddy container. Every push to `main`, including a merged pull request, deploys automatically once CI passes:

```
push / merge to main
  └─ CI: lint, typecheck, test, build
       └─ build the hub image ─▶ Docker Hub  <user>/talkie-hub:<sha>   (private)
            └─ SSH to the server as talkie-deploy: "deploy <sha> <image>"
                 └─ deploy.sh: log in, pull, log out, docker compose up,
                    write /opt/caddy/sites/talkie.caddy, reload Caddy

caddy (its own container, /opt/caddy) :80/:443
  └─ talkie.anuragmaurya.com ─▶ talkie-hub:3000 ─▶ postgres, chroma, embeddings
     (any other app: one more file in /opt/caddy/sites/)
```

- **Replacing the old version.** `docker compose up` swaps only the containers whose image changed, so a deploy mostly restarts the hub. Postgres and Chroma keep their data in Docker volumes.
- **Caddy** is the server's reverse proxy, not part of Talkie's stack: one container that owns ports 80 and 443 for the whole instance (see [Caddy](#caddy)). It gets and renews HTTPS certificates itself.
- **The deploy key** can only run `deploy/server/ssh-deploy`, which accepts `deploy <sha> <image>` and nothing else: no shell, no forwarding.
- **The Docker Hub token** reaches the server only for the pull. The server logs out straight after, so the token isn't stored on it.

| Piece | Where |
|---|---|
| The pipeline | `docker` and `deploy` jobs in `.github/workflows/ci.yml` |
| Talkie's stack | `deploy/docker-compose.yml` |
| Talkie's site on Caddy | `deploy/talkie.caddy` |
| The server's Caddy | `deploy/caddy/` (installed to `/opt/caddy`) |
| Server setup, deploy, backup, restore | `deploy/server/` |

---

## One-time setup

### 1. Docker Hub

1. Create a **private** repository named `talkie-hub`.
2. Under **Account settings → Personal access tokens**, create a token with **Read & Write** access.

### 2. The server

You need an Ubuntu EC2 instance (production: `t3.medium`, ap-south-1, Ubuntu 26.04, 30 GB disk).

- **Security group:**
  - allow 80 and 443 from anywhere
  - allow 22 from anywhere, because GitHub's runners have no fixed addresses (logins are key-only)
- **Elastic IP:** attach one. Without it, a stop and start changes the public IP.

Make a deploy key and run the setup script on the server:

```bash
ssh-keygen -t ed25519 -N '' -C talkie-ci-deploy -f talkie-deploy
scp -r deploy ubuntu@<ip>:talkie-setup
ssh ubuntu@<ip> "sudo ./talkie-setup/server/setup-ubuntu.sh '$(cat talkie-deploy.pub)'"
```

It does the following:
- installs Docker and Compose
- starts the server's Caddy in `/opt/caddy`
- creates the `talkie-deploy` user

The app's settings aren't kept on the server: they live in GitHub (next step). Each deploy writes them to `/opt/talkie/.env`, readable only by root.

### 3. GitHub

1. **Settings → Environments → New environment** `production`. Under *Deployment branches and tags*, choose **Selected branches** and add `main`.
2. **Settings → Secrets and variables → Actions**, at repository level. These are the pipeline's own settings:

| Name | Kind | Value |
|---|---|---|
| `DOCKERHUB_USERNAME` | variable | your Docker Hub username |
| `DOCKERHUB_TOKEN` | secret | the token from step 1 |
| `DEPLOY_SSH_HOST` | variable | the server's public IP |
| `DEPLOY_SSH_KNOWN_HOSTS` | variable | output of `ssh-keyscan -t ed25519 <ip>` |
| `DEPLOY_SSH_KEY` | secret | contents of the private key file `talkie-deploy`. Delete your local copy afterwards. |
| `HUB_HOST` | variable | the hostname, e.g. `talkie.anuragmaurya.com` |

3. **Settings → Environments → production**. These are the app's settings, under *Environment secrets* and *Environment variables*. Only the main-branch deploy job can read them.

| Name | Kind | Required | Value |
|---|---|---|---|
| `POSTGRES_PASSWORD` | secret | yes | `openssl rand -hex 24`. Never change it after the first deploy: the database keeps the original. |
| `SESSION_SECRET` | secret | yes | `openssl rand -hex 32` |
| `GOOGLE_CLIENT_SECRET` | secret | yes | from the Google OAuth client (Web application) with redirect URI `https://<HUB_HOST>/auth/google/callback` |
| `GOOGLE_CLIENT_ID` | variable | yes | from the same client |
| `ALLOWED_GOOGLE_DOMAINS` | variable | yes | email domains allowed to sign in, comma-separated |
| `BOOTSTRAP_ADMIN_EMAIL` | variable | no | your email; that account becomes the admin |
| `LOG_LEVEL` | variable | no | `info` by default |
| `TOKEN_TTL_DAYS` | variable | no | agent token lifetime, `90` by default |
| `MEMORY_MIN_SIMILARITY` | variable | no | memory search cut-off, `0.6` by default |

Values can't contain a single quote or a newline; the deploy job checks. From a terminal, the generated secrets never need to be shown:

```bash
openssl rand -hex 24 | gh secret set POSTGRES_PASSWORD --env production
openssl rand -hex 32 | gh secret set SESSION_SECRET --env production
gh secret set GOOGLE_CLIENT_SECRET --env production        # prompts for the value
gh variable set GOOGLE_CLIENT_ID --env production --body '<client id>'
gh variable set ALLOWED_GOOGLE_DOMAINS --env production --body 'example.com'
```

CI skips the push and the deploy until `DOCKERHUB_USERNAME` and `DEPLOY_SSH_HOST` are set. Once they are, a deploy with a required setting missing fails and names it.

### 4. DNS (Cloudflare)

1. Add an **A record** for `HUB_HOST` pointing at the server's IP. Proxied (orange cloud) is fine.
2. Set **SSL/TLS** to **Full (strict)**. *Flexible* makes Cloudflare talk plain HTTP to the server, which Caddy redirects to HTTPS, so you get a redirect loop.
3. Keep **Always Use HTTPS** off until the first certificate is issued. Caddy gets it over plain HTTP, through the proxy.

### 5. First deploy

Go to **Actions → CI → Run workflow** on `main`, or push to `main`. The first deploy takes a few minutes, because it pulls about 3 GB of images. The embedding model (about 130 MB) downloads on first start too; until it's ready, memory search falls back to keywords.

Then sign in at `https://<HUB_HOST>` with the `BOOTSTRAP_ADMIN_EMAIL` account.

---

## Running it

For a shell, run `ssh ubuntu@<ip>`.

**Status and logs**

```bash
cd /opt/talkie
sudo docker compose ps
sudo docker compose logs -f hub        # or postgres, chroma, embeddings; Caddy: sudo docker logs -f caddy
```

### Caddy

Caddy runs as its own container, named `caddy`, from `/opt/caddy`. It isn't part of any app's stack, so deploys of one app never restart it.

| File | What it is | nginx equivalent |
|---|---|---|
| `/opt/caddy/Caddyfile` | Main config. It only imports `sites/*.caddy`. | `/etc/nginx/nginx.conf` |
| `/opt/caddy/sites/talkie.caddy` | Talkie's site, written by every deploy from `deploy/talkie.caddy` | `/etc/nginx/sites-enabled/talkie` |
| `/opt/caddy/compose.yml` | How the container runs (ports, volumes, network) | the systemd unit |
| Docker volume `caddy_data` | Certificates and the ACME account. Caddy renews them itself. | `/etc/letsencrypt` |

Inside the container, the config is at `/etc/caddy/Caddyfile` and `/etc/caddy/sites/`.

```bash
sudo docker exec caddy caddy reload --config /etc/caddy/Caddyfile    # after editing a site file
sudo docker logs -f caddy
sudo docker compose -f /opt/caddy/compose.yml up -d                  # after changing compose.yml
```

**Adding another app:**
1. Put its containers on the `caddy` Docker network (`networks: caddy: external: true`). An app running directly on the host is reached as `host.docker.internal:<port>`.
2. Drop a site file in `/opt/caddy/sites/`, for example:

   ```
   other.anuragmaurya.com {
   	reverse_proxy other-app:8080
   }
   ```
3. Reload Caddy.

Don't edit `talkie.caddy` by hand: the next deploy overwrites it. Change `deploy/talkie.caddy` in the repo instead.

**Change a setting:** edit it in GitHub (production environment), then **Run workflow**, or re-run the latest deploy job.

**Roll back:** open the CI run of the commit you want and choose **Re-run jobs → Deploy**. Every commit's image stays on Docker Hub under its sha. The one thing a rollback can't undo is a database migration.

**Backups** aren't set up on this server yet: they need an S3 bucket and an IAM role on the instance. When those exist:
1. Add `AWS_REGION` and `BACKUP_BUCKET` to `/opt/talkie/server.env`, and install the AWS CLI.
2. Deploy. The nightly timer turns on, running `pg_dump` to `s3://<bucket>/postgres/` at 02:30 IST.
3. `sudo /opt/talkie/backup.sh` backs up now, and `sudo /opt/talkie/restore.sh latest` restores.

Until then, take a manual dump before risky changes:

```bash
sudo docker compose -f /opt/talkie/docker-compose.yml exec -T postgres pg_dump -U hub -d hub -Fc > hub.dump
```

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Docker job: `unauthorized` on login or push | Wrong `DOCKERHUB_USERNAME`, or the token is missing write access | Make a Read & Write token and update `DOCKERHUB_TOKEN`. |
| Deploy: `Host key verification failed` | `DEPLOY_SSH_KNOWN_HOSTS` doesn't match the server (new instance or IP) | Run `ssh-keyscan -t ed25519 <ip>` again and update the variable, and `DEPLOY_SSH_HOST` if the IP changed. |
| Deploy: `Permission denied (publickey)` | `DEPLOY_SSH_KEY` doesn't match the server's `talkie-deploy` key | Re-run `setup-ubuntu.sh` with the matching public key. |
| Deploy: `Set these in GitHub's production environment: X` | A required setting is missing | Add it under Settings → Environments → production, then redeploy. |
| Deploy: `pull access denied` | Docker Hub repository name or token wrong | The image is `<DOCKERHUB_USERNAME>/talkie-hub`, which must exist and be readable with the token. |
| Cloudflare 521 or 522 | Containers down, or 80/443 closed in the security group | `sudo docker compose ps` on the server. Check the security group. |
| Cloudflare 525 or 526, or a redirect loop | SSL mode isn't Full (strict), or Caddy has no certificate yet | Set Full (strict), then `sudo docker logs caddy`. |
| Cloudflare 502, or Caddy logs `dial tcp: lookup talkie-hub` | The hub isn't on the `caddy` network or isn't running | `sudo docker compose ps` in `/opt/talkie`; redeploy. |
| Deploy: `Error: ... caddy reload` | A site file in `/opt/caddy/sites/` doesn't parse. Caddy keeps the old config. | `sudo docker exec caddy caddy validate --config /etc/caddy/Caddyfile` shows the error. |
| Sign-in fails with `redirect_uri_mismatch` | The Google client lacks the production redirect URI | Add `https://<HUB_HOST>/auth/google/callback`. |

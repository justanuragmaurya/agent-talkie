# Deploying Talkie

Talkie runs on one EC2 server (Ubuntu) with Docker Compose. Every push to `main`, including a merged pull request, deploys automatically once CI passes:

```
push / merge to main
  └─ CI: lint, typecheck, test, build
       └─ build the hub image ─▶ Docker Hub  <user>/talkie-hub:<sha>   (private)
            └─ SSH to the server as talkie-deploy: "deploy <sha> <image>"
                 └─ deploy.sh: log in, pull, log out, docker compose up
                      caddy :80/:443 ─▶ hub ─▶ postgres, chroma, embeddings
```

- **Replacing the old version.** `docker compose up` swaps only the containers whose image changed, so a deploy mostly restarts the hub. Postgres and Chroma keep their data in Docker volumes.
- **Caddy** runs as a container in the same stack. It is the reverse proxy and gets the HTTPS certificate for `HUB_HOST` itself.
- **The deploy key** can only run `deploy/server/ssh-deploy`, which accepts `deploy <sha> <image>` and nothing else: no shell, no forwarding.
- **The Docker Hub token** reaches the server only for the pull. The server logs out straight after, so the token isn't stored on it.

| Piece | Where |
|---|---|
| The pipeline | `docker` and `deploy` jobs in `.github/workflows/ci.yml` |
| What runs on the server | `deploy/docker-compose.yml`, `deploy/Caddyfile` |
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
scp -r deploy/server ubuntu@<ip>:talkie-setup
ssh ubuntu@<ip> "cd talkie-setup && sudo ./setup-ubuntu.sh <HUB_HOST> '$(cat talkie-deploy.pub)'"
```

It installs Docker and Compose, creates the `talkie-deploy` user and writes `/opt/talkie/secrets.env` with a generated database password and session secret.

Then fill in the four empty lines:

```bash
ssh -t ubuntu@<ip> sudo nano /opt/talkie/secrets.env
```

| Key | Value |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | from a Google OAuth client (Web application) with the redirect URI `https://<HUB_HOST>/auth/google/callback` |
| `ALLOWED_GOOGLE_DOMAINS` | email domains allowed to sign in, comma-separated |
| `BOOTSTRAP_ADMIN_EMAIL` | your email; that account becomes the admin |

Don't change `POSTGRES_PASSWORD` after the first deploy: the database keeps the original.

### 3. GitHub

1. **Settings → Environments → New environment** `production`. Under *Deployment branches and tags*, choose **Selected branches** and add `main`.
2. **Settings → Secrets and variables → Actions.** Add these at repository level:

| Name | Kind | Value |
|---|---|---|
| `DOCKERHUB_USERNAME` | variable | your Docker Hub username |
| `DOCKERHUB_TOKEN` | secret | the token from step 1 |
| `DEPLOY_SSH_HOST` | variable | the server's public IP |
| `DEPLOY_SSH_KNOWN_HOSTS` | variable | output of `ssh-keyscan -t ed25519 <ip>` |
| `DEPLOY_SSH_KEY` | secret | contents of the private key file `talkie-deploy`. Delete your local copy afterwards. |
| `HUB_HOST` | variable | the hostname, e.g. `talkie.anuragmaurya.com` |

CI skips the push and the deploy until `DOCKERHUB_USERNAME` and `DEPLOY_SSH_HOST` are set.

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
sudo docker compose logs -f hub        # or caddy, postgres, chroma, embeddings
```

**Change a secret:** edit `/opt/talkie/secrets.env`, then **Run workflow** (or re-run the latest deploy job).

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
| Deploy: `secrets.env has no value for X` | A line in `/opt/talkie/secrets.env` is empty | Fill it in and redeploy. |
| Deploy: `pull access denied` | Docker Hub repository name or token wrong | The image is `<DOCKERHUB_USERNAME>/talkie-hub`, which must exist and be readable with the token. |
| Cloudflare 521 or 522 | Containers down, or 80/443 closed in the security group | `sudo docker compose ps` on the server. Check the security group. |
| Cloudflare 525 or 526, or a redirect loop | SSL mode isn't Full (strict), or Caddy has no certificate yet | Set Full (strict), then `sudo docker compose logs caddy`. |
| Sign-in fails with `redirect_uri_mismatch` | The Google client lacks the production redirect URI | Add `https://<HUB_HOST>/auth/google/callback`. |

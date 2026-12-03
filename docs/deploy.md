# Deploying Talkie to AWS

Talkie runs on one EC2 server with Docker Compose. Deployment is automatic: every push to `main` that passes CI builds the hub image, pushes it to GitHub's container registry (private), and tells the server to run that version.

There are two ways to set the server up:

- **Your own server, deployed over SSH.** Any Ubuntu server you already have, no IAM roles needed, no backups. See [Your own server](#your-own-server-over-ssh). Production runs this way today.
- **The CloudFormation server, deployed over SSM.** The template creates everything, including nightly backups to S3, but needs IAM permissions. The rest of this page describes it.

```
push to main ─▶ CI: lint, test, build ─▶ image ghcr.io/<repo>-hub:<sha>
                                              │
GitHub Actions ── OIDC, no stored keys ──▶ AWS SSM ──▶ server: deploy.sh <sha>
                                                          ├─ deploy files from the repo at <sha>
                                                          ├─ .env from Parameter Store
                                                          └─ docker compose pull && up --wait
server, nightly 02:30 IST ── pg_dump ──▶ S3 bucket (30 days)
```

| Piece | Where |
|---|---|
| AWS resources (server, data volume, Elastic IP, backup bucket, roles) | `deploy/aws/talkie.yml` (CloudFormation) |
| What runs on the server | `deploy/docker-compose.yml`, `deploy/Caddyfile` |
| Deploy, backup and restore scripts | `deploy/server/` |
| The pipeline | the `docker` and `deploy` jobs in `.github/workflows/ci.yml` |

The server has no SSH. Use **Session Manager** (EC2 console → the instance → Connect) for a shell.

---

## CloudFormation server: one-time setup

About 30 minutes. Everything happens in the AWS console, GitHub and Google Cloud; no AWS CLI needed.

### 1. Create the AWS stack

1. In the AWS console, switch to **Asia Pacific (Mumbai) ap-south-1**.
2. Open **CloudFormation → Create stack → With new resources**. Choose **Upload a template file** and pick `deploy/aws/talkie.yml`.
3. Name the stack `talkie`. The defaults fit (`t3.medium`, 30 GB root, 20 GB data, 30 days of backups).
   - **GitHubOidcProviderArn:** leave empty, unless **IAM → Identity providers** already lists `token.actions.githubusercontent.com`. In that case paste its ARN, because an account can only have one.
4. Tick the IAM acknowledgement and create the stack. It takes about 5 minutes.
5. Open the stack's **Outputs** tab. You need `PublicIp`, `InstanceId`, `DeployRoleArn` and `Region` below.

### 2. Store the secrets in Parameter Store

Open **Systems Manager → Parameter Store → Create parameter**. Make both parameters with type **SecureString** and the default key.

**`/talkie/prod/env`** holds the app's environment, one `KEY=value` per line:

```
HUB_HOST=talkie.example.com
POSTGRES_PASSWORD=<openssl rand -hex 24>
GOOGLE_CLIENT_ID=<from Google Cloud>
GOOGLE_CLIENT_SECRET=<from Google Cloud>
ALLOWED_GOOGLE_DOMAINS=scalerailabs.com
BOOTSTRAP_ADMIN_EMAIL=<your email>
SESSION_SECRET=<openssl rand -hex 32>
LOG_LEVEL=info
```

- Leave out `HUB_IMAGE_REPO`, `HUB_VERSION` and `PG_DATA_PATH`: `deploy.sh` sets those.
- `POSTGRES_PASSWORD` can't be changed after the first deploy without also changing it inside Postgres, so pick it once.
- If the hostname isn't decided yet, use a placeholder. The app will run, but HTTPS won't work until the real name is set (see step 4).

**`/talkie/prod/ghcr-token`** is a token the server uses to pull the private image:
1. Create it at GitHub → Settings → Developer settings → **Personal access tokens (classic)**, signed in as the repo owner.
2. Select only the `read:packages` scope.
3. Give it an expiry you'll remember to renew, and note the date: when it expires, deploys fail at "docker login".

### 3. Configure GitHub

**Make the image private (once).** The first CI run on `main` creates the package `agent-talkie-hub`, and GitHub makes it public because the repo is public. Open https://github.com/users/justanuragmaurya/packages/container/agent-talkie-hub/settings, then **Danger Zone → Change visibility → Private**. It stays private for every later push. To check, an anonymous pull should now be refused:

```bash
docker logout ghcr.io; docker pull ghcr.io/justanuragmaurya/agent-talkie-hub:latest   # expect "denied"
```

Then, in the repo's **Settings**:

1. **Environments → New environment** named `production`. Under *Deployment branches and tags*, choose **Selected branches** and add `main`. The AWS role only trusts this environment.
2. **Secrets and variables → Actions → Variables** tab. Add these as **Repository** variables, not environment variables: the deploy job checks them before it enters the environment.

| Variable | Value |
|---|---|
| `AWS_REGION` | `ap-south-1` |
| `AWS_DEPLOY_ROLE_ARN` | stack output `DeployRoleArn` |
| `EC2_INSTANCE_ID` | stack output `InstanceId` |
| `HUB_HOST` | the hostname, e.g. `talkie.example.com`; leave unset until DNS is ready |

Until `EC2_INSTANCE_ID` is set, CI skips the deploy job, so this can be done in any order.

### 4. DNS and Google sign-in

Once the hostname is decided:

1. Add a DNS **A record** for it pointing at the stack output `PublicIp`.
2. In Google Cloud → APIs & Services → Credentials → your OAuth client, add the redirect URI `https://<HUB_HOST>/auth/google/callback`.
3. Put the hostname in `/talkie/prod/env` (`HUB_HOST=`) and in the `HUB_HOST` repo variable.
4. Redeploy (next step). Caddy gets the HTTPS certificate automatically as soon as DNS points at the server.

### 5. First deploy

Go to **Actions → CI → Run workflow** on `main`, or push to `main`. The deploy job:
- runs `deploy.sh` on the server and prints its output
- if `HUB_HOST` is set, waits for `https://<HUB_HOST>/healthz` to report the new commit

On a fresh server the first deploy takes a few minutes, because it pulls about 3 GB of images. The embedding model (about 130 MB) downloads on first start too; until it's ready, memory search falls back to keywords.

Then open `https://<HUB_HOST>` and sign in with the `BOOTSTRAP_ADMIN_EMAIL` account. It becomes the org admin.

---

## Your own server, over SSH

For an Ubuntu server you created yourself (production: `t3.medium` in ap-south-1, Ubuntu 26.04, behind Cloudflare). CI connects as the `talkie-deploy` user, whose key can only run `deploy <sha>` (`deploy/server/ssh-deploy`). The server pulls the image with the deploy job's own short-lived GitHub token, so no registry token is stored anywhere.

**Server, once.** Copy `deploy/server/` to the server and run, with the public half of a new deploy key:

```bash
ssh-keygen -t ed25519 -N '' -C talkie-ci-deploy -f talkie-deploy
scp -r deploy/server ubuntu@<ip>:talkie-setup
ssh ubuntu@<ip> "cd talkie-setup && sudo ./setup-ubuntu.sh <HUB_HOST> '$(cat talkie-deploy.pub)'"
```

It installs Docker, writes `/opt/talkie/secrets.env` with a generated database password and session secret, and creates the deploy user. Then fill in the Google lines:

```bash
ssh -t ubuntu@<ip> sudo nano /opt/talkie/secrets.env
```

**GitHub, once.** Create the `production` environment (as in step 3 below), then:

| Name | Kind | Value |
|---|---|---|
| `DEPLOY_SSH_KEY` | repository secret | contents of the private key `talkie-deploy`; then delete the local copy |
| `DEPLOY_SSH_HOST` | repository variable | the server's public IP |
| `DEPLOY_SSH_KNOWN_HOSTS` | repository variable | `ssh-keyscan -t ed25519 <ip>` output, checked against the key you saw on first login |
| `HUB_HOST` | repository variable | the hostname |

**Network.**
- The security group must allow 80 and 443 from anywhere, and 22 from anywhere, because GitHub's runners have no fixed addresses. Only key logins are possible.
- Give the instance an **Elastic IP**: a stop and start otherwise changes its public IP, and DNS and `DEPLOY_SSH_HOST` would point at nothing.

**Cloudflare.** With the DNS record proxied (orange cloud), set **SSL/TLS → Full (strict)**. Caddy gets a real certificate through the proxy, as long as Cloudflare doesn't redirect plain HTTP to HTTPS before the first one is issued, so leave *Always Use HTTPS* off until the site works. *Flexible* makes Cloudflare talk HTTP to the server, which Caddy redirects to HTTPS, in a loop.

**Deploy** with *Actions → CI → Run workflow*. Changing a secret: edit `/opt/talkie/secrets.env`, then re-run the deploy. Everything under [Running it](#running-it) applies, except backups: there are none on this server.

---

## Running it

All commands run in a Session Manager shell on the server.

**Status and logs**

```bash
cd /opt/talkie
sudo docker compose ps
sudo docker compose logs -f hub        # or caddy, postgres, chroma, embeddings
```

**Change a secret or setting:** edit `/talkie/prod/env` in Parameter Store, then re-run the latest CI run's deploy job, or use *Run workflow*.

**Roll back:** open the CI run of the commit you want in GitHub Actions and choose **Re-run jobs → deploy**. Each deploy runs exactly the image built for its commit. Images from the last week stay on the server, so a rollback doesn't need to pull. The one thing a rollback can't undo is a database migration: restore a backup taken before it instead.

**Backups**

The database is dumped to `s3://<BackupBucketName>/postgres/` nightly at 02:30 IST and kept 30 days. If the server was off at that time, the timer catches up when it comes back. Chroma isn't backed up: it's rebuilt from Postgres.

```bash
systemctl list-timers talkie-backup.timer    # next and last run
sudo journalctl -u talkie-backup -n 20       # last run's output
sudo /opt/talkie/backup.sh                   # back up now, e.g. before a risky change
sudo /opt/talkie/restore.sh --list           # what's in S3
```

**Restore**

```bash
sudo /opt/talkie/restore.sh latest           # or a key from --list
```

`restore.sh` does the following:
1. asks for confirmation
2. downloads the dump and checks it is readable
3. stops the hub
4. replaces the whole database in one transaction, so a failed restore changes nothing
5. starts the hub again
6. re-indexes memory into Chroma

Practise it once on a copy before you need it. The restore was drilled locally against a full dev database: row counts, generated search columns and extensions all came back identical, including when restoring over existing data.

**Server replaced**

A CloudFormation stack update replaces the instance when a newer Amazon Linux image is out, or when you change the instance type. The data volume and Elastic IP carry over: the new server attaches the volume itself once the old one is gone. The new server starts empty of containers, so run the deploy again afterwards.

**Costs (rough, ap-south-1)**

About $40 a month:
- mostly the `t3.medium` instance
- 50 GB of gp3 volumes
- the Elastic IP
- S3 storage, which costs cents

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Deploy job: `Could not assume role` | Environment or repo name doesn't match the role's trust policy | The job must run in the `production` environment of `justanuragmaurya/agent-talkie`. If the repo was renamed, update the stack's `GitHubRepo`. |
| Deploy job: `InvalidInstanceId` | SSM agent not registered yet, or wrong instance id | Wait 2 minutes after the stack finishes. Check *Systems Manager → Fleet Manager* lists the instance. |
| `deploy.sh`: `/talkie/prod/env has no value for X` | Missing line in the env parameter | Add it in Parameter Store and redeploy. |
| `deploy.sh`: `docker login` / `denied` | ghcr token expired or missing `read:packages` | Make a new token, update `/talkie/prod/ghcr-token`, redeploy. |
| Site unreachable, `healthz` check times out | DNS not pointing at `PublicIp` yet, or `HUB_HOST` mismatch | `dig +short <HUB_HOST>` should print `PublicIp`. Check `sudo docker compose logs caddy` for certificate errors. |
| Sign-in fails with `redirect_uri_mismatch` | Google client lacks the production redirect URI | Add `https://<HUB_HOST>/auth/google/callback`. |
| `talkie-backup` failed | Postgres down, or the bucket policy changed | `sudo journalctl -u talkie-backup`, then run `sudo /opt/talkie/backup.sh` by hand. |

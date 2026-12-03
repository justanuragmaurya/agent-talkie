#!/usr/bin/env bash
# Deploy one commit of Talkie on the server (docs/deploy.md). CI runs it as
# root through ssh-deploy, after pushing the image for that commit:
#   REGISTRY_USER=… REGISTRY_TOKEN=… deploy.sh <full commit sha> <image repo> <app.env
# The app's settings (KEY='value' lines) come on stdin, from GitHub's
# production environment; the server keeps them only in /opt/talkie/.env.
# It pulls <image repo>:<sha>, replaces the running containers, and points the
# server's shared Caddy (/opt/caddy, from setup-ubuntu.sh) at the hub.
# Re-running it with the same sha is safe; with an older sha it rolls back.
set -euo pipefail
# SSH forced commands and systemd services may run without HOME; docker needs it.
export HOME=${HOME:-/root}

usage="usage: deploy.sh <full commit sha> <image repo>"
sha=${1:?$usage}
image=${2:?$usage}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "Not a full commit sha: $sha" >&2; exit 2; }
[[ $image =~ ^[a-z0-9][a-z0-9._:/-]*$ ]] || { echo "Not an image repository: $image" >&2; exit 2; }
: "${REGISTRY_USER:?set REGISTRY_USER}" "${REGISTRY_TOKEN:?set REGISTRY_TOKEN}"

dir=${TALKIE_DIR:-/opt/talkie}
# GITHUB_REPO (written by setup-ubuntu.sh); BACKUP_BUCKET and AWS_REGION when backups are on.
# shellcheck source=/dev/null
source "$dir/server.env"
cd "$dir"

# Docker Hub when the repository names no registry host, e.g. user/talkie-hub.
first=${image%%/*}
registry=()
if [[ $image == */* && ( $first == *.* || $first == *:* ) ]]; then registry=("$first"); fi
tmp=$(mktemp -d)
trap 'docker logout "${registry[@]}" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT

# 1. The deploy files exactly as they are at this commit.
raw="https://raw.githubusercontent.com/$GITHUB_REPO/$sha/deploy"
for f in docker-compose.yml talkie.caddy server/backup.sh server/restore.sh server/talkie-backup.service server/talkie-backup.timer; do
  curl -fsSL --retry 3 "$raw/$f" -o "$tmp/${f##*/}"
done

# 2. The env file: the app's settings from stdin, then what this script owns.
(
  umask 077
  cat
  echo
  echo "HUB_IMAGE_REPO=$image"
  echo "HUB_VERSION=$sha"
) >"$tmp/.env"
for key in HUB_HOST POSTGRES_PASSWORD GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET ALLOWED_GOOGLE_DOMAINS SESSION_SECRET; do
  grep -Eq "^$key='?[^']" "$tmp/.env" || { echo "No value for $key: set it in GitHub's production environment" >&2; exit 1; }
done

install -m 600 "$tmp/.env" .env
install -m 644 "$tmp/docker-compose.yml" .
install -m 755 "$tmp/backup.sh" "$tmp/restore.sh" .
# Nightly backups only once a bucket is configured in server.env.
if [[ -n ${BACKUP_BUCKET:-} ]]; then
  install -m 644 "$tmp/talkie-backup.service" "$tmp/talkie-backup.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now talkie-backup.timer >/dev/null
fi

# 3. Pull the private image, log out so the token isn't left on disk, then
# replace whatever is running with this version.
printf '%s' "$REGISTRY_TOKEN" | docker login "${registry[@]}" --username "$REGISTRY_USER" --password-stdin >/dev/null
docker compose pull --quiet
docker logout "${registry[@]}" >/dev/null
docker network inspect caddy >/dev/null 2>&1 || docker network create caddy >/dev/null
docker compose up --detach --no-build --remove-orphans --wait --wait-timeout 300

# 4. Talkie's site on the shared Caddy. A reload that fails keeps the old
# config running and fails the deploy.
hub_host=$(grep '^HUB_HOST=' .env | tail -n 1 | cut -d= -f2- | tr -d "'\"")
[[ $hub_host =~ ^[A-Za-z0-9.-]+$ ]] || { echo "HUB_HOST is not a hostname: $hub_host" >&2; exit 1; }
caddy_dir=${CADDY_DIR:-/opt/caddy}
sed "s/__HUB_HOST__/$hub_host/" "$tmp/talkie.caddy" >"$tmp/site.caddy"
install -m 644 "$tmp/site.caddy" "$caddy_dir/sites/talkie.caddy"
docker exec caddy caddy reload --config /etc/caddy/Caddyfile

# Keep a week of old images so a rollback is quick.
docker image prune --all --force --filter "until=168h" >/dev/null

echo "Deployed $image:$sha"
docker compose ps --format 'table {{.Service}}\t{{.Status}}'

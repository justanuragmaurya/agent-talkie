#!/usr/bin/env bash
# Deploy one commit of Talkie on the server (docs/deploy.md). CI runs it as
# root after the image for that commit is pushed, over SSM on the
# CloudFormation server or through ssh-deploy on any other host:
#   deploy.sh <full commit sha>
# Re-running it with the same sha is safe; with an older sha it rolls back.
set -euo pipefail
# SSM commands and systemd services may run without HOME; docker and aws need it.
export HOME=${HOME:-/root}

sha=${1:?usage: deploy.sh <full commit sha>}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "Not a full commit sha: $sha" >&2; exit 2; }

dir=${TALKIE_DIR:-/opt/talkie}
# GITHUB_REPO and IMAGE_REPO always. The CloudFormation user data also sets
# AWS_REGION, PARAM_PREFIX, BACKUP_BUCKET and DATA_DIR; setup-ubuntu.sh doesn't.
# shellcheck source=/dev/null
source "$dir/server.env"
cd "$dir"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# 1. The deploy files exactly as they are at this commit.
raw="https://raw.githubusercontent.com/$GITHUB_REPO/$sha/deploy"
for f in docker-compose.yml Caddyfile server/backup.sh server/restore.sh server/talkie-backup.service server/talkie-backup.timer; do
  curl -fsSL --retry 3 "$raw/$f" -o "$tmp/${f##*/}"
done

# 2. The env file: the secrets, then what this script owns. Secrets come from
# Parameter Store when PARAM_PREFIX is set, otherwise from secrets.env here.
param() {
  aws ssm get-parameter --region "$AWS_REGION" --name "$PARAM_PREFIX/$1" --with-decryption --query Parameter.Value --output text
}
if [[ -n ${PARAM_PREFIX:-} ]]; then
  source_name="$PARAM_PREFIX/env"
  secrets() { param env; }
else
  source_name="$dir/secrets.env"
  secrets() { cat "$dir/secrets.env"; }
fi
{
  secrets
  echo
  echo "HUB_IMAGE_REPO=$IMAGE_REPO"
  echo "HUB_VERSION=$sha"
  [[ -z ${DATA_DIR:-} ]] || echo "PG_DATA_PATH=$DATA_DIR/postgres"
} >"$tmp/.env"
for key in HUB_HOST POSTGRES_PASSWORD GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET ALLOWED_GOOGLE_DOMAINS SESSION_SECRET; do
  grep -q "^$key=." "$tmp/.env" || { echo "$source_name has no value for $key" >&2; exit 1; }
done

install -m 600 "$tmp/.env" .env
install -m 644 "$tmp/docker-compose.yml" "$tmp/Caddyfile" .
install -m 755 "$tmp/backup.sh" "$tmp/restore.sh" .
# Nightly backups need a bucket, which only the CloudFormation server has.
if [[ -n ${BACKUP_BUCKET:-} ]]; then
  install -m 644 "$tmp/talkie-backup.service" "$tmp/talkie-backup.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now talkie-backup.timer >/dev/null
fi

# 3. Pull the private image, then roll forward. The registry token is CI's
# short-lived one (GHCR_TOKEN, from ssh-deploy) or a read-only one in
# Parameter Store; either way it isn't left on disk.
token=${GHCR_TOKEN:-}
[[ -n $token || -z ${PARAM_PREFIX:-} ]] || token=$(param ghcr-token)
[[ -n $token ]] || { echo "No registry token: pass GHCR_TOKEN" >&2; exit 1; }
printf '%s' "$token" | docker login ghcr.io --username "${GITHUB_REPO%%/*}" --password-stdin >/dev/null
docker compose pull --quiet
docker logout ghcr.io >/dev/null
docker compose up --detach --no-build --remove-orphans --wait --wait-timeout 300

# Keep a week of old images so a rollback doesn't need to pull.
docker image prune --all --force --filter "until=168h" >/dev/null

echo "Deployed $sha"
docker compose ps --format 'table {{.Service}}\t{{.Status}}'

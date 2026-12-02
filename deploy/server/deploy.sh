#!/usr/bin/env bash
# Deploy one commit of Talkie on the AWS server (docs/deploy.md). CI runs it
# as root over SSM after the image for that commit is pushed:
#   deploy.sh <full commit sha>
# Re-running it with the same sha is safe; with an older sha it rolls back.
set -euo pipefail
# SSM commands and systemd services may run without HOME; docker and aws need it.
export HOME=${HOME:-/root}

sha=${1:?usage: deploy.sh <full commit sha>}
[[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "Not a full commit sha: $sha" >&2; exit 2; }

dir=${TALKIE_DIR:-/opt/talkie}
# AWS_REGION, BACKUP_BUCKET, PARAM_PREFIX, GITHUB_REPO, IMAGE_REPO, DATA_DIR (written by the CloudFormation user data)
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

# 2. The env file: secrets from Parameter Store, then what this script owns.
param() {
  aws ssm get-parameter --region "$AWS_REGION" --name "$PARAM_PREFIX/$1" --with-decryption --query Parameter.Value --output text
}
{
  param env
  echo
  echo "HUB_IMAGE_REPO=$IMAGE_REPO"
  echo "HUB_VERSION=$sha"
  echo "PG_DATA_PATH=$DATA_DIR/postgres"
} >"$tmp/.env"
for key in HUB_HOST POSTGRES_PASSWORD GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET ALLOWED_GOOGLE_DOMAINS SESSION_SECRET; do
  grep -q "^$key=." "$tmp/.env" || { echo "$PARAM_PREFIX/env has no value for $key" >&2; exit 1; }
done

install -m 600 "$tmp/.env" .env
install -m 644 "$tmp/docker-compose.yml" "$tmp/Caddyfile" .
install -m 755 "$tmp/backup.sh" "$tmp/restore.sh" .
install -m 644 "$tmp/talkie-backup.service" "$tmp/talkie-backup.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now talkie-backup.timer >/dev/null

# 3. Pull the private image with the read-only token, then roll forward.
param ghcr-token | docker login ghcr.io --username "${GITHUB_REPO%%/*}" --password-stdin >/dev/null
docker compose pull --quiet
docker compose up --detach --no-build --remove-orphans --wait --wait-timeout 300

# Keep a week of old images so a rollback doesn't need to pull.
docker image prune --all --force --filter "until=168h" >/dev/null

echo "Deployed $sha"
docker compose ps --format 'table {{.Service}}\t{{.Status}}'

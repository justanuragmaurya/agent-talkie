#!/usr/bin/env bash
# Restore Talkie's database from an S3 backup, then rebuild the vector index
# (docs/deploy.md). Replaces everything in the database.
#   sudo /opt/talkie/restore.sh latest
#   sudo /opt/talkie/restore.sh postgres/hub-2026-12-03T210000Z.dump
#   sudo /opt/talkie/restore.sh --list
# Add --yes to skip the confirmation prompt.
set -euo pipefail
# systemd services and SSH forced commands may run without HOME; docker and aws need it.
export HOME=${HOME:-/root}

dir=${TALKIE_DIR:-/opt/talkie}
db=${TALKIE_DB:-hub}
# shellcheck source=/dev/null
source "$dir/server.env"
cd "$dir"

list() {
  aws s3api list-objects-v2 --region "$AWS_REGION" --bucket "$BACKUP_BUCKET" --prefix "postgres/$db-" \
    --query 'Contents[].Key' --output text | tr '\t' '\n' | { grep -v -e '^None$' -e '^$' || true; } | sort
}

which=${1:?usage: restore.sh latest|<s3 key>|--list [--yes]}
yes=${2:-}
if [[ $which == --list ]]; then
  list
  exit 0
fi
if [[ $which == latest ]]; then
  which=$(list | tail -n 1)
  [[ -n $which ]] || { echo "No backups in s3://$BACKUP_BUCKET/postgres/" >&2; exit 1; }
fi

if [[ $yes != --yes ]]; then
  read -r -p "Replace ALL data in database '$db' with s3://$BACKUP_BUCKET/$which? Type 'restore' to continue: " answer
  [[ $answer == restore ]] || { echo "Cancelled."; exit 1; }
fi

tmp=$(mktemp -d "${TMPDIR:-/var/tmp}/talkie-restore.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
aws s3 cp "s3://$BACKUP_BUCKET/$which" "$tmp/restore.dump" --region "$AWS_REGION" --only-show-errors
docker compose exec -T postgres pg_restore --list <"$tmp/restore.dump" >/dev/null

# Stop the app while the database is replaced, when this stack runs it.
has_hub=$(docker compose config --services | grep -qx hub && echo yes || echo no)
[[ $has_hub == yes ]] && docker compose stop hub caddy

docker compose exec -T postgres pg_restore --username hub --dbname "$db" \
  --clean --if-exists --no-owner --single-transaction <"$tmp/restore.dump"
echo "Restored $db from $which"

if [[ $has_hub == yes ]]; then
  docker compose up --detach --no-build --wait --wait-timeout 300
  # Chroma isn't backed up: re-index every project's memory from Postgres.
  docker compose exec -T hub node dist/vectors/rebuild.js --wait
fi

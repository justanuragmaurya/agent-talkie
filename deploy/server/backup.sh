#!/usr/bin/env bash
# Dump Talkie's Postgres database to S3 (docs/deploy.md). Runs nightly from
# talkie-backup.timer; run it by hand before risky changes:
#   sudo /opt/talkie/backup.sh
# Chroma is not backed up: restore.sh rebuilds it from Postgres.
set -euo pipefail
# systemd services and SSH forced commands may run without HOME; docker and aws need it.
export HOME=${HOME:-/root}

dir=${TALKIE_DIR:-/opt/talkie}
db=${TALKIE_DB:-hub}
# shellcheck source=/dev/null
source "$dir/server.env"
cd "$dir"

tmp=$(mktemp -d "${TMPDIR:-/var/tmp}/talkie-backup.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
dump="$tmp/$db.dump"

# Dump to a file first, so a failed dump never replaces a good one in S3.
docker compose exec -T postgres pg_dump --username hub --dbname "$db" --format custom >"$dump"
# A dump pg_restore can't read is a failed backup.
docker compose exec -T postgres pg_restore --list <"$dump" >/dev/null

key="postgres/$db-$(date -u +%Y-%m-%dT%H%M%SZ).dump"
aws s3 cp "$dump" "s3://$BACKUP_BUCKET/$key" --region "$AWS_REGION" --only-show-errors
echo "Backed up $db ($(du -h "$dump" | cut -f1)) to s3://$BACKUP_BUCKET/$key"

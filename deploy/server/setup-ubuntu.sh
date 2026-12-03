#!/usr/bin/env bash
# One-time setup of an Ubuntu server for Talkie, which CI then deploys to over
# SSH (docs/deploy.md). Copy the repo's deploy/ folder over, then run as root:
#   sudo ./server/setup-ubuntu.sh '<CI deploy public key>' [owner/repo]
# Safe to re-run: it keeps Caddy's site files. The app's settings live in
# GitHub and arrive with each deploy.
set -euo pipefail

pubkey=${1:?usage: setup-ubuntu.sh <deploy public key> [owner/repo]}
repo=${2:-justanuragmaurya/agent-talkie}
here=$(cd "$(dirname "$0")" && pwd)
dir=/opt/talkie
user=talkie-deploy

# 1. Docker and Compose from Ubuntu's own archive.
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q docker.io docker-compose-v2 curl
systemctl enable --now docker

# 2. The server's shared Caddy: its own container in /opt/caddy, owning ports
# 80 and 443 for every app on this server. Sites go in /opt/caddy/sites/.
install -d -m 755 /opt/caddy /opt/caddy/sites
install -m 644 "$here/../caddy/compose.yml" "$here/../caddy/Caddyfile" /opt/caddy/
docker network inspect caddy >/dev/null 2>&1 || docker network create caddy >/dev/null
docker compose -f /opt/caddy/compose.yml up --detach

# 3. Where the Talkie stack lives.
install -d -m 700 "$dir"
cat >"$dir/server.env" <<EOF
GITHUB_REPO=$repo
EOF
chmod 600 "$dir/server.env"

# 4. The deploy user: its key can only run ssh-deploy, as root.
install -m 755 -o root -g root "$here/ssh-deploy" "$dir/ssh-deploy"
id "$user" >/dev/null 2>&1 || useradd --system --create-home --shell /bin/sh "$user"
home=$(getent passwd "$user" | cut -d: -f6)
install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
echo "restrict,command=\"sudo -n $dir/ssh-deploy\" $pubkey" >"$home/.ssh/authorized_keys"
chown "$user:$user" "$home/.ssh/authorized_keys"
chmod 600 "$home/.ssh/authorized_keys"
sudoers=$(mktemp)
cat >"$sudoers" <<EOF
Defaults!$dir/ssh-deploy env_keep += "SSH_ORIGINAL_COMMAND"
$user ALL=(root) NOPASSWD: $dir/ssh-deploy
EOF
visudo -cf "$sudoers" >/dev/null
install -m 440 "$sudoers" /etc/sudoers.d/talkie-deploy
rm -f "$sudoers"

echo "Ready. Next: set the app's settings in GitHub, then run the CI deploy."

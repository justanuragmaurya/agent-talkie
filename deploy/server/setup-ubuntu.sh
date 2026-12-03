#!/usr/bin/env bash
# One-time setup of an existing Ubuntu server for Talkie, deployed by CI over
# SSH (docs/deploy.md, "Your own server"). Run as root from this directory:
#   sudo ./setup-ubuntu.sh <hub hostname> '<CI deploy public key>' [owner/repo]
# Safe to re-run: it keeps an existing secrets.env.
set -euo pipefail

host=${1:?usage: setup-ubuntu.sh <hub hostname> <deploy public key> [owner/repo]}
pubkey=${2:?usage: setup-ubuntu.sh <hub hostname> <deploy public key> [owner/repo]}
repo=${3:-justanuragmaurya/agent-talkie}
here=$(cd "$(dirname "$0")" && pwd)
dir=/opt/talkie
user=talkie-deploy

# 1. Docker and Compose from Ubuntu's own archive.
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q docker.io docker-compose-v2 curl
systemctl enable --now docker

# 2. Where the stack lives.
install -d -m 700 "$dir"
cat >"$dir/server.env" <<EOF
GITHUB_REPO=$repo
IMAGE_REPO=ghcr.io/$repo-hub
EOF
chmod 600 "$dir/server.env"

# 3. The app's secrets. Generated ones are filled in; Google ones are yours.
if [[ ! -f $dir/secrets.env ]]; then
  umask 077
  cat >"$dir/secrets.env" <<EOF
HUB_HOST=$host
POSTGRES_PASSWORD=$(openssl rand -hex 24)
SESSION_SECRET=$(openssl rand -hex 32)
LOG_LEVEL=info
# Fill these in, then deploy. Redirect URI: https://$host/auth/google/callback
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
ALLOWED_GOOGLE_DOMAINS=
BOOTSTRAP_ADMIN_EMAIL=
EOF
  umask 022
fi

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

echo "Ready. Next: fill in $dir/secrets.env, then run the CI deploy."

#!/usr/bin/env bash
# Prepares a new Ubuntu server for the test copy (docs/staging-steps.md, step 6). Run once, as root:
#   bash /opt/tably/infra/staging/prepare-server.sh
# It installs Docker from Docker's own packages, lets in SSH only (with a key, never a password), switches on automatic
# security updates and adds swap space. Running it again changes nothing.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo 'Run this as root' >&2; exit 1; }
. /etc/os-release
[ "$ID" = ubuntu ] || { echo "This is for Ubuntu, not $ID" >&2; exit 1; }
# Without a key, switching passwords off would lock everybody out.
[ -s /root/.ssh/authorized_keys ] || { echo 'There is no SSH key on this server: make it again with your key added' >&2; exit 1; }

export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl git openssl ufw unattended-upgrades

if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" >/etc/apt/sources.list.d/docker.list
  apt-get update -q
  apt-get install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker

# The tunnel connects out, so nothing but SSH has to come in.
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw --force enable

printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' >/etc/ssh/sshd_config.d/00-tably.conf
sshd -t
systemctl reload ssh

printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' >/etc/apt/apt.conf.d/20auto-upgrades

if [ "$(swapon --show --noheadings | wc -l)" = 0 ]; then
  fallocate -l 4G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

docker compose version
echo 'The server is ready.'

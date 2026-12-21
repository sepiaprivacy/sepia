#!/usr/bin/env bash
# Prepare a fresh Lightsail Ubuntu 24.04 LTS instance for Broker Hub. Idempotent: safe to run again.
# Terraform passes this file as the instance's launch script (runs as root on first boot). By hand:
#   scp deploy/bootstrap.sh ubuntu@<ip>: && ssh ubuntu@<ip> sudo bash bootstrap.sh
# Does: Docker Engine + Compose plugin, Docker log rotation, 2 GB swap, firewall (22/80/443 only),
# unattended security upgrades, /opt/brokerhub owned by the deploy user.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

DEPLOY_USER="${DEPLOY_USER:-ubuntu}"
APP_DIR="${APP_DIR:-/opt/brokerhub}"
SWAP_SIZE="${SWAP_SIZE:-2G}"

[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo bash $0)" >&2; exit 1; }
log() { echo "bootstrap: $*"; }

# ── packages ──────────────────────────────────────────────────────────────────────────────────────
log "apt packages"
apt-get update -y
apt-get install -y ca-certificates curl gnupg ufw unattended-upgrades apt-listchanges fail2ban

# ── Docker Engine from Docker's apt repository ────────────────────────────────────────────────────
if ! command -v docker >/dev/null 2>&1; then
  log "installing Docker"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

# Log rotation for every container (compose files also set it per service).
mkdir -p /etc/docker
cat > /etc/docker/daemon.json <<'JSON'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "5" },
  "live-restore": true
}
JSON
systemctl enable docker
systemctl restart docker
grep -qw docker <<< "$(id -nG "$DEPLOY_USER")" || usermod -aG docker "$DEPLOY_USER"

# ── swap: lets Chromium spikes page out instead of OOM-killing things on a 2 GB box ───────────────
if ! grep -q /swapfile <<< "$(swapon --show)"; then
  log "creating ${SWAP_SIZE} swap"
  fallocate -l "$SWAP_SIZE" /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
cat > /etc/sysctl.d/99-brokerhub.conf <<'SYSCTL'
vm.swappiness=10
SYSCTL
sysctl --system >/dev/null

# ── firewall: 22, 80, 443 only (the Lightsail firewall from Terraform does the same at the edge) ───
log "firewall"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

# SSH: keys only.
if [ -d /etc/ssh/sshd_config.d ]; then
  cat > /etc/ssh/sshd_config.d/99-brokerhub.conf <<'SSH'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
SSH
  systemctl reload ssh 2>/dev/null || systemctl reload sshd 2>/dev/null || true
fi
systemctl enable --now fail2ban

# ── unattended security upgrades, with a reboot window at 04:30 UTC if a kernel update needs it ─────
log "unattended upgrades"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
APT
cat > /etc/apt/apt.conf.d/52brokerhub-unattended <<'APT'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
APT
systemctl enable --now unattended-upgrades

# Journal size cap.
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=200M\n' > /etc/systemd/journald.conf.d/99-brokerhub.conf
systemctl restart systemd-journald

# ── app directory ─────────────────────────────────────────────────────────────────────────────────
mkdir -p "$APP_DIR"
chown "$DEPLOY_USER:$DEPLOY_USER" "$APP_DIR"
chmod 750 "$APP_DIR"

log "done. Next: put .env in $APP_DIR (see docs/deploy.md) and push to main, or run deploy.sh there."

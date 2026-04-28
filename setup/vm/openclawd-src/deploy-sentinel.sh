#!/usr/bin/env bash
# ─── OpenClawd Sentinel: Pi Setup Script ──────────────────────────────────────
# Run this on your Raspberry Pi 5 once to deploy OpenClawd in Sentinel mode.
#
# Usage:
#   curl -fsSL <your-raw-url>/deploy-sentinel.sh | bash
# OR
#   chmod +x deploy-sentinel.sh && ./deploy-sentinel.sh
#
# What it does:
#   1. Installs Docker + Node.js if missing
#   2. Clones / updates the openclawd-refined repo
#   3. Prompts you to fill in .env if it doesn't exist
#   4. Installs + starts the host bridge service (WoL relay)
#   5. Builds and starts the sentinel container
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

# ── Config ────────────────────────────────────────────────────────────────────
REPO_URL="${REPO_URL:-}"                         # Set to your git remote URL
INSTALL_DIR="${INSTALL_DIR:-/home/pi/openclawd}" # Where to clone/copy files
BRIDGE_PORT="${BRIDGE_PORT:-7755}"
CONTAINER_PORT="${CONTAINER_PORT:-3000}"

YELLOW='\033[1;33m'
GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'

log()  { echo -e "${GREEN}[sentinel-setup]${NC} $*"; }
warn() { echo -e "${YELLOW}[sentinel-setup]${NC} $*"; }
err()  { echo -e "${RED}[sentinel-setup]${NC} $*" >&2; }

require() { command -v "$1" &>/dev/null; }

# ── 1. Install Docker ─────────────────────────────────────────────────────────
if ! require docker; then
  log "Installing Docker..."
  curl -fsSL https://get.docker.com | sh
  sudo usermod -aG docker "$USER"
  log "Docker installed. NOTE: You may need to log out and back in for group to apply."
else
  log "Docker already installed ($(docker --version))"
fi

# ── 2. Install Node.js 20 (for bridge service) ───────────────────────────────
if ! require node || [[ "$(node --version | cut -d. -f1 | tr -d 'v')" -lt 20 ]]; then
  log "Installing Node.js 20 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  log "Node.js already installed ($(node --version))"
fi

# ── 3. Get the code ───────────────────────────────────────────────────────────
if [[ -n "$REPO_URL" ]]; then
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    log "Updating existing repo at $INSTALL_DIR..."
    git -C "$INSTALL_DIR" pull --rebase
  else
    log "Cloning $REPO_URL → $INSTALL_DIR..."
    git clone "$REPO_URL" "$INSTALL_DIR"
  fi
elif [[ -d "$INSTALL_DIR/src" ]]; then
  log "Using existing files at $INSTALL_DIR"
else
  err "No REPO_URL set and no files found at $INSTALL_DIR."
  err "Either set REPO_URL=https://github.com/you/openclawd-refined.git before running,"
  err "or copy the openclawd-refined directory to $INSTALL_DIR first."
  exit 1
fi

cd "$INSTALL_DIR"

# ── 4. Configure .env ─────────────────────────────────────────────────────────
if [[ ! -f .env ]]; then
  warn ".env not found — creating from template..."
  cp .env.example .env

  echo ""
  warn "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  warn "You MUST edit .env before the service will work correctly."
  warn "Required sentinel values:"
  warn "  OPENCLAWD_MODE=sentinel"
  warn "  GLM_API_KEY=<your Z.AI key>"
  warn "  TELEGRAM_BOT_TOKEN=<your bot token>"
  warn "  TELEGRAM_ALLOWED_USER_IDS=<your Telegram user ID>"
  warn "  WORKSTATION_IP=<ThinkStation LAN IP>"
  warn "  WORKSTATION_URL=<http://100.x.x.x:3000>  (Tailscale preferred)"
  warn "  WORKSTATION_MAC=<AA:BB:CC:DD:EE:FF>"
  warn "  MEMORY_SYNC_SECRET=<long random secret — same on both machines>"
  warn "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo ""

  read -rp "Open .env in nano now? [Y/n] " choice
  choice="${choice:-Y}"
  if [[ "$choice" =~ ^[Yy]$ ]]; then
    nano .env
  fi
fi

# Validate the single most critical value
if ! grep -q "^OPENCLAWD_MODE=sentinel" .env; then
  warn "Adding OPENCLAWD_MODE=sentinel to .env..."
  echo "OPENCLAWD_MODE=sentinel" >> .env
fi

# ── 5. Install host bridge systemd service ────────────────────────────────────
log "Installing host bridge service (WoL relay)..."

# Render a final service file with correct paths and user
CURRENT_USER="$(whoami)"
BRIDGE_EXEC="$(which node) ${INSTALL_DIR}/bridge/bridge.mjs"

sudo tee /etc/systemd/system/openclawd-bridge.service > /dev/null <<EOF
[Unit]
Description=OpenClawd Sentinel Host Bridge (WoL relay)
After=network.target
StartLimitIntervalSec=60
StartLimitBurst=3

[Service]
Type=simple
User=${CURRENT_USER}
WorkingDirectory=${INSTALL_DIR}
ExecStart=${BRIDGE_EXEC}
Restart=always
RestartSec=5
Environment=BRIDGE_PORT=${BRIDGE_PORT}
StandardOutput=journal
StandardError=journal
SyslogIdentifier=openclawd-bridge

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable openclawd-bridge
sudo systemctl restart openclawd-bridge

sleep 2
if sudo systemctl is-active --quiet openclawd-bridge; then
  log "✓ Bridge service is running on port ${BRIDGE_PORT}"
else
  err "Bridge service failed to start. Check: sudo journalctl -u openclawd-bridge -n 50"
fi

# ── 6. Build & start sentinel container ───────────────────────────────────────
log "Building sentinel Docker image (this may take a few minutes on first run)..."
docker compose -f docker-compose.sentinel.yml build

log "Starting sentinel container..."
docker compose -f docker-compose.sentinel.yml up -d

sleep 5
if docker ps | grep -q "openclawd-sentinel"; then
  log "✓ Sentinel container is running"
  log ""
  log "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  log "  OpenClawd Sentinel is live!"
  log "  Dashboard: http://$(hostname -I | awk '{print $1}'):${CONTAINER_PORT}"
  log "  Health:    http://$(hostname -I | awk '{print $1}'):${CONTAINER_PORT}/health"
  log "  Logs:      docker compose -f docker-compose.sentinel.yml logs -f"
  log "  Bridge:    sudo journalctl -u openclawd-bridge -f"
  log "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
else
  err "Container failed to start. Check: docker compose -f docker-compose.sentinel.yml logs"
  exit 1
fi

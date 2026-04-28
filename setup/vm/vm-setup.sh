#!/usr/bin/env bash
# vm-setup.sh — Run inside the VM after files are transferred
# Assumes project files are already at ~/openclawd-src/
set -e

GREEN='\033[0;32m'; CYAN='\033[0;36m'; RED='\033[0;31m'; NC='\033[0m'
log() { echo -e "${CYAN}[setup] $1${NC}"; }
ok()  { echo -e "${GREEN}[OK] $1${NC}"; }
err() { echo -e "${RED}[ERROR] $1${NC}"; exit 1; }

WHOAMI=$(whoami)
SRC_DIR="/home/${WHOAMI}/openclawd-src"
DEST_DIR="/opt/openclawd"

[ -d "$SRC_DIR" ] || err "Project source not found at $SRC_DIR — run transfer-to-vm.ps1 from Windows first"

log "System update..."
sudo apt-get update -qq && sudo apt-get upgrade -y -qq
ok "System updated"

log "Installing Node.js 20 LTS..."
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - > /dev/null 2>&1
sudo apt-get install -y nodejs > /dev/null 2>&1
ok "Node.js $(node --version)"

log "Installing Tailscale..."
curl -fsSL https://tailscale.com/install.sh | sh > /dev/null 2>&1
ok "Tailscale installed"

log "Moving project to /opt/openclawd..."
sudo mkdir -p $DEST_DIR
sudo cp -r ${SRC_DIR}/. $DEST_DIR/
sudo chown -R ${WHOAMI}:${WHOAMI} $DEST_DIR
ok "Files in place"

cd $DEST_DIR

log "npm install..."
npm install --omit=dev > /dev/null 2>&1
ok "Dependencies installed"

log "Building TypeScript..."
node node_modules/typescript/bin/tsc --skipLibCheck 2>&1 | tail -5 || true

if [ -f "dist/server.js" ]; then
    ok "dist/server.js built"
    EXEC_START="/usr/bin/node /opt/openclawd/dist/server.js"
else
    log "tsc errors — using tsx fallback"
    EXEC_START="/opt/openclawd/node_modules/.bin/tsx /opt/openclawd/src/server.ts"
fi

log "Writing .env..."
sudo tee /opt/openclawd/.env > /dev/null << 'ENVEOF'
OPENCLAWD_PORT=3002
OPENCLAWD_HOST=0.0.0.0
OPENCLAWD_HOST_PORT=3002
NODE_ENV=production
OPENCLAWD_CONFIGURED=true
OPENCLAWD_MODEL=claude-sonnet-4-20250514
CLAUDE_RUNNER_SECURITY=moderate
OPENCLAWD_TIMEOUT=300000
OPENCLAWD_MAX_RETRIES=3
OPENCLAWD_MODE=workstation
BRIDGE_URL=http://192.168.1.54:7755
TELEGRAM_BOT_TOKEN=8664136304:AAHnmJ9fnTFfIvidaq4vdUiTsavOXhv2J8M
TELEGRAM_ALLOWED_USER_IDS=1604550705
MEMORY_SYNC_SECRET=34cbc4709b14be116b5e6ffd6ae5c57477a2baf34fe7d6671c38024699f442b6
ENVEOF
ok ".env written"

log "Creating systemd service..."
sudo tee /etc/systemd/system/openclawd.service > /dev/null << EOF
[Unit]
Description=OpenClawd AI Agent Server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${WHOAMI}
WorkingDirectory=/opt/openclawd
ExecStart=${EXEC_START}
EnvironmentFile=/opt/openclawd/.env
Environment=HOME=/home/${WHOAMI}
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal
SyslogIdentifier=openclawd

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable openclawd
ok "systemd service enabled"

log "Installing Claude Code CLI..."
npm install -g @anthropic-ai/claude-code > /dev/null 2>&1
ok "Claude Code CLI: $(claude --version 2>/dev/null | head -1)"

log "Configuring firewall..."
sudo ufw allow ssh > /dev/null 2>&1
sudo ufw allow 3002/tcp > /dev/null 2>&1
sudo ufw --force enable > /dev/null 2>&1
ok "Firewall: port 22 + 3002 open"

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo -e "${GREEN} Setup complete. Two steps remaining:${NC}"
echo ""
echo "  1. Authenticate Claude:"
echo "     claude auth login"
echo ""
echo "  2. Connect Tailscale:"
echo "     sudo tailscale up"
echo "     tailscale ip -4   ← note this IP for the Pi config"
echo ""
echo "  3. Start OpenClawd:"
echo "     sudo systemctl start openclawd"
echo "     curl http://localhost:3002/health"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

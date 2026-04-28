#!/usr/bin/env bash
# ─── Hyper-V Ubuntu VM: File Pipeline Setup ──────────────────────────────────
# Run once inside each Hyper-V Ubuntu VM to join the file pipeline.
# Installs Tailscale (mesh VPN) and Syncthing (dev project sync).
# Also configures a WebDAV mount for Nextcloud access.
#
# Usage: bash setup/vm-setup.sh
# Requires: sudo access, internet connectivity

set -euo pipefail

PI_TAILSCALE_IP="${PI_TAILSCALE_IP:-}"    # e.g. 100.x.x.x — Pi's Tailscale IP
NEXTCLOUD_USER="${NEXTCLOUD_USER:-admin}"
NEXTCLOUD_APP_TOKEN="${NEXTCLOUD_APP_TOKEN:-}"
PROJECTS_DIR="${PROJECTS_DIR:-$HOME/projects}"

echo "=== Hyper-V VM File Pipeline Setup ==="
echo

# ─── 1. Tailscale ────────────────────────────────────────────────────────────
echo "--- Installing Tailscale ---"
if command -v tailscale &>/dev/null; then
  echo "Tailscale already installed: $(tailscale --version | head -1)"
else
  curl -fsSL https://tailscale.com/install.sh | sh
fi

echo "Starting Tailscale (browser will open for auth if not already authed)..."
sudo tailscale up
echo "Tailscale IP: $(tailscale ip -4)"

# ─── 2. Syncthing ────────────────────────────────────────────────────────────
echo
echo "--- Installing Syncthing ---"
if command -v syncthing &>/dev/null; then
  echo "Syncthing already installed: $(syncthing --version | head -1)"
else
  # Official Syncthing apt repo
  sudo mkdir -p /etc/apt/keyrings
  curl -fsSL https://syncthing.net/release-key.gpg \
    | sudo gpg --dearmor -o /etc/apt/keyrings/syncthing-archive-keyring.gpg
  echo "deb [signed-by=/etc/apt/keyrings/syncthing-archive-keyring.gpg] \
    https://apt.syncthing.net/ syncthing stable" \
    | sudo tee /etc/apt/sources.list.d/syncthing.list
  sudo apt-get update -q
  sudo apt-get install -y syncthing
fi

# Enable and start Syncthing as a user systemd service
systemctl --user enable syncthing
systemctl --user start syncthing
echo "Syncthing running. Web UI: http://localhost:8384"

# Create projects folder for Syncthing to watch
mkdir -p "$PROJECTS_DIR"
echo "Projects directory: $PROJECTS_DIR"

# ─── 3. Nextcloud WebDAV mount (optional) ────────────────────────────────────
echo
echo "--- Setting up Nextcloud WebDAV mount ---"
if [[ -z "$PI_TAILSCALE_IP" ]]; then
  echo "PI_TAILSCALE_IP not set — skipping WebDAV mount."
  echo "  Run again with: PI_TAILSCALE_IP=100.x.x.x bash vm-setup.sh"
else
  sudo apt-get install -y davfs2

  MOUNT_DIR="/mnt/nextcloud"
  sudo mkdir -p "$MOUNT_DIR"

  WEBDAV_URL="https://${PI_TAILSCALE_IP}:8080/nextcloud/remote.php/dav/files/${NEXTCLOUD_USER}/"

  # Store credentials securely in davfs2 secrets file
  SECRETS_FILE="/etc/davfs2/secrets"
  CRED_LINE="$WEBDAV_URL  $NEXTCLOUD_USER  $NEXTCLOUD_APP_TOKEN"
  if [[ -n "$NEXTCLOUD_APP_TOKEN" ]]; then
    sudo bash -c "grep -q '$PI_TAILSCALE_IP' $SECRETS_FILE 2>/dev/null || echo '$CRED_LINE' >> $SECRETS_FILE"
    sudo chmod 600 "$SECRETS_FILE"
  else
    echo "NEXTCLOUD_APP_TOKEN not set — you'll need to add credentials to $SECRETS_FILE manually."
  fi

  # Add fstab entry if not already present (noauto so it doesn't block boot if Pi is off)
  FSTAB_LINE="$WEBDAV_URL  $MOUNT_DIR  davfs  noauto,user,rw,_netdev  0  0"
  if ! grep -q "$PI_TAILSCALE_IP.*nextcloud" /etc/fstab 2>/dev/null; then
    echo "$FSTAB_LINE" | sudo tee -a /etc/fstab
    echo "Added WebDAV mount to /etc/fstab (manual: 'mount /mnt/nextcloud')"
  else
    echo "fstab entry already exists."
  fi
fi

# ─── 4. Next steps ───────────────────────────────────────────────────────────
echo
echo "=== VM setup complete ==="
echo
SYNCTHING_ID=$(syncthing --device-id 2>/dev/null || echo "(start Syncthing first)")
echo "This VM's Syncthing device ID: $SYNCTHING_ID"
echo
echo "Next steps:"
echo "  1. Open http://localhost:8384 in a browser on this VM"
echo "  2. Add Pi as a device using the Pi's Syncthing device ID"
echo "     (get it from Pi: curl -H 'X-API-Key: \$SYNCTHING_API_KEY' http://localhost:8384/rest/system/status | jq .myID)"
echo "  3. Share the 'projects' folder with $PROJECTS_DIR as the path"
echo "  4. Accept the share on the Pi's Syncthing UI (http://pi-tailscale-ip:8384)"
echo "  5. To mount Nextcloud: mount /mnt/nextcloud"

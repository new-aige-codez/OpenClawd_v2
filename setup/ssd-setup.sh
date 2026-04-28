#!/usr/bin/env bash
# ─── Pi 5: External SSD Setup ────────────────────────────────────────────────
# Run once on the Pi (outside Docker) before starting the file pipeline.
# Formats the SSD, mounts it persistently, and creates required directories.
#
# Usage: sudo bash setup/ssd-setup.sh
# Review lsblk output and set SSD_DEVICE before running.

set -euo pipefail

SSD_DEVICE="${SSD_DEVICE:-}"   # e.g. /dev/sda1 — set via env or edit here
MOUNT_POINT="/mnt/data"

# ─── 1. Identify the SSD ─────────────────────────────────────────────────────
echo "=== Current block devices ==="
lsblk -o NAME,SIZE,TYPE,MOUNTPOINT,FSTYPE
echo

if [[ -z "$SSD_DEVICE" ]]; then
  echo "ERROR: Set SSD_DEVICE before running."
  echo "  Example: SSD_DEVICE=/dev/sda1 sudo -E bash setup/ssd-setup.sh"
  echo "  Or to create a partition first: sudo fdisk /dev/sda"
  exit 1
fi

echo "Target device: $SSD_DEVICE"
echo "WARNING: This will FORMAT $SSD_DEVICE as ext4. All data will be lost."
read -r -p "Continue? [y/N] " confirm
[[ "$confirm" =~ ^[Yy]$ ]] || { echo "Aborted."; exit 0; }

# ─── 2. Format as ext4 ───────────────────────────────────────────────────────
echo "=== Formatting $SSD_DEVICE as ext4 ==="
mkfs.ext4 -L piclawd-data "$SSD_DEVICE"

# ─── 3. Get stable UUID ──────────────────────────────────────────────────────
UUID=$(blkid -s UUID -o value "$SSD_DEVICE")
echo "UUID: $UUID"

# ─── 4. Create mount point ───────────────────────────────────────────────────
mkdir -p "$MOUNT_POINT"

# ─── 5. Add to /etc/fstab ────────────────────────────────────────────────────
FSTAB_ENTRY="UUID=$UUID  $MOUNT_POINT  ext4  defaults,noatime  0  2"
if grep -q "$UUID" /etc/fstab; then
  echo "fstab entry already exists — skipping."
else
  echo "$FSTAB_ENTRY" >> /etc/fstab
  echo "Added to /etc/fstab: $FSTAB_ENTRY"
fi

# ─── 6. Mount ────────────────────────────────────────────────────────────────
mount -a
echo "Mounted $SSD_DEVICE at $MOUNT_POINT"
df -h "$MOUNT_POINT"

# ─── 7. Create required directory structure ──────────────────────────────────
# Nextcloud: owned by www-data (UID 33) — matches the user inside Nextcloud container
mkdir -p "$MOUNT_POINT/nextcloud"
chown -R 33:33 "$MOUNT_POINT/nextcloud"
chmod 755 "$MOUNT_POINT/nextcloud"

# Syncthing: owned by the user running Syncthing container (UID 1000 default)
mkdir -p "$MOUNT_POINT/syncthing/config"
mkdir -p "$MOUNT_POINT/syncthing/projects"
chown -R 1000:1000 "$MOUNT_POINT/syncthing"
chmod 755 "$MOUNT_POINT/syncthing"

echo
echo "=== SSD setup complete ==="
echo "Directory layout:"
ls -la "$MOUNT_POINT"
echo
echo "Next steps:"
echo "  1. Update SYNCTHING_TZ in docker-compose.yml to your timezone"
echo "  2. docker compose up -d"
echo "  3. Wait ~5 min for Nextcloud AIO to initialize"
echo "  4. Open https://<pi-tailscale-ip>:8080 to complete Nextcloud setup"

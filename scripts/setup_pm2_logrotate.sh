#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop — Production VPS PM2 Log Rotation Setup Script
# ─────────────────────────────────────────────────────────────────────────────
set -e

echo "[AirIsDrop] Configuring PM2 Log Rotation..."

# Install pm2-logrotate module
pm2 install pm2-logrotate || true

# Configure rotation policies
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true
pm2 set pm2-logrotate:rotateInterval '0 0 * * *'

# Save PM2 process and module configuration
pm2 save

echo "[AirIsDrop] ✅ PM2 Log Rotation configured successfully (10M max size, 7 retained logs, midnight compression)."

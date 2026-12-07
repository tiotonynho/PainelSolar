#!/usr/bin/env bash
# Firewall: libera só SSH (22), HTTP (80) e HTTPS (443). Rode como root.
set -euo pipefail
apt-get install -y ufw >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp comment 'SSH'
ufw allow 80/tcp comment 'HTTP (Caddy, certificado e redirecionamento)'
ufw allow 443 comment 'HTTPS (Caddy)'
ufw --force enable
ufw status verbose

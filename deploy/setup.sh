#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/etender"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "==> Generating locale and installing system packages..."
if command -v locale-gen >/dev/null 2>&1; then
  sudo locale-gen en_US.UTF-8 >/dev/null 2>&1 || true
fi

sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs npm caddy git curl

echo "==> Preparing ${APP_DIR}..."
sudo mkdir -p "${APP_DIR}"
sudo chown -R herman:herman "${APP_DIR}"

if [ "${SRC_DIR}" != "${APP_DIR}" ]; then
  tar -C "${SRC_DIR}" --exclude=node_modules --exclude=.git -cf - . | tar -C "${APP_DIR}" -xf -
fi

echo "==> Installing Node.js production dependencies..."
cd "${APP_DIR}"
if [ -f package-lock.json ]; then
  npm ci --omit=dev
else
  npm install --omit=dev
fi

echo "==> Installing systemd service..."
sudo cp "${APP_DIR}/deploy/etender-sudoku.service" /etc/systemd/system/etender-sudoku.service
sudo systemctl daemon-reload
sudo systemctl enable etender-sudoku.service
sudo systemctl restart etender-sudoku.service

echo "==> Configuring Caddy reverse proxy..."
sudo cp "${APP_DIR}/deploy/Caddyfile" /etc/caddy/Caddyfile
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl enable caddy
sudo systemctl reload-or-restart caddy

if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -q "Status: active"; then
  echo "==> Opening ports 80/443 in UFW..."
  sudo ufw allow 80/tcp
  sudo ufw allow 443/tcp
fi

echo "==> Verifying health endpoints..."
for i in {1..10}; do
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo "Node (:3000): $(curl -fsS http://127.0.0.1:3000/api/health)"
echo "Caddy (:80):  $(curl -fsS http://127.0.0.1/api/health)"
echo "==> Deployment complete!"

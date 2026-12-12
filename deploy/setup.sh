#!/usr/bin/env bash
set -euo pipefail

APP_DIR="/opt/sudoku"
WEB_ROOT="/var/www/html"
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

echo "==> Preparing ${WEB_ROOT}..."
sudo mkdir -p "${WEB_ROOT}"
sudo chown -R herman:herman "${WEB_ROOT}"
if [ ! -f "${WEB_ROOT}/index.html" ]; then
  cat > "${WEB_ROOT}/index.html" <<'HTML'
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Apps — etender-h.toniclab.ai</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 560px; margin: 4rem auto; padding: 0 1.25rem; background: #f6f4ef; color: #1d222c; }
    h1 { font-size: 1.5rem; margin-bottom: 0.5rem; }
    p { color: #565d6a; margin-bottom: 1.5rem; }
    a.card { display: block; padding: 1rem 1.25rem; border-radius: 12px; background: #fffdf8; border: 1px solid #dcd6ca; color: inherit; text-decoration: none; font-weight: 700; }
    a.card:hover { border-color: #2157a8; }
    span { display: block; margin-top: 0.25rem; font-weight: 400; font-size: 0.9rem; color: #565d6a; }
  </style>
</head>
<body>
  <h1>etender-h.toniclab.ai</h1>
  <p>Hosted projects</p>
  <a class="card" href="/sudoku/">
    數獨對決 Sudoku Duel
    <span>/sudoku/ — 2-player real-time competitive Sudoku</span>
  </a>
</body>
</html>
HTML
fi

echo "==> Installing Node.js production dependencies..."
cd "${APP_DIR}"
if [ -f package-lock.json ]; then
  npm ci --omit=dev
else
  npm install --omit=dev
fi

if systemctl list-unit-files | grep -q "^etender-sudoku.service"; then
  echo "==> Removing legacy etender-sudoku.service..."
  sudo systemctl disable --now etender-sudoku.service || true
  sudo rm -f /etc/systemd/system/etender-sudoku.service
fi

if [ -f /opt/etender/src/sudoku.js ]; then
  echo "==> Removing legacy Sudoku files from /opt/etender..."
  sudo rm -rf /opt/etender
fi

echo "==> Installing sudoku.service..."
sudo cp "${APP_DIR}/deploy/sudoku.service" /etc/systemd/system/sudoku.service
sudo systemctl daemon-reload
sudo systemctl enable sudoku.service
sudo systemctl restart sudoku.service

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
  if curl -fsS http://127.0.0.1:3000/sudoku/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo "Node (:3000): $(curl -fsS http://127.0.0.1:3000/sudoku/api/health)"
echo "Caddy (:80):  $(curl -fsS http://127.0.0.1/sudoku/api/health)"
echo "==> Deployment complete!"

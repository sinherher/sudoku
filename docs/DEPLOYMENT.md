# Deployment, Operations & Testing Runbook

This runbook covers local testing, automated verification, and multi-project production deployment on Ubuntu 26.04 behind Caddy and `systemd`.

---

## 1. Production Topology

| Layer | Configuration | Details |
| :--- | :--- | :--- |
| **Public URL** | `https://etender-h.toniclab.ai/sudoku/` | DNS `A` record points to `129.121.94.133` (`TTL 600s`); automatic Let's Encrypt TLS via Caddy `on_demand_tls` |
| **Direct IP Access** | `http://129.121.94.133/sudoku/` | Served on port `80` without HTTP→HTTPS redirect (`auto_https disable_redirects`); port `443` serves `tls internal` fallback |
| **Root & Sibling Apps** | `/var/www/html` | Served at `/` and any non-`/sudoku` paths so additional projects can share the domain |
| **Reverse Proxy** | [`deploy/Caddyfile`](../deploy/Caddyfile) | Installed at `/etc/caddy/Caddyfile`, proxies `/sudoku` & `/sudoku/*` (including `/sudoku/ws`) to `127.0.0.1:3000` with `zstd` and `gzip` |
| **App Service** | [`deploy/sudoku.service`](../deploy/sudoku.service) | Runs `/usr/bin/node /opt/sudoku/src/server.js` as user `herman` (`HOST=127.0.0.1`, `PORT=3000`, `BASE_PATH=/sudoku`) |
| **App Directory** | `/opt/sudoku` | Owned by `herman:herman`, production dependencies installed via `npm ci --omit=dev` |

---

## 2. Initial Provisioning & Redeployment

[`deploy/setup.sh`](../deploy/setup.sh) is idempotent and handles both initial host setup and subsequent deployments:

1. Generates the `en_US.UTF-8` locale if missing.
2. Installs `nodejs`, `npm`, `caddy`, `git`, and `curl` via `apt-get`.
3. Syncs source files (excluding `node_modules` and `.git`) to `/opt/sudoku` and installs production dependencies (`npm ci --omit=dev`).
4. Prepares `/var/www/html` (creating a minimal landing `index.html` linking to `/sudoku/` if none exists yet).
5. Removes any legacy `etender-sudoku.service` / `/opt/etender` Sudoku files if present, then installs and restarts `sudoku.service` under `systemd`.
6. Copies [`deploy/Caddyfile`](../deploy/Caddyfile) to `/etc/caddy/Caddyfile`, validates syntax with `caddy validate`, enables/reloads `caddy`, and opens ports `80/tcp` & `443/tcp` if `ufw` is active.
7. Verifies both `http://127.0.0.1:3000/sudoku/api/health` and `http://127.0.0.1/sudoku/api/health`.

### Deploying Updates from Workstation

```bash
tar -C /path/to/sudoku --exclude=node_modules --exclude=.git -czf - . \
  | ssh herman@129.121.94.133 'sudo mkdir -p /opt/sudoku && sudo chown -R herman:herman /opt/sudoku && tar -C /opt/sudoku -xzf - && bash /opt/sudoku/deploy/setup.sh'
```

> [!WARNING]
> Restarting `sudoku.service` clears all active in-memory rooms and ongoing matches because game state is kept in process RAM. Check `/sudoku/api/health` (`activeRooms`) before restarting during live play.

---

## 3. Caddy Multi-Project Routing & TLS

[`deploy/Caddyfile`](../deploy/Caddyfile) routes `/sudoku` & `/sudoku/*` to the Sudoku Node.js backend while serving `/var/www/html` for `/` and other apps:

```caddyfile
{
	auto_https disable_redirects
	on_demand_tls {
		ask http://127.0.0.1:3000/api/caddy-ask
	}
}

(site_routes) {
	encode zstd gzip

	# Project: Sudoku Duel (/sudoku/)
	@sudoku {
		path /sudoku /sudoku/*
	}
	handle @sudoku {
		reverse_proxy 127.0.0.1:3000
	}

	# Root & additional static/subpath projects (/var/www/html)
	handle {
		root * /var/www/html
		file_server
	}
}

etender-h.toniclab.ai {
	tls {
		on_demand
	}
	import site_routes
}

http://etender-h.toniclab.ai {
	redir https://{host}{uri} permanent
}

https://129.121.94.133 {
	tls internal
	import site_routes
}

http://129.121.94.133, http:// {
	import site_routes
}
```

### Adding Another Project Under the Same Domain
- For static sites: drop files into `/var/www/html/<project>/`.
- For another backend service (e.g. port `3001` at `/other/`): add a `@other { path /other /other/* }` + `handle @other { reverse_proxy 127.0.0.1:3001 }` block inside `(site_routes)`.

---

## 4. Monitoring & Troubleshooting

### Service Status & Logs
```bash
# Node.js application status and recent logs
sudo systemctl status sudoku
sudo journalctl -u sudoku -n 100 --no-pager

# Caddy reverse proxy & ACME certificate logs
sudo systemctl status caddy
sudo journalctl -u caddy -n 100 --no-pager
```

### Live Verification Smoke Checks
```bash
# 1. Trailing-slash redirect (/sudoku -> /sudoku/)
curl -sS -D - -o /dev/null https://etender-h.toniclab.ai/sudoku

# 2. HTTP health check through Caddy
curl -fsS https://etender-h.toniclab.ai/sudoku/api/health

# 3. Verify Caddy on-demand TLS ask endpoint
curl -i "http://127.0.0.1:3000/api/caddy-ask?domain=etender-h.toniclab.ai"

# 4. Verify secure WebSocket upgrade over TLS
node -e '
import WebSocket from "ws";
const ws = new WebSocket("wss://etender-h.toniclab.ai/sudoku/ws");
ws.on("open", () => ws.send(JSON.stringify({ type: "ping" })));
ws.on("message", (d) => { console.log(d.toString()); ws.close(); });
'
```

---

## 5. Automated Testing

The project uses Node's built-in `node:test` runner and `node:assert/strict` with zero external test frameworks.

```bash
npm test
```

| Test Suite | Coverage |
| :--- | :--- |
| [`test/sudoku.test.js`](../test/sudoku.test.js) | `PEERS` geometry (`20` unique peers per cell), valid solved board generation, conflict/multi-solution detection, and strict uniqueness (`countSolutions === 1`) + clue bounds across `easy`, `medium`, `hard`, and `expert`. |
| [`test/multiplayer.test.js`](../test/multiplayer.test.js) | Spins up `createSudokuServer` on an ephemeral localhost port (`0`) and tests `/api/health`, 2-player private room race, solution secrecy before `match_over`, blind `filledMask`, peer note auto-clearing, series scores + `rematch_vote`, 3-mistake elimination, Solo hints vs PvP hint rejection, `quick_match` pairing, reconnect state sync vs grace-period forfeit, and `BASE_PATH=/sudoku` subfolder routing + `/sudoku/ws` upgrades. |

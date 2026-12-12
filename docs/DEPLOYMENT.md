# Deployment, Operations & Testing Runbook

This runbook covers local testing, automated verification, and production deployment on Ubuntu 26.04 behind Caddy and `systemd`.

---

## 1. Production Topology

| Layer | Configuration | Details |
| :--- | :--- | :--- |
| **Public Domain** | `https://etender-h.toniclab.ai` | DNS `A` record points to `129.121.94.133` (`TTL 600s`); automatic Let's Encrypt TLS via Caddy `on_demand_tls` |
| **Direct IP Access** | `http://129.121.94.133` | Served on port `80` without HTTP→HTTPS redirect (`auto_https disable_redirects`); port `443` serves `tls internal` fallback |
| **Reverse Proxy** | [`deploy/Caddyfile`](../deploy/Caddyfile) | Installed at `/etc/caddy/Caddyfile`, proxies `/` and `/ws` to `127.0.0.1:3000` with `zstd` and `gzip` |
| **App Service** | [`deploy/etender-sudoku.service`](../deploy/etender-sudoku.service) | Runs `/usr/bin/node /opt/etender/src/server.js` as user `herman` (`HOST=127.0.0.1`, `PORT=3000`) |
| **App Directory** | `/opt/etender` | Owned by `herman:herman`, production dependencies installed via `npm ci --omit=dev` |

---

## 2. Initial Provisioning & Redeployment

[`deploy/setup.sh`](../deploy/setup.sh) is idempotent and handles both initial host setup and subsequent deployments:

1. Generates the `en_US.UTF-8` locale if missing.
2. Installs `nodejs`, `npm`, `caddy`, `git`, and `curl` via `apt-get`.
3. Syncs source files (excluding `node_modules` and `.git`) to `/opt/etender` and installs production dependencies (`npm ci --omit=dev`).
4. Installs and restarts `etender-sudoku.service` under `systemd`.
5. Copies [`deploy/Caddyfile`](../deploy/Caddyfile) to `/etc/caddy/Caddyfile`, validates syntax with `caddy validate`, enables/reloads `caddy`, and opens ports `80/tcp` & `443/tcp` if `ufw` is active.
6. Verifies both `http://127.0.0.1:3000/api/health` and `http://127.0.0.1/api/health`.

### Deploying Updates from Workstation

```bash
tar -C /path/to/sudoku --exclude=node_modules --exclude=.git -czf - . \
  | ssh herman@129.121.94.133 'tar -C /opt/etender -xzf - && bash /opt/etender/deploy/setup.sh'
```

> [!WARNING]
> Restarting `etender-sudoku.service` clears all active in-memory rooms and ongoing matches because game state is kept in process RAM. Check `/api/health` (`activeRooms`) before restarting during live play.

---

## 3. Caddy TLS & Custom Domain Configuration

[`deploy/Caddyfile`](../deploy/Caddyfile) is structured to serve both a public domain with real Let's Encrypt HTTPS and direct IP access cleanly:

```caddyfile
{
	auto_https disable_redirects
	on_demand_tls {
		ask http://127.0.0.1:3000/api/caddy-ask
	}
}

etender-h.toniclab.ai {
	tls {
		on_demand
	}
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}

http://etender-h.toniclab.ai {
	redir https://{host}{uri} permanent
}

https://129.121.94.133 {
	tls internal
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}

http://129.121.94.133, http:// {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
}
```

### Adding or Changing a Domain
1. Point the new domain's DNS `A` record to `129.121.94.133`.
2. Update the allowed domain check in [`src/server.js`](../src/server.js) (`/api/caddy-ask`).
3. Update the domain site blocks in [`deploy/Caddyfile`](../deploy/Caddyfile) and run `deploy/setup.sh` (or `sudo caddy validate` + `sudo systemctl reload caddy`).

---

## 4. Monitoring & Troubleshooting

### Service Status & Logs
```bash
# Node.js application status and recent logs
sudo systemctl status etender-sudoku
sudo journalctl -u etender-sudoku -n 100 --no-pager

# Caddy reverse proxy & ACME certificate logs
sudo systemctl status caddy
sudo journalctl -u caddy -n 100 --no-pager
```

### Live Verification Smoke Checks
```bash
# 1. HTTP health check through Caddy
curl -fsS https://etender-h.toniclab.ai/api/health

# 2. Verify Caddy on-demand TLS ask endpoint
curl -i "http://127.0.0.1:3000/api/caddy-ask?domain=etender-h.toniclab.ai"

# 3. Verify secure WebSocket upgrade over TLS
node -e '
import WebSocket from "ws";
const ws = new WebSocket("wss://etender-h.toniclab.ai/ws");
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
| [`test/multiplayer.test.js`](../test/multiplayer.test.js) | Spins up `createSudokuServer` on an ephemeral localhost port (`0`) and tests `/api/health`, 2-player private room race, solution secrecy before `match_over`, blind `filledMask`, peer note auto-clearing, series scores + `rematch_vote`, 3-mistake elimination, Solo hints vs PvP hint rejection, `quick_match` pairing, and reconnect state sync vs grace-period forfeit. |

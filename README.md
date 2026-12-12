# 數獨對決 Sudoku Duel

A real-time, 2-player competitive Sudoku (**數獨對決**) web mini-game with a tactile paper-and-ink aesthetic, bilingual **繁體中文 / English** interface, Dark Mode, and server-authoritative anti-cheat gameplay.

- **Live Production App:** https://etender-h.toniclab.ai/sudoku/
- **Source Repository:** https://github.com/sinherher/sudoku

---

## Key Features

- **Separate Boards Speed Race (各自棋盤競速):** Both players solve identical unique-solution puzzles simultaneously while viewing their opponent's live completion %, remaining lives, and a blind 9×9 progress silhouette (no digit values revealed).
- **Server-Authoritative Validation & 3 Lives:** Every move is checked against the server-only solution (`❤️❤️❤️` — 3 mistakes forfeit the round). Pencil marks never cost lives.
- **Flexible Matchmaking:** 4-character Private Room Codes & `?room=CODE` invite links, per-difficulty Quick Match queue, and Solo Practice mode (with Solo-only Hints).
- **4 Calibrated Difficulties:** Easy (`簡單`, 38–42 givens), Medium (`中等`, 31–34), Hard (`困難`, 26–29), and Expert (`專家`, 22–25), all verified for unique solutions (`countSolutions === 1`).
- **Solving Ergonomics:** Auto-clearing peer pencil marks (Notes), Undo, Erase, smart peer & matching-digit highlights, desktop keyboard shortcuts, and muteable Web Audio feedback.
- **Resilient Real-Time Sessions:** 60-second reconnect grace period (`sessionStorage` token), running room series score, 1-click Rematch, and rate-limited emoji reactions.

---

## Repository Structure

```text
sudoku/
├── src/
│   ├── sudoku.js             # Bitmask MRV solver & unique-solution puzzle generator
│   ├── game-manager.js       # Rooms, matchmaking queue, 60s reconnect & match state
│   └── server.js             # HTTP static server (BASE_PATH aware), /api/health, /api/caddy-ask & /ws
├── public/
│   ├── index.html            # Single-page semantic HTML5 shell (relative ./ assets)
│   ├── favicon.svg           # Vector 3×3 ink icon
│   ├── css/index.css         # Vanilla CSS Light (Washi Paper) & Dark (Slate) themes
│   └── js/
│       ├── app.js            # UI controller, keyboard shortcuts, audio & clipboard
│       ├── board.js          # 9×9 grid, 3×3 notes, undo stack & blind mini-grid
│       ├── ws-client.js      # Reconnecting WebSocket client (subfolder-aware)
│       └── i18n.js           # 繁體中文 / English translations
├── test/
│   ├── sudoku.test.js        # Sudoku engine & uniqueness unit tests
│   └── multiplayer.test.js   # End-to-end 2-player WebSocket & BASE_PATH integration tests
├── deploy/
│   ├── Caddyfile             # Multi-project Caddy reverse proxy + on-demand TLS
│   ├── sudoku.service        # systemd unit for Node.js service (/opt/sudoku)
│   └── setup.sh              # Idempotent Ubuntu provisioning & deploy script
├── docs/
│   ├── ARCHITECTURE.md       # System topology, Sudoku engine & anti-cheat design
│   ├── PROTOCOL.md           # HTTP endpoints & complete WebSocket message schemas
│   ├── FRONTEND.md           # Client modules, CSS design tokens, UX & i18n guide
│   └── DEPLOYMENT.md         # Production setup, TLS, monitoring & testing runbook
└── package.json
```

---

## Quick Start

Requires **Node.js >= 22**.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### Automated Tests

```bash
npm test
```

---

## Technical Documentation

| Document | Scope |
| :--- | :--- |
| [Architecture & Sudoku Engine](docs/ARCHITECTURE.md) | System topology, room state machine, bitmask MRV solver/generator, anti-cheat boundaries, and 60s reconnect design |
| [HTTP & WebSocket Protocol](docs/PROTOCOL.md) | REST endpoints (`/api/health`, `/api/caddy-ask`), connection lifecycle diagram, and schemas for all 28 client/server WebSocket messages and error codes |
| [Frontend & Design System](docs/FRONTEND.md) | ES module map, Vanilla CSS design tokens, mobile/desktop layout, keyboard shortcuts, Web Audio SFX, clipboard fallback, and i18n guide |
| [Deployment & Operations](docs/DEPLOYMENT.md) | Ubuntu + Caddy + `systemd` setup, on-demand Let's Encrypt TLS, custom domain changes, log inspection, smoke checks, and test suites |

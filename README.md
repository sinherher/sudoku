# 數獨對決 Sudoku Duel (`etender`)

A real-time, 2-player competitive Sudoku (**數獨對決**) web mini-game with a tactile paper-and-ink aesthetic, bilingual **繁體中文 / English** interface, Dark Mode, and server-authoritative anti-cheat gameplay.

## Features

- **Separate Boards Speed Race (各自棋盤競速):** Both players solve identical unique-solution puzzles simultaneously while tracking their opponent's live completion %, remaining lives, and a blind 9×9 progress silhouette (no digits leaked).
- **Server-Authoritative Validation & 3 Lives:** Every move is checked against the server-only solution (`❤️❤️❤️` — 3 mistakes forfeit the round). Pencil marks never cost lives.
- **Play Your Way:** Private Room Code & 1-click `?room=CODE` invite link, Quick Match queue per difficulty, and Solo Practice mode (with Solo-only Hints).
- **4 Calibrated Difficulties:** Easy (`簡單`), Medium (`中等`), Hard (`困難`), and Expert (`專家`) with verified unique solutions (`countSolutions === 1`).
- **Solving Ergonomics:** Auto-clearing pencil marks (Notes), Undo, Erase, peer & matching-digit highlights, desktop keyboard shortcuts (`1–9`, Arrows/`WASD`, `N`/`Space` for Notes, `Backspace` to clear, `Ctrl+Z` Undo), and muteable Web Audio sound feedback.
- **Resilient Match Flow:** 60-second reconnect grace period on refresh/network drops, running series score, 1-click Rematch, and rate-limited emoji reactions.

## Local Development

Requires **Node.js >= 22**.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Running Tests

```bash
npm test
```

## Production Deployment

See [`deploy/setup.sh`](deploy/setup.sh), [`deploy/etender-sudoku.service`](deploy/etender-sudoku.service), and [`deploy/Caddyfile`](deploy/Caddyfile) for deploying behind Caddy + systemd on Ubuntu.

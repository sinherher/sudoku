# Architecture & Sudoku Engine

This document describes the system topology, server-authoritative multiplayer state machine, Sudoku puzzle generator/solver, anti-cheat guarantees, and session resilience of **數獨對決 Sudoku Duel**.

---

## 1. System Topology

```mermaid
flowchart LR
    subgraph Clients["Browser Clients (Mobile & Desktop)"]
        P1["Player 1 Browser<br/>(HTML / Vanilla CSS / ESM)"]
        P2["Player 2 Browser<br/>(HTML / Vanilla CSS / ESM)"]
    end

    subgraph Server["Ubuntu 26.04 Host (129.121.94.133)"]
        Caddy["Caddy 2 Reverse Proxy<br/>:80 (HTTP) & :443 (TLS / WSS)"]
        Node["Node.js 22 Server (127.0.0.1:3000)<br/>src/server.js"]
        GM["GameManager<br/>src/game-manager.js"]
        SE["SudokuEngine<br/>src/sudoku.js"]
    end

    P1 <-->|"HTTPS / WSS"| Caddy
    P2 <-->|"HTTPS / WSS"| Caddy
    Caddy <-->|"Reverse Proxy (HTTP / WS)"| Node
    Node -->|"Ask Check: /api/caddy-ask"| Caddy
    Node --> GM
    GM --> SE
```

### Runtime Components

| Component | File | Responsibility |
| :--- | :--- | :--- |
| **Reverse Proxy** | [`deploy/Caddyfile`](../deploy/Caddyfile) | Terminates TLS via Let's Encrypt (`on_demand_tls` for `etender-h.toniclab.ai`), serves internal TLS for direct IP HTTPS fallback, routes `/sudoku` & `/sudoku/*` to `127.0.0.1:3000` (including WebSocket upgrades), and serves `/var/www/html` for root and sibling projects. |
| **HTTP & WS Server** | [`src/server.js`](../src/server.js) | Serves static assets from [`public/`](../public) under `BASE_PATH` (`""` locally, `"/sudoku"` in production), exposes `/api/health`, `/sudoku/api/health`, and `/api/caddy-ask`, and handles `/sudoku/ws` + `/ws` WebSocket upgrades with a 25-second ping/pong heartbeat. |
| **Multiplayer Engine** | [`src/game-manager.js`](../src/game-manager.js) | Owns in-memory rooms, per-difficulty Quick Match queues, Solo Practice sessions, player reconnect grace timers, server-authoritative move validation, series scores, and rate-limited emoji reactions. |
| **Sudoku Engine** | [`src/sudoku.js`](../src/sudoku.js) | Generates unbiased solved 9×9 grids and digs difficulty-calibrated puzzles whose uniqueness is proven via bitmask MRV backtracking. |

---

## 2. Room & Match State Machine

Rooms progress through four explicit lifecycle states (`waiting`, `countdown`, `playing`, `finished`). Solo Practice sessions bypass `waiting` and `countdown` and enter `playing` immediately.

```mermaid
stateDiagram-v2
    [*] --> waiting: create_room
    [*] --> countdown: quick_match paired
    [*] --> playing: start_solo

    waiting --> countdown: join_room (2nd player enters)
    waiting --> [*]: creator leaves or grace expires

    countdown --> playing: 3000ms timer elapses
    countdown --> waiting: player leaves during countdown

    playing --> finished: 100% solved (completed)
    playing --> finished: 0 lives left (opponent_eliminated / eliminated)
    playing --> finished: opponent leaves or 60s reconnect timeout

    finished --> countdown: both players vote rematch_vote (PvP)
    finished --> playing: rematch_vote (Solo)
    finished --> waiting: one player leaves after match
    finished --> [*]: all players leave or GC cleanup
```

---

## 3. Sudoku Engine (`src/sudoku.js`)

The puzzle engine operates purely on 81-element flat integer arrays (`0` for empty, `1`–`9` for digits) with precomputed geometry lookup tables and 9-bit bitmasks.

### 3.1 Bitmasks & Precomputed Geometry

- **Digit Bits (`ALL_MASK`):** Each digit `d` (`1..9`) maps to bit `1 << d`. All 9 digits are represented by `ALL_MASK = 0b1111111110` (`1022`).
- **Constraint Masks:** A candidate set for cell `i` at `(r, c, box)` is computed in $O(1)$ time as:
  ```js
  const avail = ALL_MASK & ~(rowMask[ROW[i]] | colMask[COL[i]] | boxMask[BOX[i]]);
  ```
- **Precomputed Lookups:**
  - `ROW[81]`, `COL[81]`, `BOX[81]` store row, column, and 3×3 box indices.
  - `POPCOUNT[1024]` stores the bit-population count of any 10-bit mask.
  - `PEERS[81]` stores the exact 20 unique peer indices (same row, column, or box, excluding the cell itself) used both by the engine and by `GameManager` to auto-clear peer pencil marks.

### 3.2 Unique-Solution Verification (`countSolutions` / `solveSudoku`)

`countSolutions(grid, limit = 2)` validates initial constraints (`buildMasks`) and searches empty cells using **Minimum Remaining Values (MRV)**:
1. Scans remaining empty slots from `[depth .. numEmpties - 1]` and chooses the cell with the smallest `POPCOUNT[avail]`.
2. Prunes immediately (`return false`) if any unassigned cell has `avail === 0`.
3. Stops early once `count >= limit` (`2`), proving whether a puzzle has `0` (unsolvable), `1` (unique), or `>= 2` (ambiguous) solutions.

### 3.3 Full Grid & Difficulty-Calibrated Digging (`generatePuzzle`)

1. **`generateSolvedGrid()`:** Seeds the three independent diagonal 3×3 boxes (boxes `0`, `4`, `8`) with shuffled permutations of `1..9`, then completes the remaining 54 cells using MRV backtracking with randomized candidate order.
2. **Symmetric Pair + Fallback Digging:**
   - Shuffles symmetric index pairs `(i, 80 - i)` (`i = 0..40`) and tentatively clears each pair while `clues > targetClues` and `clues - removeCount >= minClues`, reverting whenever `countSolutions(working, 2) !== 1`.
   - If symmetric digging stops above `maxClues`, a shuffled single-cell pass removes individual clues down to `targetClues` while preserving `countSolutions === 1`.
   - Runs up to `6` fast attempts (`12` for `expert`) and picks the puzzle closest to `targetClues` inside `[minClues, maxClues]`.

| Difficulty | Key | `minClues` | `maxClues` | `targetClues` |
| :--- | :--- | :---: | :---: | :---: |
| Easy (`簡單`) | `easy` | `38` | `42` | `40` |
| Medium (`中等`) | `medium` | `31` | `34` | `32` |
| Hard (`困難`) | `hard` | `26` | `29` | `27` |
| Expert (`專家`) | `expert` | `22` | `25` | `24` |

---

## 4. Anti-Cheat & Security Boundaries

### 4.1 Server-Authoritative Solution Secrecy
- `room.puzzle.solution` stays **exclusively in server memory** during `countdown` and `playing`.
- Clients receive only `givens[81]`. Every digit guess (`place_digit`) is verified server-side against `room.puzzle.solution[cell]`, preventing client DevTools inspection or memory tampering from revealing answers.
- `solution` is attached only to the `match_over` payload after `room.status` transitions to `finished`.
- Hints (`request_hint`) are explicitly rejected in 2-player rooms with `HINTS_DISABLED_IN_PVP` and permitted only in `solo` mode.

### 4.2 Blind Opponent Silhouette (`buildFilledMask`)
Instead of sending opponent digits or moves, `GameManager` computes an 81-character mask string:
- `'1'` — initial clue (`givens[i] !== 0`)
- `'2'` — solved by opponent (`givens[i] === 0 && board[i] !== 0`)
- `'0'` — empty (`board[i] === 0`)

This drives the live 9×9 silhouette mini-grid on the opponent's HUD with zero information leakage.

### 4.3 Network & Input Hardening
- **Room Codes:** 4 characters drawn from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (excluding visually ambiguous `0`, `O`, `1`, `I`).
- **Sanitization:** Nicknames strip ASCII control characters and clamp to `20` characters; tokens match `/^[a-zA-Z0-9_-]{8,64}$/` or regenerate via `crypto.randomUUID()`; note bitmasks are masked with `0b1111111110`.
- **Rate Limiting:** Emoji reactions (`ALLOWED_EMOJIS = 👍, 🔥, 😱, 🤔, 🎉, 👏`) enforce a per-player `reactionCooldownMs` (`2000 ms` default).
- **Static Path Guard:** `src/server.js` resolves requested paths against `publicDir` and rejects directory traversal outside `publicDir` with `403 Forbidden`.
- **On-Demand TLS Allowlist:** `/api/caddy-ask` permits certificate issuance strictly for `etender-h.toniclab.ai`, blocking abuse of Caddy's ACME endpoint for arbitrary hostnames.

---

## 5. Session Resilience & Memory Management

- **Per-Tab Player Token:** Each browser tab generates and stores a UUID in `sessionStorage` (`sudoku_duel_token`). Refreshing a tab preserves its token while allowing two tabs in the same browser to act as two independent players.
- **Superseding Connections:** If a new WebSocket authenticates via `hello` with an active token, `ensureSession` detaches the old socket token mapping and closes the old socket with code `4001` so it does not trigger a false disconnect countdown.
- **60-Second Reconnect Grace (`RECONNECT_GRACE_MS = 60_000`):**
  - On socket close, the player is marked `connected = false` with `reconnectDeadline = Date.now() + 60_000`, and the opponent receives `opponent_connection`.
  - Reconnecting before the deadline restores full state via `match_sync` (`givens`, `board`, `notes`, `lives`, `mistakes`, `startedAt`, `opponentProgress`, and `lastResult` if finished).
  - If the grace timer expires while `playing` or `countdown`, the opponent wins automatically (`opponent_disconnected`).
- **Stale Room Garbage Collection:** `cleanupStaleRooms()` sweeps every 5 minutes, removing rooms where all players have been disconnected for `> 5 minutes` or rooms idle for `> 2 hours`.

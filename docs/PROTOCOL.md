# HTTP & WebSocket Protocol Reference

This document specifies all HTTP endpoints and WebSocket messages exchanged between browser clients and [`src/server.js`](../src/server.js) / [`src/game-manager.js`](../src/game-manager.js). In production (`BASE_PATH=/sudoku`), endpoints are mounted under `/sudoku/` (`https://etender-h.toniclab.ai/sudoku/`).

---

## 1. HTTP Endpoints

### `GET /sudoku/api/health` (and `GET /api/health`)
Returns live server status for monitoring and readiness probes.

**Response (`200 OK`, `Cache-Control: no-store`):**
```json
{
  "ok": true,
  "basePath": "/sudoku",
  "activeRooms": 1,
  "queuedPlayers": 0,
  "uptime": 422
}
```

### `GET /api/caddy-ask?domain=<host>`
Used by Caddy's `on_demand_tls` directive in [`deploy/Caddyfile`](../deploy/Caddyfile) to authorize TLS certificate issuance.

- Returns `200 OK` (`"ok"`) when `domain` (case-insensitive) equals `etender-h.toniclab.ai`.
- Returns `403 Forbidden` (`"denied"`) for any other domain or missing parameter.

### Static Assets & Subfolder Routing (`GET` / `HEAD`)
- When `BASE_PATH` is set (e.g. `/sudoku`):
  - `GET /sudoku` (or `/sudoku?room=CODE`) responds with `308 Permanent Redirect` to `/sudoku/` (preserving query string) so relative browser asset paths resolve inside `/sudoku/`.
  - Requests outside `BASE_PATH` (other than `/api/health` and `/api/caddy-ask`) return `404 Not Found`.
- Serves files under [`public/`](../public) with UTF-8 MIME types (`.html`, `.css`, `.js`, `.json`, `.svg`, `.png`, `.ico`) and `Cache-Control: no-cache`.
- Unknown non-API routes within `BASE_PATH` fall back to `public/index.html`.
- Sets `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`.

---

## 2. WebSocket Lifecycle (`<basePath>/ws`)

1. Client opens `wss://<host>/sudoku/ws` in production (`ws://<host>/ws` when `BASE_PATH` is unset).
2. Server uses `WebSocketServer({ noServer: true })` and validates the upgrade path against `${basePath}/ws` and `/ws`, running a `25,000 ms` `ping`/`pong` heartbeat.
3. Immediately after `open`, the client sends `{ "type": "hello", "token": "...", "nickname": "..." }`.
4. Server binds the socket to the sanitized `token` (creating a UUID if absent) and responds with `welcome` (plus `room_state` and `match_sync` if the token is rejoining an active room).

```mermaid
sequenceDiagram
    participant C1 as Player 1
    participant S as Server (/ws)
    participant C2 as Player 2

    C1->>S: hello { token, nickname }
    S-->>C1: welcome { token, nickname, inRoom: null }
    C1->>S: create_room { difficulty, nickname }
    S-->>C1: room_state { code: "K7M4", status: "waiting" }

    C2->>S: hello { token, nickname }
    S-->>C2: welcome { token, nickname, inRoom: null }
    C2->>S: join_room { code: "K7M4", nickname }
    S-->>C1: room_state { status: "countdown", countdownEndsAt }
    S-->>C2: room_state { status: "countdown", countdownEndsAt }

    Note over C1,C2: 3-second countdown elapses
    S-->>C1: match_start { givens[81], lives: 3, startedAt }
    S-->>C2: match_start { givens[81], lives: 3, startedAt }

    C1->>S: place_digit { cell: 4, value: 9 }
    S-->>C1: move_result { cell: 4, value: 9, correct: true, notes[81] }
    S-->>C2: opponent_progress { filledMask, progressPct, lives: 3 }

    Note over C1,S: Player 1 refreshes tab within 60s
    S-->>C2: opponent_connection { connected: false, deadlineAt }
    C1->>S: hello { token, nickname }
    S-->>C1: welcome + room_state + match_sync
    S-->>C2: opponent_connection { connected: true, deadlineAt: null }

    Note over C1,C2: Match finishes (100% solved or 0 lives)
    S-->>C1: match_over { winnerSlot, reason, scores, solution[81] }
    S-->>C2: match_over { winnerSlot, reason, scores, solution[81] }
```

---

## 3. Client → Server Messages

All payloads are JSON objects with a required string `type`.

| `type` | Payload Fields | Behavior |
| :--- | :--- | :--- |
| `hello` | `token?: string`, `nickname?: string` | Registers or rebinds session token; triggers `welcome` and automatic room/match restoration if reconnecting. |
| `create_room` | `difficulty?: string`, `nickname?: string` | Leaves any active room/queue and creates a new 2-player waiting room (`slot = 0`). |
| `join_room` | `code: string`, `nickname?: string` | Joins an existing waiting PvP room as `slot = 1` and begins the 3-second countdown. Re-sending with an already-joined token acts as rejoin. |
| `quick_match` | `difficulty?: string`, `nickname?: string` | Matches immediately with a waiting player on the same difficulty queue, or enqueues the player and sends `queue_state`. |
| `cancel_queue` | *(none)* | Removes the player from any matchmaking queue and responds with `queue_state { queued: false }`. |
| `start_solo` | `difficulty?: string`, `nickname?: string` | Creates a `solo` room and immediately emits `match_start`. |
| `set_difficulty` | `difficulty: string` | Host-only in PvP (`slot === 0`), or any player in Solo. Valid only when room status is `waiting` or `finished`. Resets `rematchReady` flags. |
| `place_digit` | `cell: number (0..80)`, `value: number (1..9)` | Validates against `puzzle.solution[cell]` during `playing` when `board[cell] === 0` and `lives > 0`. |
| `sync_notes` | `cell: number (0..80)`, `notesMask: number` | Persists the 9-bit pencil-mark mask (`notesMask & 0b1111111110`) for an empty cell so reconnects restore notes. |
| `request_hint` | `cell?: number` | **Solo only.** Fills `cell` (or a random empty cell if omitted/filled) with the solution digit and clears peer notes. Rejects PvP calls with `HINTS_DISABLED_IN_PVP`. |
| `rematch_vote` | *(none)* | Valid when `status === 'finished'`. In Solo starts immediately; in PvP sets `rematchReady = true` and starts countdown once both connected players agree. |
| `send_emoji` | `emoji: string` | Broadcasts `emoji_reaction` to room members if `emoji` is in `👍, 🔥, 😱, 🤔, 🎉, 👏` and cooldown (`2000ms`) has elapsed. |
| `leave_room` | *(none)* | Leaves the room cleanly. Leaving during `playing` or `countdown` forfeits the round to the remaining opponent (`opponent_left`). |
| `ping` | *(none)* | Application-level heartbeat; server responds with `pong`. |

---

## 4. Server → Client Messages

### `welcome`
```json
{
  "type": "welcome",
  "token": "b62c8f78-...",
  "nickname": "Herman",
  "inRoom": null
}
```
`inRoom` contains the room code string if the token already belongs to an active room, allowing URL invite clients (`?room=CODE`) to skip redundant `join_room` calls on page refresh.

### `queue_state`
```json
{
  "type": "queue_state",
  "queued": true,
  "difficulty": "medium"
}
```

### `room_state`
Broadcast whenever room membership, difficulty, rematch readiness, connection state, or lifecycle status changes:
```json
{
  "type": "room_state",
  "code": "K7M4",
  "mode": "pvp",
  "status": "countdown",
  "difficulty": "medium",
  "scores": [1, 0],
  "round": 1,
  "countdownEndsAt": 1797060003000,
  "serverNow": 1797060000000,
  "youSlot": 0,
  "players": [
    {
      "slot": 0,
      "nickname": "Alice",
      "connected": true,
      "reconnectDeadline": null,
      "rematchReady": false,
      "lives": 3,
      "mistakes": 0,
      "hintsUsed": 0,
      "solvedCount": 0,
      "progressPct": 0
    }
  ]
}
```

### `match_start`
Sent to each player when `playing` begins. **Never contains `solution`.**
```json
{
  "type": "match_start",
  "code": "K7M4",
  "mode": "pvp",
  "difficulty": "medium",
  "round": 1,
  "scores": [0, 0],
  "youSlot": 0,
  "givens": [0, 5, 0, "...81 ints..."],
  "totalToSolve": 49,
  "lives": 3,
  "startedAt": 1797060003000,
  "serverNow": 1797060003000,
  "players": ["..."],
  "opponentProgress": {
    "slot": 1,
    "nickname": "Bob",
    "connected": true,
    "reconnectDeadline": null,
    "filledMask": "0101...",
    "solvedCount": 0,
    "totalToSolve": 49,
    "progressPct": 0,
    "lives": 3,
    "mistakes": 0
  }
}
```

### `match_sync`
Sent instead of `match_start` when a player reconnects during `playing` or `finished`. Includes all `match_start` fields plus `status`, `board[81]`, `notes[81]`, `mistakes`, `hintsUsed`, `solvedCount`, `progressPct`, and `lastResult` (if `status === 'finished'`).

### `move_result`
Sent to the acting player after `place_digit`:
```json
{
  "type": "move_result",
  "cell": 14,
  "value": 7,
  "correct": true,
  "lives": 3,
  "mistakes": 0,
  "solvedCount": 12,
  "totalToSolve": 49,
  "progressPct": 24,
  "notes": ["...81 bitmasks (present when correct === true)..."]
}
```
When `correct === false`, `lives` decrements by `1`, `mistakes` increments by `1`, and `notes` is omitted.

### `hint_result`
Sent in `solo` mode after `request_hint`:
```json
{
  "type": "hint_result",
  "cell": 14,
  "value": 7,
  "hintsUsed": 1,
  "solvedCount": 13,
  "totalToSolve": 49,
  "progressPct": 27,
  "notes": ["...81 updated bitmasks..."]
}
```

### `opponent_progress`
Sent to the opponent after any `place_digit` move in a `pvp` match. `filledMask` is an 81-character string of `'0'`, `'1'`, and `'2'` with **no digit values**.

### `opponent_connection`
Sent when the opponent drops (`connected: false`, `deadlineAt`) or returns within the 60-second grace window (`connected: true`, `deadlineAt: null`).

### `opponent_left`
Sent when the opponent leaves a `waiting` or `finished` room (`{ "type": "opponent_left", "nickname": "Bob" }`).

### `emoji_reaction`
```json
{
  "type": "emoji_reaction",
  "slot": 1,
  "nickname": "Bob",
  "emoji": "🔥"
}
```

### `match_over`
Broadcast to all players in the room when the match ends:
```json
{
  "type": "match_over",
  "code": "K7M4",
  "mode": "pvp",
  "difficulty": "medium",
  "round": 1,
  "winnerSlot": 0,
  "reason": "completed",
  "scores": [1, 0],
  "durationMs": 142310,
  "canRematch": true,
  "solution": [4, 5, 1, "...81 ints..."],
  "summary": [
    {
      "slot": 0,
      "nickname": "Alice",
      "lives": 3,
      "mistakes": 0,
      "hintsUsed": 0,
      "solvedCount": 49,
      "totalToSolve": 49,
      "progressPct": 100
    }
  ]
}
```

Possible `reason` values:
- `completed` — a player filled 100% of empty cells.
- `opponent_eliminated` — PvP opponent reached `0` lives.
- `eliminated` — Solo player reached `0` lives (`winnerSlot: null`).
- `opponent_left` — PvP opponent left explicitly during countdown or play (`canRematch: false`).
- `opponent_disconnected` — PvP opponent failed to reconnect within 60 seconds (`canRematch: false`).

### `pong`
```json
{
  "type": "pong",
  "serverNow": 1797060000000
}
```

### `error`
```json
{
  "type": "error",
  "code": "ROOM_NOT_FOUND",
  "message": "Room not found."
}
```

| Error `code` | Trigger Condition |
| :--- | :--- |
| `INVALID_JSON` | Incoming WebSocket frame failed `JSON.parse`. |
| `INVALID_MESSAGE` | Parsed payload missing string `type`. |
| `UNKNOWN_TYPE` | Unrecognized message `type`. |
| `INVALID_CODE` | `join_room` received an empty or non-string `code`. |
| `ROOM_NOT_FOUND` | Room code does not exist or is not a `pvp` room. |
| `ROOM_FULL` | Room already has 2 players or is no longer in `waiting` state. |
| `HOST_ONLY` | Non-host (`slot !== 0`) sent `set_difficulty` in a PvP room. |
| `HINTS_DISABLED_IN_PVP` | Client sent `request_hint` during a 2-player PvP match. |
| `NO_OPPONENT` | Client voted `rematch_vote` in a PvP room without a second player. |

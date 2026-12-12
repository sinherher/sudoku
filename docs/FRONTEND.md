# Frontend Architecture, Design System & UX

The frontend is a zero-bundler, zero-framework ES module web application built with semantic HTML5, Vanilla CSS, and modular JavaScript.

---

## 1. Client Module Map

| File | Responsibility |
| :--- | :--- |
| [`public/index.html`](../public/index.html) | Semantic single-page layout with four view containers (`#view-lobby`, `#view-room`, `#view-arena`, `#result-modal`) and accessible ARIA grid/group attributes. |
| [`public/css/index.css`](../public/css/index.css) | Complete Vanilla CSS design system: Warm Washi Paper & Sumi Ink light theme, Warm Slate Dark Mode, 9×9 Sudoku grid, 3×3 mini-note grid, blind opponent mini-grid, animations, and responsive breakpoints. |
| [`public/js/app.js`](../public/js/app.js) | Top-level UI controller managing application state, view transitions, WebSocket message dispatch, keyboard shortcuts, Web Audio sound synthesis (`SoundEffects`), `?room=CODE` auto-join, and cross-origin invite link copying. |
| [`public/js/board.js`](../public/js/board.js) | `SudokuBoardController`: builds and updates the 81-cell `#sudoku-board`, the 81-cell `#opponent-minigrid`, peer & matching-digit highlights, pencil-mark bitmasks, local `undoStack`, mistake flash animation, and numpad remaining-digit counters. |
| [`public/js/ws-client.js`](../public/js/ws-client.js) | `WsClient`: auto-selecting `ws://` / `wss://` client with exponential reconnect backoff (`500 ms` up to `4,000 ms`) and automatic `hello` re-identification on reconnect. |
| [`public/js/i18n.js`](../public/js/i18n.js) | `TRANSLATIONS` dictionary supporting instant runtime switching between Traditional Chinese (`zh`, default) and English (`en`). |

---

## 2. Design System & Themes

### Typography
- **Bilingual UI:** `Plus Jakarta Sans` + `Noto Sans TC` (with `'PingFang TC'`, `'Microsoft JhengHei'` fallbacks).
- **Digits, Counters & Timers:** `JetBrains Mono` with `font-variant-numeric: tabular-nums` so numbers never jitter as digits or seconds update.

### Theme Palettes
Themes toggle via `<html data-theme="light" | "dark">`, persisted in `localStorage` (`sudoku_duel_theme`).

| Token | Light Mode (`[data-theme="light"]`) | Dark Mode (`[data-theme="dark"]`) | Purpose |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `hsl(38, 28%, 94%)` | `hsl(220, 16%, 10%)` | Outer warm paper / dark slate background |
| `--bg-surface` | `hsl(40, 38%, 98%)` | `hsl(220, 15%, 14%)` | Elevated cards and Sudoku board surface |
| `--ink-primary` | `hsl(220, 24%, 14%)` | `hsl(38, 24%, 91%)` | Primary copy & initial clue digits |
| `--ink-user` | `hsl(216, 68%, 36%)` | `hsl(206, 78%, 66%)` | Player-solved digits |
| `--accent-vermilion` | `hsl(13, 76%, 48%)` | `hsl(14, 78%, 58%)` | Lives (`♥`), mistake flash, Quick Match CTA |
| `--accent-jade` | `hsl(158, 50%, 34%)` | `hsl(156, 52%, 48%)` | Victory status & progress indicator |
| `--mini-solved` | `hsl(13, 76%, 50%)` | `hsl(32, 82%, 56%)` | Opponent-solved cells on blind mini-grid |

### Responsive Layout
- **Desktop (`>= 920px`):** Two-column arena (`minmax(0, 520px)` Sudoku column beside a `320px` Opponent HUD column); Solo mode centers a single `520px` column.
- **Mobile (`< 920px`):** Single-screen vertical stack (`100dvh`) ordering the compact opponent progress + `64px` mini-grid above a `min(95vw, 48dvh)` square board, tool strip, and 9-key numpad so players can play without scrolling.

---

## 3. Solving Mechanics & Controls

### Pencil Marks (Notes) & Undo
- Each empty cell stores candidate digits as a 9-bit bitmask (`1 << digit`, `digit = 1..9`).
- When Notes mode (`#btn-notes-toggle`) is active, entering `1..9` toggles bit `1 << digit`, pushes `{ cell, prevMask, nextMask }` onto `boardCtrl.undoStack`, and immediately sends `sync_notes` to the server.
- When the server confirms a correct `place_digit` or `hint_result`, it returns the updated `notes[81]` array with `1 << value` cleared across all 20 peers of the solved cell.
- **Undo (`#btn-undo`):** Reverts note edits and note-erase operations; confirmed correct digits cannot be undone.

### Keyboard Shortcuts (Desktop Arena)
Active whenever `#view-arena` is visible, `#result-modal` is hidden, and focus is outside `<input>`/`<textarea>`:

| Key | Action |
| :--- | :--- |
| `1`–`9` | Place digit (Notes OFF) or toggle candidate mark (Notes ON) |
| `ArrowUp/Down/Left/Right` or `W/A/S/D` | Wrap-around grid cell navigation |
| `N` or `Space` | Toggle Pencil Marks (Notes) mode |
| `Backspace`, `Delete`, or `0` | Clear all pencil marks in selected empty cell |
| `Ctrl+Z` / `Cmd+Z` | Undo last pencil-mark edit |

### Procedural Web Audio (`SoundEffects`)
`app.js` uses the browser Web Audio API (`AudioContext` + oscillators) for zero-asset tactile sound effects (`tap`, `correct`, `mistake`, and `win` triad), toggleable via `#btn-sound` (`sudoku_duel_sound`).

---

## 4. Invite Links, Clipboard Fallback & Persistence

### Invite Link Flow (`?room=CODE`) & Subfolder Hosting
- `public/index.html` references `./favicon.svg`, `./css/index.css`, and `./js/app.js` relatively, and `WsClient` derives the WebSocket endpoint from `window.location.pathname` (`wss://<host>/sudoku/ws` in production).
- `getInviteUrl(code)` builds `${origin}${basePath}/?room=${code}` so shared invite links work seamlessly under `/sudoku/`.
- Room codes can be copied in the Waiting Room via `#btn-copy-link` or selected directly from the read-only `#invite-url-input`.
- Because `navigator.clipboard.writeText()` is restricted on non-HTTPS origins and some embedded frames, `app.js` checks `navigator.clipboard && window.isSecureContext` and falls back to synchronous `legacyCopyText()` (`<textarea readonly>` + `document.execCommand('copy')`). If copying is blocked by browser policy, `#invite-url-input` is focused and selected with `copyManualPrompt`.
- Opening `/sudoku/?room=K7M4` pre-fills `#join-code-input`, stores `state.pendingJoinCode`, and sends `join_room` once `welcome` arrives (unless `welcome.inRoom` indicates the tab is already rejoining an active room).

### Browser Storage Keys

| Storage | Key | Value |
| :--- | :--- | :--- |
| `sessionStorage` | `sudoku_duel_token` | Per-tab UUID reconnect token (isolated per tab so two tabs can duel) |
| `localStorage` | `sudoku_duel_lang` | `'zh'` (default) or `'en'` |
| `localStorage` | `sudoku_duel_theme` | `'light'` (default) or `'dark'` |
| `localStorage` | `sudoku_duel_sound` | `'on'` (default) or `'off'` |
| `localStorage` | `sudoku_duel_nickname` | Last entered player nickname |

---

## 5. Adding or Updating Translations

All UI strings live in [`public/js/i18n.js`](../public/js/i18n.js) under `TRANSLATIONS.zh` and `TRANSLATIONS.en`:
1. Add matching keys to both `zh` and `en` objects (including function entries like `oppDisconnected(sec)` for interpolated text).
2. Elements tagged with `data-i18n="<key>"` in `index.html` update automatically inside `applyLanguage()`; dynamic states (such as modal titles, connection badges, and error toasts) read `t()[key]` directly.

import { TRANSLATIONS, diffKey } from './i18n.js';
import { WsClient } from './ws-client.js';
import { SudokuBoardController } from './board.js';

const TOKEN_STORAGE_KEY = 'sudoku_duel_token';
const LANG_STORAGE_KEY = 'sudoku_duel_lang';
const THEME_STORAGE_KEY = 'sudoku_duel_theme';
const SOUND_STORAGE_KEY = 'sudoku_duel_sound';
const NICKNAME_STORAGE_KEY = 'sudoku_duel_nickname';

function getOrCreateToken() {
  let token = sessionStorage.getItem(TOKEN_STORAGE_KEY);
  if (!token) {
    token = (crypto.randomUUID ? crypto.randomUUID() : `t_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);
    sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  }
  return token;
}

class SoundEffects {
  constructor(enabled = true) {
    this.enabled = enabled;
    this.ctx = null;
  }

  ensureCtx() {
    if (!this.enabled) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  tone(freq, duration, type = 'sine', volume = 0.05) {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  tap() { this.tone(520, 0.045, 'triangle', 0.03); }
  correct() { this.tone(660, 0.08, 'sine', 0.05); }
  mistake() { this.tone(175, 0.18, 'sawtooth', 0.045); }
  win() {
    this.tone(523.25, 0.14, 'sine', 0.05);
    setTimeout(() => this.tone(659.25, 0.14, 'sine', 0.05), 90);
    setTimeout(() => this.tone(783.99, 0.25, 'sine', 0.06), 180);
  }
}

function formatClock(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function renderHearts(container, lives, total = 3) {
  const spans = container.querySelectorAll('.heart');
  for (let i = 0; i < total; i++) {
    if (spans[i]) {
      spans[i].classList.toggle('is-lost', i >= lives);
    }
  }
}

// ==========================================================================
// App State
// ==========================================================================

const state = {
  token: getOrCreateToken(),
  lang: localStorage.getItem(LANG_STORAGE_KEY) || 'zh',
  theme: localStorage.getItem(THEME_STORAGE_KEY) || 'light',
  soundEnabled: localStorage.getItem(SOUND_STORAGE_KEY) !== 'off',
  nickname: localStorage.getItem(NICKNAME_STORAGE_KEY) || '',
  selectedDifficulty: 'medium',
  connStatus: 'connecting',

  view: 'lobby', // 'lobby' | 'room' | 'arena'
  room: null,
  match: null,
  pendingJoinCode: null,
  queueStartedAt: null,
  oppReconnectDeadline: null,
  lastResult: null,
};

const sfx = new SoundEffects(state.soundEnabled);

// DOM References
const el = {
  connBadge: document.getElementById('conn-badge'),
  connLabel: document.getElementById('conn-label'),
  btnLang: document.getElementById('btn-lang'),
  btnSound: document.getElementById('btn-sound'),
  btnTheme: document.getElementById('btn-theme'),
  toastFeed: document.getElementById('emoji-toast-feed'),

  viewLobby: document.getElementById('view-lobby'),
  viewRoom: document.getElementById('view-room'),
  viewArena: document.getElementById('view-arena'),

  nicknameInput: document.getElementById('nickname-input'),
  lobbyDiffBtns: Array.from(document.querySelectorAll('[data-diff]')),
  btnCreateRoom: document.getElementById('btn-create-room'),
  btnQuickMatch: document.getElementById('btn-quick-match'),
  btnSolo: document.getElementById('btn-solo'),
  joinForm: document.getElementById('join-form'),
  joinCodeInput: document.getElementById('join-code-input'),
  btnJoinRoom: document.getElementById('btn-join-room'),
  queuePanel: document.getElementById('queue-panel'),
  queueTitle: document.getElementById('queue-title'),
  queueMeta: document.getElementById('queue-meta'),
  btnCancelQueue: document.getElementById('btn-cancel-queue'),

  roomCodeDisplay: document.getElementById('room-code-display'),
  inviteUrlInput: document.getElementById('invite-url-input'),
  btnCopyLink: document.getElementById('btn-copy-link'),
  copyFeedback: document.getElementById('copy-feedback'),
  waitDiffBtns: Array.from(document.querySelectorAll('[data-wait-diff]')),
  waitSlot0: document.getElementById('wait-slot-0'),
  waitSlot1: document.getElementById('wait-slot-1'),
  waitName0: document.getElementById('wait-name-0'),
  waitName1: document.getElementById('wait-name-1'),
  countdownBanner: document.getElementById('countdown-banner'),
  countdownNumber: document.getElementById('countdown-number'),
  btnLeaveWaiting: document.getElementById('btn-leave-waiting'),

  arenaDiffBadge: document.getElementById('arena-diff-badge'),
  matchTimer: document.getElementById('match-timer'),
  playerLives: document.getElementById('player-lives'),
  myProgressText: document.getElementById('my-progress-text'),
  btnLeaveMatch: document.getElementById('btn-leave-match'),

  sudokuBoard: document.getElementById('sudoku-board'),
  toolsRow: document.getElementById('tools-row'),
  btnNotesToggle: document.getElementById('btn-notes-toggle'),
  notesStatusBadge: document.getElementById('notes-status-badge'),
  btnUndo: document.getElementById('btn-undo'),
  btnErase: document.getElementById('btn-erase'),
  btnHint: document.getElementById('btn-hint'),

  opponentPanel: document.getElementById('opponent-panel'),
  oppName: document.getElementById('opp-name'),
  seriesScore: document.getElementById('series-score'),
  oppLives: document.getElementById('opp-lives'),
  oppProgressPct: document.getElementById('opp-progress-pct'),
  oppProgressBar: document.getElementById('opp-progress-bar'),
  oppReconnectBanner: document.getElementById('opp-reconnect-banner'),
  emojiBtns: Array.from(document.querySelectorAll('.emoji-btn')),

  resultModal: document.getElementById('result-modal'),
  modalTitle: document.getElementById('modal-title'),
  modalReason: document.getElementById('modal-reason'),
  resultSeriesRow: document.getElementById('result-series-row'),
  resultSeriesBadge: document.getElementById('result-series-badge'),
  statsCompare: document.getElementById('stats-compare'),
  statYouName: document.getElementById('stat-you-name'),
  statYouTime: document.getElementById('stat-you-time'),
  statYouProgress: document.getElementById('stat-you-progress'),
  statYouMistakes: document.getElementById('stat-you-mistakes'),
  statOppBox: document.getElementById('stat-opp-box'),
  statOppName: document.getElementById('stat-opp-name'),
  statOppProgress: document.getElementById('stat-opp-progress'),
  statOppMistakes: document.getElementById('stat-opp-mistakes'),
  statOppLives: document.getElementById('stat-opp-lives'),
  resultDiffSection: document.getElementById('result-diff-section'),
  resultDiffLabel: document.getElementById('result-diff-label'),
  resultDiffBtns: Array.from(document.querySelectorAll('[data-result-diff]')),
  btnRematch: document.getElementById('btn-rematch'),
  btnBackLobby: document.getElementById('btn-back-lobby'),
};

function t() {
  return TRANSLATIONS[state.lang] || TRANSLATIONS.zh;
}

function showToast(text) {
  const item = document.createElement('div');
  item.className = 'toast-item';
  item.textContent = text;
  el.toastFeed.appendChild(item);
  setTimeout(() => item.remove(), 2300);
}

function getNickname() {
  const raw = el.nicknameInput.value.trim();
  if (raw) return raw;
  return state.lang === 'zh' ? '玩家' : 'Player';
}

function clearRoomUrlParam() {
  const url = new URL(window.location.href);
  if (url.searchParams.has('room')) {
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.pathname + url.search);
  }
}

function setView(viewName) {
  state.view = viewName;
  el.viewLobby.hidden = viewName !== 'lobby';
  el.viewRoom.hidden = viewName !== 'room';
  el.viewArena.hidden = viewName !== 'arena';
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  el.btnTheme.textContent = state.theme === 'dark' ? '☀️' : '🌙';
  localStorage.setItem(THEME_STORAGE_KEY, state.theme);
}

function applySoundIcon() {
  el.btnSound.textContent = state.soundEnabled ? '🔊' : '🔇';
  el.btnSound.setAttribute('aria-pressed', String(state.soundEnabled));
  sfx.enabled = state.soundEnabled;
  localStorage.setItem(SOUND_STORAGE_KEY, state.soundEnabled ? 'on' : 'off');
}

function applyLanguage() {
  const tr = t();
  document.documentElement.lang = state.lang === 'zh' ? 'zh-Hant' : 'en';
  document.title = tr.pageTitle;
  localStorage.setItem(LANG_STORAGE_KEY, state.lang);

  document.getElementById('brand-title').textContent = tr.brandTitle;
  document.getElementById('brand-sub').textContent = tr.brandSub;
  el.btnLang.textContent = tr.langBtn;
  renderConnStatus();

  document.getElementById('lobby-heading').textContent = tr.lobbyHeading;
  document.getElementById('lobby-lead').textContent = tr.lobbyLead;
  document.getElementById('label-nickname').textContent = tr.labelNickname;
  el.nicknameInput.placeholder = tr.nicknamePlaceholder;
  document.getElementById('label-difficulty').textContent = tr.labelDifficulty;
  el.btnCreateRoom.textContent = tr.btnCreateRoom;
  el.btnQuickMatch.textContent = tr.btnQuickMatch;
  el.btnSolo.textContent = tr.btnSolo;
  el.joinCodeInput.placeholder = tr.joinPlaceholder;
  el.btnJoinRoom.textContent = tr.btnJoinRoom;
  el.queueTitle.textContent = tr.queueTitle;
  el.btnCancelQueue.textContent = tr.btnCancelQueue;

  const footnoteSpans = document.getElementById('rules-footnote').children;
  for (let i = 0; i < tr.rulesFootnote.length; i++) {
    if (footnoteSpans[i]) footnoteSpans[i].textContent = tr.rulesFootnote[i];
  }

  document.getElementById('waiting-code-label').textContent = tr.waitingCodeLabel;
  el.btnCopyLink.textContent = tr.btnCopyLink;
  el.copyFeedback.textContent = tr.copyFeedback;
  document.getElementById('waiting-diff-label').textContent = tr.waitingDiffLabel;
  document.getElementById('wait-tag-0').textContent = tr.waitTag0;
  document.getElementById('wait-tag-1').textContent = tr.waitTag1;
  document.getElementById('countdown-label').textContent = tr.countdownLabel;
  el.btnLeaveWaiting.textContent = tr.btnLeaveWaiting;

  el.btnLeaveMatch.textContent = tr.btnLeaveMatch;
  document.getElementById('label-notes').textContent = tr.labelNotes;
  document.getElementById('label-undo').textContent = tr.labelUndo;
  document.getElementById('label-erase').textContent = tr.labelErase;
  document.getElementById('label-hint').textContent = tr.labelHint;
  document.getElementById('opp-role-label').textContent = tr.oppRoleLabel;
  document.getElementById('minigrid-caption').textContent = tr.minigridCaption;
  el.btnBackLobby.textContent = tr.btnBackLobby;

  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.dataset.i18n;
    if (typeof tr[key] === 'string') {
      node.textContent = tr[key];
    }
  }

  if (state.room) {
    renderRoomState(state.room);
  }
  if (state.match) {
    el.arenaDiffBadge.textContent = tr[diffKey(state.match.difficulty)];
    updateNotesUi();
  }
  if (state.lastResult && !el.resultModal.hidden) {
    renderResultModal(state.lastResult);
  }
}

function renderConnStatus() {
  const tr = t();
  el.connBadge.dataset.state = state.connStatus;
  if (state.connStatus === 'online') el.connLabel.textContent = tr.connOnline;
  else if (state.connStatus === 'offline') el.connLabel.textContent = tr.connOffline;
  else el.connLabel.textContent = tr.connConnecting;
}

function renderLobbyDifficulty() {
  for (const btn of el.lobbyDiffBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.diff === state.selectedDifficulty));
  }
}

function updateNotesUi() {
  const tr = t();
  const on = boardCtrl.notesMode;
  el.btnNotesToggle.setAttribute('aria-pressed', String(on));
  el.notesStatusBadge.textContent = on ? tr.notesOn : tr.notesOff;
  el.btnUndo.disabled = !boardCtrl.canUndo();
}

function getInviteUrl(code) {
  const basePath = window.location.pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
  return `${window.location.origin}${basePath}/?room=${encodeURIComponent(code)}`;
}

function renderRoomState(room) {
  state.room = room;
  const tr = t();
  const you = room.players.find((p) => p.slot === room.youSlot);
  const opp = room.players.find((p) => p.slot !== room.youSlot);
  const isHost = room.youSlot === 0 || room.mode === 'solo';

  if (room.mode === 'pvp' && (room.status === 'waiting' || room.status === 'countdown')) {
    setView('room');
    el.resultModal.hidden = true;
    el.roomCodeDisplay.textContent = room.code;
    el.inviteUrlInput.value = getInviteUrl(room.code);

    const p0 = room.players.find((p) => p.slot === 0);
    const p1 = room.players.find((p) => p.slot === 1);
    el.waitName0.textContent = p0 ? p0.nickname : '—';
    if (p1) {
      el.waitName1.textContent = p1.nickname;
      el.waitSlot1.classList.remove('is-empty');
    } else {
      el.waitName1.textContent = tr.waitingForOpponent;
      el.waitSlot1.classList.add('is-empty');
    }

    for (const btn of el.waitDiffBtns) {
      btn.setAttribute('aria-pressed', String(btn.dataset.waitDiff === room.difficulty));
      btn.disabled = !isHost || room.status === 'countdown';
    }

    el.countdownBanner.hidden = room.status !== 'countdown';
    if (room.status === 'countdown' && room.countdownEndsAt) {
      const remainSec = Math.max(1, Math.ceil((room.countdownEndsAt - Date.now()) / 1000));
      el.countdownNumber.textContent = String(remainSec);
    }
  }

  // Update rematch & difficulty controls inside result modal if visible
  if (!el.resultModal.hidden && state.lastResult) {
    for (const btn of el.resultDiffBtns) {
      btn.setAttribute('aria-pressed', String(btn.dataset.resultDiff === room.difficulty));
      btn.disabled = !isHost;
    }

    if (room.mode === 'pvp' && state.lastResult.canRematch) {
      if (you?.rematchReady) {
        el.btnRematch.textContent = tr.btnRematchWaiting;
        el.btnRematch.disabled = true;
      } else if (opp?.rematchReady) {
        el.btnRematch.textContent = tr.btnRematchOpponentReady;
        el.btnRematch.disabled = false;
      } else {
        el.btnRematch.textContent = tr.btnRematch;
        el.btnRematch.disabled = false;
      }
    }
  }
}

function applyOpponentProgress(opp) {
  if (!opp) return;
  el.oppName.textContent = opp.nickname || '—';
  renderHearts(el.oppLives, opp.lives ?? 3);
  const pct = opp.progressPct ?? 0;
  el.oppProgressPct.textContent = `${pct}%`;
  el.oppProgressBar.style.width = `${pct}%`;
  if (opp.filledMask) {
    boardCtrl.updateOpponentMask(opp.filledMask);
  }
  state.oppReconnectDeadline = opp.connected === false ? opp.reconnectDeadline : null;
  updateOppReconnectBanner();
}

function updateOppReconnectBanner() {
  const tr = t();
  if (!state.oppReconnectDeadline) {
    el.oppReconnectBanner.hidden = true;
    return;
  }
  const sec = Math.max(0, Math.ceil((state.oppReconnectDeadline - Date.now()) / 1000));
  el.oppReconnectBanner.hidden = false;
  el.oppReconnectBanner.textContent = tr.oppDisconnected(sec);
}

function enterArena(payload, isSync = false) {
  const tr = t();
  setView('arena');
  el.resultModal.hidden = true;
  state.lastResult = null;
  state.queueStartedAt = null;
  el.queuePanel.hidden = true;

  const isSolo = payload.mode === 'solo';
  el.viewArena.classList.toggle('is-solo', isSolo);
  el.opponentPanel.hidden = isSolo;
  el.btnHint.hidden = !isSolo;
  el.toolsRow.classList.toggle('has-hint', isSolo);

  const offsetMs = payload.serverNow ? Date.now() - payload.serverNow : 0;
  state.match = {
    code: payload.code,
    mode: payload.mode,
    difficulty: payload.difficulty,
    youSlot: payload.youSlot,
    startedAt: (payload.startedAt || Date.now()) + offsetMs,
    endedAt: payload.status === 'finished' ? Date.now() : null,
    lives: payload.lives ?? 3,
    progressPct: payload.progressPct ?? 0,
    scores: payload.scores || [0, 0],
    players: payload.players || [],
  };

  boardCtrl.loadPuzzle({
    givens: payload.givens,
    board: isSync ? payload.board : payload.givens,
    notes: isSync ? payload.notes : null,
  });
  boardCtrl.setLocked(payload.status === 'finished');
  boardCtrl.resetOpponentMask(payload.givens);

  el.arenaDiffBadge.textContent = tr[diffKey(payload.difficulty)];
  renderHearts(el.playerLives, state.match.lives);
  el.myProgressText.textContent = `${state.match.progressPct}%`;
  updateNotesUi();

  if (!isSolo) {
    const oppSlot = 1 - payload.youSlot;
    const myScore = state.match.scores[payload.youSlot] || 0;
    const oppScore = state.match.scores[oppSlot] || 0;
    el.seriesScore.textContent = `${myScore} : ${oppScore}`;

    if (payload.opponentProgress) {
      applyOpponentProgress(payload.opponentProgress);
    } else {
      const oppPlayer = state.match.players.find((p) => p.slot !== payload.youSlot);
      el.oppName.textContent = oppPlayer ? oppPlayer.nickname : '—';
      renderHearts(el.oppLives, 3);
      el.oppProgressPct.textContent = '0%';
      el.oppProgressBar.style.width = '0%';
      state.oppReconnectDeadline = null;
      updateOppReconnectBanner();
    }
  }

  updateTimers();
}

function renderResultModal(result) {
  const tr = t();
  state.lastResult = result;
  if (state.match && !state.match.endedAt) {
    state.match.endedAt = Date.now();
  }
  boardCtrl.setLocked(true);

  const isSolo = result.mode === 'solo';
  const youSlot = state.room?.youSlot ?? state.match?.youSlot ?? 0;
  const oppSlot = 1 - youSlot;
  const won = result.winnerSlot === youSlot;

  el.modalTitle.className = 'modal-title';
  if (isSolo) {
    el.modalTitle.textContent = won ? tr.soloWinTitle : tr.soloLossTitle;
    el.modalTitle.classList.add(won ? 'is-win' : 'is-loss');
  } else {
    el.modalTitle.textContent = won ? tr.winTitle : tr.lossTitle;
    el.modalTitle.classList.add(won ? 'is-win' : 'is-loss');
  }

  switch (result.reason) {
    case 'completed':
      el.modalReason.textContent = won ? tr.reasonCompletedWin : tr.reasonCompletedLoss;
      break;
    case 'opponent_eliminated':
      el.modalReason.textContent = tr.reasonOppEliminated;
      break;
    case 'eliminated':
      el.modalReason.textContent = tr.reasonSelfEliminated;
      break;
    case 'opponent_left':
      el.modalReason.textContent = tr.reasonOppLeft;
      break;
    case 'opponent_disconnected':
      el.modalReason.textContent = tr.reasonOppDisconnected;
      break;
    default:
      el.modalReason.textContent = '';
  }

  el.resultSeriesRow.hidden = isSolo;
  if (!isSolo && Array.isArray(result.scores)) {
    const myS = result.scores[youSlot] || 0;
    const oppS = result.scores[oppSlot] || 0;
    el.resultSeriesBadge.textContent = `${myS} : ${oppS}`;
    el.seriesScore.textContent = `${myS} : ${oppS}`;
  }

  const youSummary = result.summary?.find((p) => p.slot === youSlot);
  const oppSummary = result.summary?.find((p) => p.slot !== youSlot);

  el.statsCompare.classList.toggle('is-solo', isSolo || !oppSummary);
  el.statOppBox.hidden = isSolo || !oppSummary;

  el.statYouName.textContent = youSummary ? `${youSummary.nickname} (${tr.youLabel})` : tr.youLabel;
  el.statYouTime.textContent = formatClock(result.durationMs || 0);
  el.statYouProgress.textContent = `${youSummary?.progressPct ?? 0}%`;
  el.statYouMistakes.textContent = String(youSummary?.mistakes ?? 0);

  if (!isSolo && oppSummary) {
    el.statOppName.textContent = oppSummary.nickname;
    el.statOppProgress.textContent = `${oppSummary.progressPct}%`;
    el.statOppMistakes.textContent = String(oppSummary.mistakes);
    el.statOppLives.textContent = String(oppSummary.lives);
  }

  const isHost = youSlot === 0 || isSolo;
  el.resultDiffSection.hidden = !result.canRematch;
  el.resultDiffLabel.textContent = isSolo ? tr.resultDiffLabelSolo : tr.resultDiffLabel;
  const activeDiff = state.room?.difficulty || result.difficulty || state.selectedDifficulty;
  for (const btn of el.resultDiffBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.resultDiff === activeDiff));
    btn.disabled = !isHost;
  }

  el.btnRematch.hidden = !result.canRematch;
  el.btnRematch.disabled = false;
  el.btnRematch.textContent = tr.btnRematch;

  el.resultModal.hidden = false;
}

function updateTimers() {
  if (state.queueStartedAt && !el.queuePanel.hidden) {
    el.queueMeta.textContent = formatClock(Date.now() - state.queueStartedAt);
  }
  if (state.view === 'room' && state.room?.status === 'countdown' && state.room.countdownEndsAt) {
    const remainSec = Math.max(1, Math.ceil((state.room.countdownEndsAt - Date.now()) / 1000));
    el.countdownNumber.textContent = String(remainSec);
  }
  if (state.view === 'arena' && state.match) {
    const endTs = state.match.endedAt || Date.now();
    el.matchTimer.textContent = formatClock(endTs - state.match.startedAt);
    updateOppReconnectBanner();
  }
}

setInterval(updateTimers, 250);

// ==========================================================================
// Board & WebSocket Wiring
// ==========================================================================

const boardCtrl = new SudokuBoardController({
  boardEl: el.sudokuBoard,
  minigridEl: document.getElementById('opponent-minigrid'),
  numpadEl: document.getElementById('numpad'),
  onPlaceDigit: (cell, value) => {
    wsClient.send({ type: 'place_digit', cell, value });
  },
  onNotesChanged: (cell, notesMask) => {
    sfx.tap();
    updateNotesUi();
    wsClient.send({ type: 'sync_notes', cell, notesMask });
  },
});

const wsClient = new WsClient({
  onStatus: (status) => {
    state.connStatus = status;
    renderConnStatus();
  },
  getHelloPayload: () => ({
    token: state.token,
    nickname: getNickname(),
  }),
  onMessage: (msg) => {
    const tr = t();
    switch (msg.type) {
      case 'welcome': {
        state.token = msg.token;
        sessionStorage.setItem(TOKEN_STORAGE_KEY, msg.token);
        if (msg.inRoom) {
          state.pendingJoinCode = null;
        } else if (state.pendingJoinCode) {
          const code = state.pendingJoinCode;
          state.pendingJoinCode = null;
          wsClient.send({ type: 'join_room', code, nickname: getNickname() });
        }
        break;
      }
      case 'queue_state': {
        if (msg.queued) {
          state.queueStartedAt = Date.now();
          el.queuePanel.hidden = false;
          updateTimers();
        } else {
          state.queueStartedAt = null;
          el.queuePanel.hidden = true;
        }
        break;
      }
      case 'room_state': {
        state.pendingJoinCode = null;
        renderRoomState(msg);
        break;
      }
      case 'match_start': {
        state.pendingJoinCode = null;
        enterArena(msg, false);
        break;
      }
      case 'match_sync': {
        state.pendingJoinCode = null;
        enterArena(msg, true);
        if (msg.status === 'finished' && msg.lastResult) {
          renderResultModal(msg.lastResult);
        }
        break;
      }
      case 'move_result': {
        if (!state.match) break;
        state.match.lives = msg.lives;
        state.match.progressPct = msg.progressPct;
        renderHearts(el.playerLives, msg.lives);
        el.myProgressText.textContent = `${msg.progressPct}%`;

        if (msg.correct) {
          sfx.correct();
          boardCtrl.applyConfirmedMove({
            cell: msg.cell,
            value: msg.value,
            notes: msg.notes,
          });
          updateNotesUi();
        } else {
          sfx.mistake();
          boardCtrl.flashMistake(msg.cell, msg.value);
        }
        break;
      }
      case 'hint_result': {
        if (!state.match) break;
        state.match.progressPct = msg.progressPct;
        el.myProgressText.textContent = `${msg.progressPct}%`;
        sfx.correct();
        boardCtrl.applyConfirmedMove({
          cell: msg.cell,
          value: msg.value,
          notes: msg.notes,
          isHint: true,
        });
        updateNotesUi();
        break;
      }
      case 'opponent_progress': {
        applyOpponentProgress(msg);
        break;
      }
      case 'opponent_connection': {
        if (msg.connected) {
          state.oppReconnectDeadline = null;
          updateOppReconnectBanner();
          showToast(tr.oppReconnected);
        } else {
          state.oppReconnectDeadline = msg.deadlineAt;
          updateOppReconnectBanner();
        }
        break;
      }
      case 'opponent_left': {
        showToast(tr.errOpponentLeftRoom(msg.nickname));
        break;
      }
      case 'emoji_reaction': {
        showToast(`${msg.nickname}: ${msg.emoji}`);
        break;
      }
      case 'match_over': {
        const youSlot = state.room?.youSlot ?? state.match?.youSlot ?? 0;
        if (msg.winnerSlot === youSlot) {
          sfx.win();
        }
        renderResultModal(msg);
        break;
      }
      case 'error': {
        clearRoomUrlParam();
        if (msg.code === 'ROOM_NOT_FOUND') showToast(tr.errRoomNotFound);
        else if (msg.code === 'ROOM_FULL') showToast(tr.errRoomFull);
        else if (msg.code === 'INVALID_CODE') showToast(tr.errInvalidCode);
        else showToast(msg.message || tr.errGeneric);
        break;
      }
    }
  },
});

// ==========================================================================
// UI Event Bindings
// ==========================================================================

el.nicknameInput.value = state.nickname;
el.nicknameInput.addEventListener('input', () => {
  state.nickname = el.nicknameInput.value;
  localStorage.setItem(NICKNAME_STORAGE_KEY, state.nickname);
});

el.btnLang.addEventListener('click', () => {
  state.lang = state.lang === 'zh' ? 'en' : 'zh';
  applyLanguage();
});

el.btnTheme.addEventListener('click', () => {
  state.theme = state.theme === 'dark' ? 'light' : 'dark';
  applyTheme();
});

el.btnSound.addEventListener('click', () => {
  state.soundEnabled = !state.soundEnabled;
  applySoundIcon();
});

for (const btn of el.lobbyDiffBtns) {
  btn.addEventListener('click', () => {
    state.selectedDifficulty = btn.dataset.diff;
    renderLobbyDifficulty();
  });
}

el.btnCreateRoom.addEventListener('click', () => {
  wsClient.send({
    type: 'create_room',
    difficulty: state.selectedDifficulty,
    nickname: getNickname(),
  });
});

el.btnQuickMatch.addEventListener('click', () => {
  wsClient.send({
    type: 'quick_match',
    difficulty: state.selectedDifficulty,
    nickname: getNickname(),
  });
});

el.btnCancelQueue.addEventListener('click', () => {
  wsClient.send({ type: 'cancel_queue' });
});

el.btnSolo.addEventListener('click', () => {
  wsClient.send({
    type: 'start_solo',
    difficulty: state.selectedDifficulty,
    nickname: getNickname(),
  });
});

el.joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = el.joinCodeInput.value.trim().toUpperCase();
  if (!code) {
    showToast(t().errInvalidCode);
    return;
  }
  wsClient.send({
    type: 'join_room',
    code,
    nickname: getNickname(),
  });
});

function legacyCopyText(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  try {
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(ta);
  }
}

let copyFeedbackTimer = null;

function showCopyStatus(message, isSuccess) {
  el.copyFeedback.textContent = message;
  el.copyFeedback.style.color = isSuccess ? 'var(--accent-jade)' : 'var(--accent-amber)';
  el.copyFeedback.hidden = false;
  if (copyFeedbackTimer) clearTimeout(copyFeedbackTimer);
  copyFeedbackTimer = setTimeout(() => {
    el.copyFeedback.hidden = true;
  }, 2600);
}

el.inviteUrlInput.addEventListener('click', () => {
  el.inviteUrlInput.focus();
  el.inviteUrlInput.select();
  el.inviteUrlInput.setSelectionRange(0, el.inviteUrlInput.value.length);
});

el.btnCopyLink.addEventListener('click', async () => {
  if (!state.room?.code) return;
  const inviteUrl = getInviteUrl(state.room.code);
  const tr = t();

  let copied = false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      copied = true;
    } catch {
      copied = legacyCopyText(inviteUrl);
    }
  } else {
    copied = legacyCopyText(inviteUrl);
  }

  if (copied) {
    showCopyStatus(tr.copyFeedback, true);
  } else {
    el.inviteUrlInput.focus();
    el.inviteUrlInput.select();
    el.inviteUrlInput.setSelectionRange(0, inviteUrl.length);
    showCopyStatus(tr.copyManualPrompt, false);
  }
});

for (const btn of el.waitDiffBtns) {
  btn.addEventListener('click', () => {
    wsClient.send({ type: 'set_difficulty', difficulty: btn.dataset.waitDiff });
  });
}

for (const btn of el.resultDiffBtns) {
  btn.addEventListener('click', () => {
    wsClient.send({ type: 'set_difficulty', difficulty: btn.dataset.resultDiff });
  });
}

function leaveToLobby() {
  wsClient.send({ type: 'leave_room' });
  state.room = null;
  state.match = null;
  state.lastResult = null;
  state.oppReconnectDeadline = null;
  el.resultModal.hidden = true;
  clearRoomUrlParam();
  setView('lobby');
}

el.btnLeaveWaiting.addEventListener('click', leaveToLobby);
el.btnLeaveMatch.addEventListener('click', leaveToLobby);
el.btnBackLobby.addEventListener('click', leaveToLobby);

el.btnNotesToggle.addEventListener('click', () => {
  boardCtrl.setNotesMode(!boardCtrl.notesMode);
  updateNotesUi();
});

el.btnUndo.addEventListener('click', () => {
  boardCtrl.undo();
  updateNotesUi();
});

el.btnErase.addEventListener('click', () => {
  boardCtrl.eraseSelectedNotes();
  updateNotesUi();
});

el.btnHint.addEventListener('click', () => {
  if (state.match?.mode !== 'solo') return;
  wsClient.send({ type: 'request_hint', cell: boardCtrl.selectedCell });
});

el.btnRematch.addEventListener('click', () => {
  wsClient.send({ type: 'rematch_vote' });
});

for (const btn of el.emojiBtns) {
  btn.addEventListener('click', () => {
    wsClient.send({ type: 'send_emoji', emoji: btn.dataset.emoji });
  });
}

// Keyboard Shortcuts in Arena
window.addEventListener('keydown', (e) => {
  if (state.view !== 'arena' || !el.resultModal.hidden) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  if (e.key >= '1' && e.key <= '9' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    boardCtrl.handleDigitInput(Number(e.key));
    return;
  }

  switch (e.key) {
    case 'ArrowUp':
    case 'w':
    case 'W':
      e.preventDefault();
      boardCtrl.moveSelection(-1, 0);
      break;
    case 'ArrowDown':
    case 's':
    case 'S':
      e.preventDefault();
      boardCtrl.moveSelection(1, 0);
      break;
    case 'ArrowLeft':
    case 'a':
    case 'A':
      e.preventDefault();
      boardCtrl.moveSelection(0, -1);
      break;
    case 'ArrowRight':
    case 'd':
    case 'D':
      e.preventDefault();
      boardCtrl.moveSelection(0, 1);
      break;
    case 'n':
    case 'N':
    case ' ':
      e.preventDefault();
      boardCtrl.setNotesMode(!boardCtrl.notesMode);
      updateNotesUi();
      break;
    case 'Backspace':
    case 'Delete':
    case '0':
      e.preventDefault();
      boardCtrl.eraseSelectedNotes();
      updateNotesUi();
      break;
    case 'z':
    case 'Z':
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        boardCtrl.undo();
        updateNotesUi();
      }
      break;
  }
});

// Check URL invite parameter (?room=CODE)
const params = new URLSearchParams(window.location.search);
const inviteRoom = params.get('room');
if (inviteRoom && /^[a-zA-Z0-9]{2,8}$/.test(inviteRoom.trim())) {
  const code = inviteRoom.trim().toUpperCase();
  el.joinCodeInput.value = code;
  state.pendingJoinCode = code;
}

// Initialize UI and connect
applyTheme();
applySoundIcon();
applyLanguage();
renderLobbyDifficulty();
wsClient.connect();

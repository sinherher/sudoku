import { randomUUID } from 'node:crypto';
import {
  PEERS,
  generatePuzzle,
  normalizeDifficulty,
} from './sudoku.js';

export const INITIAL_LIVES = 3;
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ALLOWED_EMOJIS = new Set(['👍', '🔥', '😱', '🤔', '🎉', '👏']);

function sanitizeNickname(raw, fallback = 'Player') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 20);
  return cleaned || fallback;
}

function sanitizeToken(raw) {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().slice(0, 64);
    if (/^[a-zA-Z0-9_-]{8,64}$/.test(cleaned)) {
      return cleaned;
    }
  }
  return randomUUID();
}

function computeProgressPct(solvedCount, totalToSolve) {
  if (!totalToSolve || totalToSolve <= 0) return 100;
  return Math.min(100, Math.round((solvedCount / totalToSolve) * 100));
}

export function buildFilledMask(givens, board) {
  let mask = '';
  for (let i = 0; i < 81; i++) {
    if (givens[i] !== 0) {
      mask += '1';
    } else if (board[i] !== 0) {
      mask += '2';
    } else {
      mask += '0';
    }
  }
  return mask;
}

export class GameManager {
  constructor(options = {}) {
    this.countdownMs = options.countdownMs ?? 3000;
    this.reconnectGraceMs = options.reconnectGraceMs ?? 60_000;
    this.reactionCooldownMs = options.reactionCooldownMs ?? 2000;
    this.staleRoomMs = options.staleRoomMs ?? 2 * 60 * 60 * 1000;

    this.rooms = new Map(); // code -> room
    this.queues = new Map(); // difficulty -> { token, nickname, ws, enqueuedAt }
    this.tokenSessions = new Map(); // token -> { ws, nickname, roomCode, queueDifficulty }
    this.wsToToken = new Map(); // ws -> token

    this.gcInterval = setInterval(() => this.cleanupStaleRooms(), 5 * 60 * 1000);
    if (typeof this.gcInterval.unref === 'function') {
      this.gcInterval.unref();
    }
  }

  destroy() {
    clearInterval(this.gcInterval);
    for (const room of this.rooms.values()) {
      if (room.countdownTimer) clearTimeout(room.countdownTimer);
      for (const p of room.players) {
        if (p.reconnectTimer) clearTimeout(p.reconnectTimer);
      }
    }
    this.rooms.clear();
    this.queues.clear();
    this.tokenSessions.clear();
    this.wsToToken.clear();
  }

  getStats() {
    let queuedPlayers = 0;
    for (const q of this.queues.values()) {
      if (q && q.ws?.readyState === 1) queuedPlayers++;
    }
    return {
      activeRooms: this.rooms.size,
      queuedPlayers,
    };
  }

  cleanupStaleRooms() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      const anyConnected = room.players.some((p) => p.connected);
      if (!anyConnected && now - room.updatedAt > 5 * 60 * 1000) {
        this.deleteRoom(code);
        continue;
      }
      if (now - room.updatedAt > this.staleRoomMs) {
        this.deleteRoom(code);
      }
    }
  }

  deleteRoom(code) {
    const room = this.rooms.get(code);
    if (!room) return;
    if (room.countdownTimer) clearTimeout(room.countdownTimer);
    for (const p of room.players) {
      if (p.reconnectTimer) clearTimeout(p.reconnectTimer);
      const sess = this.tokenSessions.get(p.token);
      if (sess && sess.roomCode === code) {
        sess.roomCode = null;
      }
    }
    this.rooms.delete(code);
  }

  generateRoomCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += ROOM_CODE_ALPHABET[Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) return code;
    }
    return randomUUID().slice(0, 6).toUpperCase();
  }

  send(ws, payload) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  sendError(ws, code, message) {
    this.send(ws, { type: 'error', code, message });
  }

  ensureSession(ws, rawToken, rawNickname) {
    let token = this.wsToToken.get(ws);
    if (token && this.tokenSessions.has(token)) {
      const session = this.tokenSessions.get(token);
      if (rawNickname !== undefined) {
        session.nickname = sanitizeNickname(rawNickname, session.nickname);
      }
      return session;
    }

    token = sanitizeToken(rawToken);
    const existing = this.tokenSessions.get(token);
    if (existing) {
      if (existing.ws && existing.ws !== ws) {
        this.wsToToken.delete(existing.ws);
        try {
          existing.ws.close(4001, 'Superseded by newer connection');
        } catch {
          // ignore
        }
      }
      existing.ws = ws;
      if (rawNickname !== undefined) {
        existing.nickname = sanitizeNickname(rawNickname, existing.nickname);
      }
      this.wsToToken.set(ws, token);
      return existing;
    }

    const session = {
      token,
      ws,
      nickname: sanitizeNickname(rawNickname, 'Player'),
      roomCode: null,
      queueDifficulty: null,
    };
    this.tokenSessions.set(token, session);
    this.wsToToken.set(ws, token);
    return session;
  }

  createPlayerRecord(session, slot) {
    return {
      token: session.token,
      nickname: session.nickname,
      slot,
      ws: session.ws,
      connected: true,
      reconnectTimer: null,
      reconnectDeadline: null,
      board: new Array(81).fill(0),
      notes: new Array(81).fill(0),
      lives: INITIAL_LIVES,
      mistakes: 0,
      hintsUsed: 0,
      solvedCount: 0,
      finishedAt: null,
      rematchReady: false,
      lastReactionAt: 0,
    };
  }

  resetPlayerForPuzzle(player, puzzle) {
    player.board = puzzle.givens.slice();
    player.notes = new Array(81).fill(0);
    player.lives = INITIAL_LIVES;
    player.mistakes = 0;
    player.hintsUsed = 0;
    player.solvedCount = 0;
    player.finishedAt = null;
    player.rematchReady = false;
  }

  buildPlayersSummary(room) {
    const totalToSolve = room.puzzle?.emptyCount || 0;
    return room.players.map((p) => ({
      slot: p.slot,
      nickname: p.nickname,
      connected: p.connected,
      reconnectDeadline: p.reconnectDeadline,
      rematchReady: p.rematchReady,
      lives: p.lives,
      mistakes: p.mistakes,
      hintsUsed: p.hintsUsed,
      solvedCount: p.solvedCount,
      progressPct: computeProgressPct(p.solvedCount, totalToSolve),
    }));
  }

  buildOpponentProgress(room, player) {
    if (room.mode !== 'pvp') return null;
    const opp = room.players.find((p) => p.slot !== player.slot);
    if (!opp || !room.puzzle) return null;
    return {
      slot: opp.slot,
      nickname: opp.nickname,
      connected: opp.connected,
      reconnectDeadline: opp.reconnectDeadline,
      filledMask: buildFilledMask(room.puzzle.givens, opp.board),
      solvedCount: opp.solvedCount,
      totalToSolve: room.puzzle.emptyCount,
      progressPct: computeProgressPct(opp.solvedCount, room.puzzle.emptyCount),
      lives: opp.lives,
      mistakes: opp.mistakes,
    };
  }

  broadcastRoomState(room) {
    room.updatedAt = Date.now();
    const playersSummary = this.buildPlayersSummary(room);
    for (const p of room.players) {
      this.send(p.ws, {
        type: 'room_state',
        code: room.code,
        mode: room.mode,
        status: room.status,
        difficulty: room.difficulty,
        scores: room.scores,
        round: room.round,
        countdownEndsAt: room.countdownEndsAt,
        serverNow: Date.now(),
        youSlot: p.slot,
        players: playersSummary,
      });
    }
  }

  broadcastOpponentProgress(room, actingPlayer) {
    if (room.mode !== 'pvp' || !room.puzzle) return;
    const opp = room.players.find((p) => p.slot !== actingPlayer.slot);
    if (!opp) return;
    this.send(opp.ws, {
      type: 'opponent_progress',
      slot: actingPlayer.slot,
      nickname: actingPlayer.nickname,
      connected: actingPlayer.connected,
      reconnectDeadline: actingPlayer.reconnectDeadline,
      filledMask: buildFilledMask(room.puzzle.givens, actingPlayer.board),
      solvedCount: actingPlayer.solvedCount,
      totalToSolve: room.puzzle.emptyCount,
      progressPct: computeProgressPct(actingPlayer.solvedCount, room.puzzle.emptyCount),
      lives: actingPlayer.lives,
      mistakes: actingPlayer.mistakes,
    });
  }

  removeFromQueue(session, notify = false) {
    if (!session.queueDifficulty) return;
    const diff = session.queueDifficulty;
    const entry = this.queues.get(diff);
    if (entry && entry.token === session.token) {
      this.queues.delete(diff);
    }
    session.queueDifficulty = null;
    if (notify) {
      this.send(session.ws, { type: 'queue_state', queued: false, difficulty: null });
    }
  }

  leaveRoomBySession(session) {
    if (!session.roomCode) return;
    const room = this.rooms.get(session.roomCode);
    session.roomCode = null;
    if (!room) return;

    const leavingPlayer = room.players.find((p) => p.token === session.token);
    if (!leavingPlayer) return;

    if (leavingPlayer.reconnectTimer) {
      clearTimeout(leavingPlayer.reconnectTimer);
      leavingPlayer.reconnectTimer = null;
      leavingPlayer.reconnectDeadline = null;
    }

    if (room.mode === 'solo' || room.players.length <= 1) {
      this.deleteRoom(room.code);
      return;
    }

    const opponent = room.players.find((p) => p.token !== session.token);
    if (!opponent) {
      this.deleteRoom(room.code);
      return;
    }

    if (room.status === 'playing' || room.status === 'countdown') {
      if (room.countdownTimer) {
        clearTimeout(room.countdownTimer);
        room.countdownTimer = null;
      }
      this.finishMatch(room, opponent.slot, 'opponent_left');
      room.players = [opponent];
      return;
    }

    room.players = [opponent];
    opponent.slot = 0;
    opponent.rematchReady = false;
    room.scores = [0, 0];
    room.status = 'waiting';
    room.countdownEndsAt = null;
    this.send(opponent.ws, {
      type: 'opponent_left',
      nickname: leavingPlayer.nickname,
    });
    this.broadcastRoomState(room);
  }

  beginCountdown(room) {
    if (room.countdownTimer) {
      clearTimeout(room.countdownTimer);
      room.countdownTimer = null;
    }
    for (const p of room.players) {
      p.rematchReady = false;
    }
    room.status = 'countdown';
    room.countdownEndsAt = Date.now() + this.countdownMs;
    this.broadcastRoomState(room);

    room.countdownTimer = setTimeout(() => {
      room.countdownTimer = null;
      if (!this.rooms.has(room.code)) return;
      if (room.mode === 'pvp' && room.players.length < 2) {
        room.status = 'waiting';
        room.countdownEndsAt = null;
        this.broadcastRoomState(room);
        return;
      }
      this.startMatch(room);
    }, this.countdownMs);
  }

  startMatch(room) {
    if (room.countdownTimer) {
      clearTimeout(room.countdownTimer);
      room.countdownTimer = null;
    }

    const puzzle = generatePuzzle(room.difficulty);
    room.puzzle = puzzle;
    room.round += 1;
    room.status = 'playing';
    room.countdownEndsAt = null;
    room.startedAt = Date.now();
    room.lastResult = null;
    room.updatedAt = room.startedAt;

    for (const p of room.players) {
      this.resetPlayerForPuzzle(p, puzzle);
    }

    const playersSummary = this.buildPlayersSummary(room);
    for (const p of room.players) {
      this.send(p.ws, {
        type: 'match_start',
        code: room.code,
        mode: room.mode,
        difficulty: room.difficulty,
        round: room.round,
        scores: room.scores,
        youSlot: p.slot,
        givens: puzzle.givens,
        totalToSolve: puzzle.emptyCount,
        lives: p.lives,
        startedAt: room.startedAt,
        serverNow: Date.now(),
        players: playersSummary,
        opponentProgress: this.buildOpponentProgress(room, p),
      });
    }
  }

  finishMatch(room, winnerSlot, reason) {
    if (room.status === 'finished') return;
    if (room.countdownTimer) {
      clearTimeout(room.countdownTimer);
      room.countdownTimer = null;
    }

    const now = Date.now();
    room.status = 'finished';
    room.countdownEndsAt = null;
    room.updatedAt = now;

    if (winnerSlot === 0 || winnerSlot === 1) {
      room.scores[winnerSlot] = (room.scores[winnerSlot] || 0) + 1;
    }

    const totalToSolve = room.puzzle?.emptyCount || 0;
    const durationMs = room.startedAt ? Math.max(0, now - room.startedAt) : 0;
    const canRematch =
      room.mode === 'solo' ||
      (room.players.length === 2 &&
        reason !== 'opponent_left' &&
        reason !== 'opponent_disconnected');

    const summary = room.players.map((p) => ({
      slot: p.slot,
      nickname: p.nickname,
      lives: p.lives,
      mistakes: p.mistakes,
      hintsUsed: p.hintsUsed,
      solvedCount: p.solvedCount,
      totalToSolve,
      progressPct: computeProgressPct(p.solvedCount, totalToSolve),
    }));

    const resultPayload = {
      type: 'match_over',
      code: room.code,
      mode: room.mode,
      difficulty: room.difficulty,
      round: room.round,
      winnerSlot,
      reason,
      scores: room.scores,
      durationMs,
      canRematch,
      solution: room.puzzle?.solution || null,
      summary,
    };

    room.lastResult = resultPayload;

    for (const p of room.players) {
      p.rematchReady = false;
      this.send(p.ws, resultPayload);
    }
    this.broadcastRoomState(room);
  }

  handleHello(ws, msg) {
    const session = this.ensureSession(ws, msg.token, msg.nickname);
    this.send(ws, {
      type: 'welcome',
      token: session.token,
      nickname: session.nickname,
      inRoom: session.roomCode || null,
    });

    if (!session.roomCode) return;
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      session.roomCode = null;
      return;
    }

    const player = room.players.find((p) => p.token === session.token);
    if (!player) {
      session.roomCode = null;
      return;
    }

    player.ws = ws;
    player.nickname = session.nickname;
    player.connected = true;
    player.reconnectDeadline = null;
    if (player.reconnectTimer) {
      clearTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
    }

    if (room.mode === 'pvp') {
      const opp = room.players.find((p) => p.slot !== player.slot);
      if (opp) {
        this.send(opp.ws, {
          type: 'opponent_connection',
          connected: true,
          deadlineAt: null,
        });
      }
    }

    this.broadcastRoomState(room);

    if ((room.status === 'playing' || room.status === 'finished') && room.puzzle) {
      this.send(ws, {
        type: 'match_sync',
        code: room.code,
        mode: room.mode,
        difficulty: room.difficulty,
        status: room.status,
        round: room.round,
        scores: room.scores,
        youSlot: player.slot,
        givens: room.puzzle.givens,
        board: player.board,
        notes: player.notes,
        lives: player.lives,
        mistakes: player.mistakes,
        hintsUsed: player.hintsUsed,
        solvedCount: player.solvedCount,
        totalToSolve: room.puzzle.emptyCount,
        progressPct: computeProgressPct(player.solvedCount, room.puzzle.emptyCount),
        startedAt: room.startedAt,
        serverNow: Date.now(),
        players: this.buildPlayersSummary(room),
        opponentProgress: this.buildOpponentProgress(room, player),
        lastResult: room.status === 'finished' ? room.lastResult : null,
      });
    }
  }

  handleCreateRoom(ws, msg) {
    const session = this.ensureSession(ws, msg.token, msg.nickname);
    this.removeFromQueue(session, true);
    this.leaveRoomBySession(session);

    const code = this.generateRoomCode();
    const difficulty = normalizeDifficulty(msg.difficulty);
    const player = this.createPlayerRecord(session, 0);

    const room = {
      code,
      mode: 'pvp',
      status: 'waiting',
      difficulty,
      scores: [0, 0],
      round: 0,
      puzzle: null,
      startedAt: null,
      countdownEndsAt: null,
      countdownTimer: null,
      lastResult: null,
      updatedAt: Date.now(),
      players: [player],
    };

    this.rooms.set(code, room);
    session.roomCode = code;
    this.broadcastRoomState(room);
  }

  handleJoinRoom(ws, msg) {
    const session = this.ensureSession(ws, msg.token, msg.nickname);
    const code = typeof msg.code === 'string' ? msg.code.trim().toUpperCase() : '';
    if (!code) {
      this.sendError(ws, 'INVALID_CODE', 'Invalid room code.');
      return;
    }

    const room = this.rooms.get(code);
    if (!room || room.mode !== 'pvp') {
      this.sendError(ws, 'ROOM_NOT_FOUND', 'Room not found.');
      return;
    }

    const existingPlayer = room.players.find((p) => p.token === session.token);
    if (existingPlayer) {
      this.handleHello(ws, { token: session.token, nickname: session.nickname });
      return;
    }

    if (room.players.length >= 2 || room.status !== 'waiting') {
      this.sendError(ws, 'ROOM_FULL', 'Room is already full or in progress.');
      return;
    }

    this.removeFromQueue(session, true);
    this.leaveRoomBySession(session);

    const joiner = this.createPlayerRecord(session, 1);
    room.players.push(joiner);
    session.roomCode = code;

    this.beginCountdown(room);
  }

  handleQuickMatch(ws, msg) {
    const session = this.ensureSession(ws, msg.token, msg.nickname);
    const difficulty = normalizeDifficulty(msg.difficulty);

    this.leaveRoomBySession(session);
    this.removeFromQueue(session, false);

    const waiting = this.queues.get(difficulty);
    if (waiting && waiting.token !== session.token && waiting.ws?.readyState === 1) {
      this.queues.delete(difficulty);
      const waitingSession = this.tokenSessions.get(waiting.token);
      if (waitingSession) {
        waitingSession.queueDifficulty = null;
        this.leaveRoomBySession(waitingSession);

        const code = this.generateRoomCode();
        const p0 = this.createPlayerRecord(waitingSession, 0);
        const p1 = this.createPlayerRecord(session, 1);

        const room = {
          code,
          mode: 'pvp',
          status: 'waiting',
          difficulty,
          scores: [0, 0],
          round: 0,
          puzzle: null,
          startedAt: null,
          countdownEndsAt: null,
          countdownTimer: null,
          lastResult: null,
          updatedAt: Date.now(),
          players: [p0, p1],
        };

        this.rooms.set(code, room);
        waitingSession.roomCode = code;
        session.roomCode = code;

        this.send(waitingSession.ws, { type: 'queue_state', queued: false, difficulty });
        this.send(session.ws, { type: 'queue_state', queued: false, difficulty });
        this.beginCountdown(room);
        return;
      }
    }

    session.queueDifficulty = difficulty;
    this.queues.set(difficulty, {
      token: session.token,
      nickname: session.nickname,
      ws,
      enqueuedAt: Date.now(),
    });
    this.send(ws, { type: 'queue_state', queued: true, difficulty });
  }

  handleCancelQueue(ws) {
    const token = this.wsToToken.get(ws);
    if (!token) return;
    const session = this.tokenSessions.get(token);
    if (!session) return;
    this.removeFromQueue(session, true);
  }

  handleStartSolo(ws, msg) {
    const session = this.ensureSession(ws, msg.token, msg.nickname);
    this.removeFromQueue(session, true);
    this.leaveRoomBySession(session);

    const code = this.generateRoomCode();
    const difficulty = normalizeDifficulty(msg.difficulty);
    const player = this.createPlayerRecord(session, 0);

    const room = {
      code,
      mode: 'solo',
      status: 'waiting',
      difficulty,
      scores: [0, 0],
      round: 0,
      puzzle: null,
      startedAt: null,
      countdownEndsAt: null,
      countdownTimer: null,
      lastResult: null,
      updatedAt: Date.now(),
      players: [player],
    };

    this.rooms.set(code, room);
    session.roomCode = code;
    this.startMatch(room);
  }

  getActiveContext(ws) {
    const token = this.wsToToken.get(ws);
    if (!token) return null;
    const session = this.tokenSessions.get(token);
    if (!session || !session.roomCode) return null;
    const room = this.rooms.get(session.roomCode);
    if (!room) return null;
    const player = room.players.find((p) => p.token === token);
    if (!player) return null;
    return { session, room, player };
  }

  handleSetDifficulty(ws, msg) {
    const ctx = this.getActiveContext(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.status !== 'waiting' && room.status !== 'finished') return;
    if (room.mode === 'pvp' && player.slot !== 0) {
      this.sendError(ws, 'HOST_ONLY', 'Only the room host can change difficulty.');
      return;
    }

    room.difficulty = normalizeDifficulty(msg.difficulty);
    for (const p of room.players) {
      p.rematchReady = false;
    }
    this.broadcastRoomState(room);
  }

  handlePlaceDigit(ws, msg) {
    const ctx = this.getActiveContext(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.status !== 'playing' || !room.puzzle) return;

    const cell = Number(msg.cell);
    const value = Number(msg.value);
    if (!Number.isInteger(cell) || cell < 0 || cell >= 81) return;
    if (!Number.isInteger(value) || value < 1 || value > 9) return;
    if (player.board[cell] !== 0 || player.lives <= 0) return;

    room.updatedAt = Date.now();
    const totalToSolve = room.puzzle.emptyCount;
    const expected = room.puzzle.solution[cell];

    if (value === expected) {
      player.board[cell] = value;
      player.notes[cell] = 0;
      const bit = 1 << value;
      for (const peer of PEERS[cell]) {
        player.notes[peer] &= ~bit;
      }
      player.solvedCount += 1;

      const progressPct = computeProgressPct(player.solvedCount, totalToSolve);
      this.send(ws, {
        type: 'move_result',
        cell,
        value,
        correct: true,
        lives: player.lives,
        mistakes: player.mistakes,
        solvedCount: player.solvedCount,
        totalToSolve,
        progressPct,
        notes: player.notes,
      });

      this.broadcastOpponentProgress(room, player);

      if (player.solvedCount >= totalToSolve) {
        player.finishedAt = Date.now();
        this.finishMatch(room, player.slot, 'completed');
      }
    } else {
      player.mistakes += 1;
      player.lives = Math.max(0, player.lives - 1);
      const progressPct = computeProgressPct(player.solvedCount, totalToSolve);

      this.send(ws, {
        type: 'move_result',
        cell,
        value,
        correct: false,
        lives: player.lives,
        mistakes: player.mistakes,
        solvedCount: player.solvedCount,
        totalToSolve,
        progressPct,
      });

      this.broadcastOpponentProgress(room, player);

      if (player.lives <= 0) {
        if (room.mode === 'pvp') {
          this.finishMatch(room, 1 - player.slot, 'opponent_eliminated');
        } else {
          this.finishMatch(room, null, 'eliminated');
        }
      }
    }
  }

  handleSyncNotes(ws, msg) {
    const ctx = this.getActiveContext(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.status !== 'playing') return;

    const cell = Number(msg.cell);
    const notesMask = Number(msg.notesMask);
    if (!Number.isInteger(cell) || cell < 0 || cell >= 81) return;
    if (!Number.isInteger(notesMask)) return;
    if (player.board[cell] !== 0) return;

    player.notes[cell] = notesMask & 0b1111111110;
    room.updatedAt = Date.now();
  }

  handleRequestHint(ws, msg) {
    const ctx = this.getActiveContext(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.status !== 'playing' || !room.puzzle) return;

    if (room.mode !== 'solo') {
      this.sendError(ws, 'HINTS_DISABLED_IN_PVP', 'Hints are disabled in 2-player matches.');
      return;
    }

    let targetCell = Number(msg.cell);
    if (!Number.isInteger(targetCell) || targetCell < 0 || targetCell >= 81 || player.board[targetCell] !== 0) {
      const empties = [];
      for (let i = 0; i < 81; i++) {
        if (player.board[i] === 0) empties.push(i);
      }
      if (empties.length === 0) return;
      targetCell = empties[Math.floor(Math.random() * empties.length)];
    }

    const value = room.puzzle.solution[targetCell];
    player.board[targetCell] = value;
    player.notes[targetCell] = 0;
    const bit = 1 << value;
    for (const peer of PEERS[targetCell]) {
      player.notes[peer] &= ~bit;
    }
    player.hintsUsed += 1;
    player.solvedCount += 1;
    room.updatedAt = Date.now();

    const totalToSolve = room.puzzle.emptyCount;
    const progressPct = computeProgressPct(player.solvedCount, totalToSolve);

    this.send(ws, {
      type: 'hint_result',
      cell: targetCell,
      value,
      hintsUsed: player.hintsUsed,
      solvedCount: player.solvedCount,
      totalToSolve,
      progressPct,
      notes: player.notes,
    });

    if (player.solvedCount >= totalToSolve) {
      player.finishedAt = Date.now();
      this.finishMatch(room, player.slot, 'completed');
    }
  }

  handleRematchVote(ws) {
    const ctx = this.getActiveContext(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    if (room.status !== 'finished') return;

    if (room.mode === 'solo') {
      this.startMatch(room);
      return;
    }

    if (room.players.length < 2) {
      this.sendError(ws, 'NO_OPPONENT', 'Waiting for another player to join.');
      return;
    }

    player.rematchReady = true;
    this.broadcastRoomState(room);

    if (room.players.every((p) => p.rematchReady && p.connected)) {
      this.beginCountdown(room);
    }
  }

  handleSendEmoji(ws, msg) {
    const ctx = this.getActiveContext(ws);
    if (!ctx) return;
    const { room, player } = ctx;
    const emoji = msg.emoji;
    if (typeof emoji !== 'string' || !ALLOWED_EMOJIS.has(emoji)) return;

    const now = Date.now();
    if (now - player.lastReactionAt < this.reactionCooldownMs) {
      return;
    }
    player.lastReactionAt = now;

    for (const p of room.players) {
      this.send(p.ws, {
        type: 'emoji_reaction',
        slot: player.slot,
        nickname: player.nickname,
        emoji,
      });
    }
  }

  handleLeaveRoom(ws) {
    const token = this.wsToToken.get(ws);
    if (!token) return;
    const session = this.tokenSessions.get(token);
    if (!session) return;
    this.removeFromQueue(session, true);
    this.leaveRoomBySession(session);
  }

  handleMessage(ws, rawData) {
    let msg;
    try {
      msg = JSON.parse(typeof rawData === 'string' ? rawData : rawData.toString('utf8'));
    } catch {
      this.sendError(ws, 'INVALID_JSON', 'Invalid JSON message.');
      return;
    }

    if (!msg || typeof msg.type !== 'string') {
      this.sendError(ws, 'INVALID_MESSAGE', 'Missing message type.');
      return;
    }

    switch (msg.type) {
      case 'hello':
        this.handleHello(ws, msg);
        break;
      case 'create_room':
        this.handleCreateRoom(ws, msg);
        break;
      case 'join_room':
        this.handleJoinRoom(ws, msg);
        break;
      case 'quick_match':
        this.handleQuickMatch(ws, msg);
        break;
      case 'cancel_queue':
        this.handleCancelQueue(ws);
        break;
      case 'start_solo':
        this.handleStartSolo(ws, msg);
        break;
      case 'set_difficulty':
        this.handleSetDifficulty(ws, msg);
        break;
      case 'place_digit':
        this.handlePlaceDigit(ws, msg);
        break;
      case 'sync_notes':
        this.handleSyncNotes(ws, msg);
        break;
      case 'request_hint':
        this.handleRequestHint(ws, msg);
        break;
      case 'rematch_vote':
        this.handleRematchVote(ws);
        break;
      case 'send_emoji':
        this.handleSendEmoji(ws, msg);
        break;
      case 'leave_room':
        this.handleLeaveRoom(ws);
        break;
      case 'ping':
        this.send(ws, { type: 'pong', serverNow: Date.now() });
        break;
      default:
        this.sendError(ws, 'UNKNOWN_TYPE', `Unknown message type: ${msg.type}`);
    }
  }

  handleDisconnect(ws) {
    const token = this.wsToToken.get(ws);
    this.wsToToken.delete(ws);
    if (!token) return;

    const session = this.tokenSessions.get(token);
    if (!session) return;
    if (session.ws === ws) {
      session.ws = null;
    }

    this.removeFromQueue(session, false);

    if (!session.roomCode) return;
    const room = this.rooms.get(session.roomCode);
    if (!room) {
      session.roomCode = null;
      return;
    }

    const player = room.players.find((p) => p.token === token);
    if (!player) return;

    player.ws = null;
    player.connected = false;
    player.reconnectDeadline = Date.now() + this.reconnectGraceMs;

    if (room.mode === 'pvp') {
      const opp = room.players.find((p) => p.slot !== player.slot);
      if (opp) {
        this.send(opp.ws, {
          type: 'opponent_connection',
          connected: false,
          deadlineAt: player.reconnectDeadline,
        });
      }
      this.broadcastRoomState(room);
    }

    if (player.reconnectTimer) {
      clearTimeout(player.reconnectTimer);
    }

    player.reconnectTimer = setTimeout(() => {
      player.reconnectTimer = null;
      if (!this.rooms.has(room.code) || player.connected) return;

      if (session.roomCode === room.code) {
        session.roomCode = null;
      }

      if (room.mode === 'solo' || room.players.length <= 1) {
        this.deleteRoom(room.code);
        return;
      }

      const opp = room.players.find((p) => p.token !== player.token);
      if (!opp) {
        this.deleteRoom(room.code);
        return;
      }

      if (room.status === 'playing' || room.status === 'countdown') {
        if (room.countdownTimer) {
          clearTimeout(room.countdownTimer);
          room.countdownTimer = null;
        }
        this.finishMatch(room, opp.slot, 'opponent_disconnected');
        room.players = [opp];
        return;
      }

      room.players = [opp];
      opp.slot = 0;
      opp.rematchReady = false;
      room.scores = [0, 0];
      room.status = 'waiting';
      room.countdownEndsAt = null;
      this.send(opp.ws, {
        type: 'opponent_left',
        nickname: player.nickname,
      });
      this.broadcastRoomState(room);
    }, this.reconnectGraceMs);
  }
}

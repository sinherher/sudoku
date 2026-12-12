import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createSudokuServer } from '../src/server.js';

class TestClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.queue = [];
    this.waiters = [];
    this.allMessages = [];
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.once('open', resolve);
      ws.once('error', reject);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        this.allMessages.push(msg);
        const idx = this.waiters.findIndex((w) => w.predicate(msg));
        if (idx >= 0) {
          const waiter = this.waiters.splice(idx, 1)[0];
          clearTimeout(waiter.timer);
          waiter.resolve(msg);
        } else {
          this.queue.push(msg);
        }
      });
    });
  }

  send(payload) {
    this.ws.send(JSON.stringify(payload));
  }

  waitFor(typeOrPredicate, timeoutMs = 4000) {
    const predicate =
      typeof typeOrPredicate === 'string'
        ? (msg) => msg.type === typeOrPredicate
        : typeOrPredicate;

    const queuedIdx = this.queue.findIndex(predicate);
    if (queuedIdx >= 0) {
      return Promise.resolve(this.queue.splice(queuedIdx, 1)[0]);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
      }, timeoutMs);
      const waiter = { predicate, resolve, timer };
      this.waiters.push(waiter);
    });
  }

  async close() {
    if (!this.ws) return;
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise((resolve) => {
      this.ws.once('close', resolve);
      this.ws.close();
    });
  }
}

describe('Multiplayer Sudoku Duel Server', () => {
  let server;
  let baseHttpUrl;
  let wsUrl;

  before(async () => {
    server = createSudokuServer({
      countdownMs: 120,
      reconnectGraceMs: 350,
      reactionCooldownMs: 50,
    });
    const addr = await server.listen(0, '127.0.0.1');
    baseHttpUrl = `http://127.0.0.1:${addr.port}`;
    wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  after(async () => {
    await server.close();
  });

  it('serves /api/health and static frontend HTML', async () => {
    const healthRes = await fetch(`${baseHttpUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);

    const htmlRes = await fetch(`${baseHttpUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('數獨對決'));
  });

  it('runs a full 2-player private room race, hides solution, syncs blind mask, tracks scores & rematch', async () => {
    const p1 = new TestClient(wsUrl);
    const p2 = new TestClient(wsUrl);
    await Promise.all([p1.connect(), p2.connect()]);

    try {
      p1.send({ type: 'hello', token: 'player1-token-aaaa', nickname: 'Alice' });
      p2.send({ type: 'hello', token: 'player2-token-bbbb', nickname: 'Bob' });
      await Promise.all([p1.waitFor('welcome'), p2.waitFor('welcome')]);

      p1.send({ type: 'create_room', difficulty: 'easy', nickname: 'Alice' });
      const created = await p1.waitFor('room_state');
      assert.equal(created.status, 'waiting');
      assert.equal(created.code.length, 4);

      p2.send({ type: 'join_room', code: created.code, nickname: 'Bob' });

      const [start1, start2] = await Promise.all([
        p1.waitFor('match_start'),
        p2.waitFor('match_start'),
      ]);

      assert.equal(start1.solution, undefined);
      assert.equal(start2.solution, undefined);
      assert.deepEqual(start1.givens, start2.givens);

      const room = server.gameManager.rooms.get(created.code);
      assert.ok(room);
      const solution = room.puzzle.solution;
      const emptyCells = [];
      for (let i = 0; i < 81; i++) {
        if (start1.givens[i] === 0) emptyCells.push(i);
      }

      // Verify PvP hints are rejected
      p1.send({ type: 'request_hint', cell: emptyCells[0] });
      const hintErr = await p1.waitFor('error');
      assert.equal(hintErr.code, 'HINTS_DISABLED_IN_PVP');

      // Set a peer note and verify server auto-clears it on correct placement
      const firstCell = emptyCells[0];
      const val = solution[firstCell];
      const peerCell = emptyCells.find(
        (c) =>
          c !== firstCell &&
          (Math.floor(c / 9) === Math.floor(firstCell / 9) ||
            c % 9 === firstCell % 9 ||
            (Math.floor(Math.floor(c / 9) / 3) === Math.floor(Math.floor(firstCell / 9) / 3) &&
              Math.floor((c % 9) / 3) === Math.floor((firstCell % 9) / 3)))
      );
      if (peerCell !== undefined) {
        p1.send({ type: 'sync_notes', cell: peerCell, notesMask: (1 << val) | (1 << ((val % 9) + 1)) });
      }

      p1.send({ type: 'place_digit', cell: firstCell, value: val });
      const [move1, oppProg2] = await Promise.all([
        p1.waitFor('move_result'),
        p2.waitFor('opponent_progress'),
      ]);

      assert.equal(move1.correct, true);
      assert.equal(move1.solvedCount, 1);
      if (peerCell !== undefined) {
        assert.equal(move1.notes[peerCell] & (1 << val), 0);
      }

      // Opponent only receives blind mask ('0', '1', '2') and no digit values
      assert.equal(oppProg2.filledMask.length, 81);
      assert.match(oppProg2.filledMask, /^[012]{81}$/);
      assert.equal(oppProg2.filledMask[firstCell], '2');
      assert.equal(oppProg2.solvedCount, 1);

      // Complete all remaining cells for p1
      for (let idx = 1; idx < emptyCells.length; idx++) {
        const c = emptyCells[idx];
        p1.send({ type: 'place_digit', cell: c, value: solution[c] });
      }

      const [over1, over2] = await Promise.all([
        p1.waitFor('match_over'),
        p2.waitFor('match_over'),
      ]);

      assert.equal(over1.reason, 'completed');
      assert.equal(over1.winnerSlot, 0);
      assert.deepEqual(over1.scores, [1, 0]);
      assert.equal(over2.winnerSlot, 0);
      assert.equal(over1.canRematch, true);

      // Verify solution was never exposed before match_over
      for (const msg of p1.allMessages) {
        if (msg.type !== 'match_over') {
          assert.equal('solution' in msg, false);
        }
      }

      // Both players vote for rematch -> starts Round 2
      p1.send({ type: 'rematch_vote' });
      p2.send({ type: 'rematch_vote' });

      const [round2Start1, round2Start2] = await Promise.all([
        p1.waitFor('match_start'),
        p2.waitFor('match_start'),
      ]);
      assert.equal(round2Start1.round, 2);
      assert.equal(round2Start2.round, 2);
      assert.deepEqual(round2Start1.scores, [1, 0]);
    } finally {
      await Promise.all([p1.close(), p2.close()]);
    }
  });

  it('eliminates a player on 3 mistakes and supports Solo practice hints', async () => {
    const p1 = new TestClient(wsUrl);
    const p2 = new TestClient(wsUrl);
    await Promise.all([p1.connect(), p2.connect()]);

    try {
      p1.send({ type: 'hello', token: 'elim-token-1111', nickname: 'Mistaker' });
      p2.send({ type: 'hello', token: 'elim-token-2222', nickname: 'Steady' });
      await Promise.all([p1.waitFor('welcome'), p2.waitFor('welcome')]);

      p1.send({ type: 'create_room', difficulty: 'medium', nickname: 'Mistaker' });
      const created = await p1.waitFor('room_state');
      p2.send({ type: 'join_room', code: created.code, nickname: 'Steady' });
      const start1 = await p1.waitFor('match_start');
      await p2.waitFor('match_start');

      const room = server.gameManager.rooms.get(created.code);
      const cell = start1.givens.findIndex((v) => v === 0);
      const wrongDigit = (room.puzzle.solution[cell] % 9) + 1;

      for (let lifeLeft = 2; lifeLeft >= 0; lifeLeft--) {
        p1.send({ type: 'place_digit', cell, value: wrongDigit });
        const res = await p1.waitFor('move_result');
        assert.equal(res.correct, false);
        assert.equal(res.lives, lifeLeft);
      }

      const [over1, over2] = await Promise.all([
        p1.waitFor('match_over'),
        p2.waitFor('match_over'),
      ]);
      assert.equal(over1.reason, 'opponent_eliminated');
      assert.equal(over1.winnerSlot, 1);
      assert.deepEqual(over2.scores, [0, 1]);

      // Now test Solo mode hints
      p1.send({ type: 'start_solo', difficulty: 'easy', nickname: 'Soloist' });
      const soloStart = await p1.waitFor('match_start');
      assert.equal(soloStart.mode, 'solo');
      const targetCell = soloStart.givens.findIndex((v) => v === 0);
      p1.send({ type: 'request_hint', cell: targetCell });
      const hintRes = await p1.waitFor('hint_result');
      assert.equal(hintRes.cell, targetCell);
      assert.equal(hintRes.hintsUsed, 1);
      assert.ok(hintRes.value >= 1 && hintRes.value <= 9);
    } finally {
      await Promise.all([p1.close(), p2.close()]);
    }
  });

  it('restores state on quick reconnect and awards forfeit after grace period expires', async () => {
    const p1 = new TestClient(wsUrl);
    const p2 = new TestClient(wsUrl);
    await Promise.all([p1.connect(), p2.connect()]);

    try {
      const p1Token = 'reconn-token-1111';
      p1.send({ type: 'hello', token: p1Token, nickname: 'Dropper' });
      p2.send({ type: 'hello', token: 'reconn-token-2222', nickname: 'Holder' });
      await Promise.all([p1.waitFor('welcome'), p2.waitFor('welcome')]);

      p1.send({ type: 'create_room', difficulty: 'easy', nickname: 'Dropper' });
      const created = await p1.waitFor('room_state');
      p2.send({ type: 'join_room', code: created.code, nickname: 'Holder' });
      const start1 = await p1.waitFor('match_start');
      await p2.waitFor('match_start');

      const room = server.gameManager.rooms.get(created.code);
      const cell = start1.givens.findIndex((v) => v === 0);
      const rightVal = room.puzzle.solution[cell];
      p1.send({ type: 'place_digit', cell, value: rightVal });
      await p1.waitFor('move_result');

      // Simulate brief disconnect & reconnect within grace window (350ms)
      await p1.close();
      const oppDrop = await p2.waitFor('opponent_connection');
      assert.equal(oppDrop.connected, false);

      const p1Rejoined = new TestClient(wsUrl);
      await p1Rejoined.connect();
      p1Rejoined.send({ type: 'hello', token: p1Token, nickname: 'Dropper' });
      const [sync, oppBack] = await Promise.all([
        p1Rejoined.waitFor('match_sync'),
        p2.waitFor('opponent_connection'),
      ]);
      assert.equal(sync.board[cell], rightVal);
      assert.equal(sync.solvedCount, 1);
      assert.equal(oppBack.connected, true);

      // Now disconnect permanently and wait past grace window -> p2 wins
      await p1Rejoined.close();
      const over2 = await p2.waitFor('match_over', 2000);
      assert.equal(over2.reason, 'opponent_disconnected');
      assert.equal(over2.winnerSlot, 1);
    } finally {
      await Promise.all([p1.close(), p2.close()]);
    }
  });

  it('pairs two players automatically via quick_match queue', async () => {
    const p1 = new TestClient(wsUrl);
    const p2 = new TestClient(wsUrl);
    await Promise.all([p1.connect(), p2.connect()]);

    try {
      p1.send({ type: 'hello', token: 'qm-token-1111', nickname: 'QueueOne' });
      p2.send({ type: 'hello', token: 'qm-token-2222', nickname: 'QueueTwo' });
      await Promise.all([p1.waitFor('welcome'), p2.waitFor('welcome')]);

      p1.send({ type: 'quick_match', difficulty: 'hard', nickname: 'QueueOne' });
      const qState = await p1.waitFor('queue_state');
      assert.equal(qState.queued, true);
      assert.equal(qState.difficulty, 'hard');

      p2.send({ type: 'quick_match', difficulty: 'hard', nickname: 'QueueTwo' });
      const [s1, s2] = await Promise.all([
        p1.waitFor('match_start'),
        p2.waitFor('match_start'),
      ]);
      assert.equal(s1.code, s2.code);
      assert.equal(s1.difficulty, 'hard');
      assert.deepEqual(s1.givens, s2.givens);
    } finally {
      await Promise.all([p1.close(), p2.close()]);
    }
  });
});

describe('Subfolder Hosting (BASE_PATH=/sudoku)', () => {
  let subServer;
  let baseUrl;
  let subWsUrl;

  before(async () => {
    subServer = createSudokuServer({
      basePath: '/sudoku',
      countdownMs: 100,
    });
    const addr = await subServer.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${addr.port}`;
    subWsUrl = `ws://127.0.0.1:${addr.port}/sudoku/ws`;
  });

  after(async () => {
    await subServer.close();
  });

  it('redirects /sudoku to /sudoku/, serves assets under /sudoku/, returns 404 elsewhere, and upgrades /sudoku/ws', async () => {
    const redir = await fetch(`${baseUrl}/sudoku?room=AB12`, { redirect: 'manual' });
    assert.equal(redir.status, 308);
    assert.equal(redir.headers.get('location'), '/sudoku/?room=AB12');

    const htmlRes = await fetch(`${baseUrl}/sudoku/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('./js/app.js'));
    assert.ok(html.includes('./css/index.css'));

    const healthRes = await fetch(`${baseUrl}/sudoku/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.basePath, '/sudoku');

    const otherRes = await fetch(`${baseUrl}/other`);
    assert.equal(otherRes.status, 404);

    const client = new TestClient(subWsUrl);
    await client.connect();
    try {
      client.send({ type: 'hello', token: 'sub-token-1111', nickname: 'SubPlayer' });
      const welcome = await client.waitFor('welcome');
      assert.equal(welcome.nickname, 'SubPlayer');
    } finally {
      await client.close();
    }
  });
});


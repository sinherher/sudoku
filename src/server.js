import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { GameManager } from './game-manager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function normalizeBasePath(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let p = raw.trim();
  if (!p || p === '/') return '';
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/+$/, '');
  return p === '/' ? '' : p;
}

export function createSudokuServer(options = {}) {
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const basePath = normalizeBasePath(options.basePath ?? process.env.BASE_PATH ?? '');
  const gameManager = new GameManager(options);

  const httpServer = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'same-origin');

      const healthPath = basePath ? `${basePath}/api/health` : '/api/health';
      if (
        req.method === 'GET' &&
        (reqUrl.pathname === '/api/health' || reqUrl.pathname === healthPath)
      ) {
        const stats = gameManager.getStats();
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            ok: true,
            basePath: basePath || '/',
            activeRooms: stats.activeRooms,
            queuedPlayers: stats.queuedPlayers,
            uptime: Math.round(process.uptime()),
          })
        );
        return;
      }

      if (req.method === 'GET' && reqUrl.pathname === '/api/caddy-ask') {
        const domain = (reqUrl.searchParams.get('domain') || '').toLowerCase();
        const allowed = domain === 'etender-h.toniclab.ai';
        res.writeHead(allowed ? 200 : 403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(allowed ? 'ok' : 'denied');
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      let subPathname = reqUrl.pathname;
      if (basePath) {
        if (subPathname === basePath) {
          res.writeHead(308, { Location: `${basePath}/${reqUrl.search}` });
          res.end();
          return;
        }
        if (!subPathname.startsWith(basePath + '/')) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }
        subPathname = subPathname.slice(basePath.length);
      }

      let relPath = decodeURIComponent(subPathname);
      if (relPath === '/') relPath = '/index.html';

      const targetPath = path.resolve(publicDir, '.' + relPath);
      if (targetPath !== publicDir && !targetPath.startsWith(publicDir + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      let stat;
      try {
        stat = await fs.stat(targetPath);
      } catch {
        stat = null;
      }

      const filePath = stat && stat.isFile() ? targetPath : path.join(publicDir, 'index.html');
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const body = await fs.readFile(filePath);

      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache',
      });
      if (req.method === 'HEAD') {
        res.end();
      } else {
        res.end(body);
      }
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Internal Server Error' }));
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  const allowedWsPaths = basePath ? new Set([`${basePath}/ws`, '/ws']) : new Set(['/ws']);

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`).pathname;
    } catch {
      socket.destroy();
      return;
    }

    if (!allowedWsPaths.has(pathname)) {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, options.heartbeatMs ?? 25_000);

  if (typeof heartbeatInterval.unref === 'function') {
    heartbeatInterval.unref();
  }

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data) => {
      gameManager.handleMessage(ws, data);
    });

    ws.on('close', () => {
      gameManager.handleDisconnect(ws);
    });

    ws.on('error', () => {
      gameManager.handleDisconnect(ws);
    });
  });

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
  });

  return {
    httpServer,
    wss,
    gameManager,
    listen(port = 3000, host = '0.0.0.0') {
      return new Promise((resolve) => {
        httpServer.listen(port, host, () => resolve(httpServer.address()));
      });
    },
    async close() {
      clearInterval(heartbeatInterval);
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      gameManager.destroy();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '0.0.0.0';
  const server = createSudokuServer();
  server.listen(port, host).then((addr) => {
    const shownHost = typeof addr === 'object' && addr ? `${addr.address}:${addr.port}` : String(port);
    const bp = normalizeBasePath(process.env.BASE_PATH || '');
    console.log(`Sudoku Duel server listening on http://${shownHost}${bp || '/'}`);
  });

  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

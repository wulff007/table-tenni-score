import http from 'node:http';
import { createReadStream, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { RoomStore } from './store.mjs';

const publicFiles = new Set([
  'index.html', 'app.mjs', 'style.css', 'score.mjs', 'match-actions.mjs',
  'room-client.mjs', 'room-ui.mjs', 'room-scanner.mjs', 'vendor/jsqr.mjs', 'room-config.mjs', 'sw.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'fonts/manrope.ttf', 'vendor/qrcode.mjs',
]);
const mime = {
  html: 'text/html; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json', png: 'image/png', ttf: 'font/ttf',
};
const root = fileURLToPath(new URL('../', import.meta.url));

export function createService({ database, origins }) {
  const store = new RoomStore(database);
  const allowed = new Set(origins);
  const buckets = new Map();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 65536, perMessageDeflate: false });
  const roomSockets = new Map();

  function limited(key, maximum, interval) {
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || bucket.until <= now) {
      if (buckets.size > 2000) return true;
      bucket = { count: 0, until: now + interval };
      buckets.set(key, bucket);
    }
    return ++bucket.count > maximum;
  }

  function json(response, status, payload, origin) {
    response.writeHead(status, {
      'Content-Type': 'application/json', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(origin && allowed.has(origin) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {}),
    });
    response.end(JSON.stringify(payload));
  }

  const server = http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path.startsWith('/api/') && origin && !allowed.has(origin)) {
      json(response, 403, { error: 'ORIGIN_DENIED' });
      return;
    }
    if (request.method === 'OPTIONS' && path === '/api/rooms') {
      response.writeHead(204, {
        'Access-Control-Allow-Origin': origin || '',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin',
      });
      response.end();
      return;
    }
    if (request.method === 'GET' && path === '/api/health') {
      json(response, 200, { status: 'ok' }, origin);
      return;
    }
    if (request.method === 'POST' && path === '/api/rooms') {
      // Caddy supplies this header. The container port is bound to loopback.
      const address = request.headers['x-forwarded-for']?.split(',').at(-1).trim() || request.socket.remoteAddress;
      if (!origin || !allowed.has(origin)) return json(response, 403, { error: 'ORIGIN_DENIED' });
      if (limited('create:' + address, 20, 60 * 60 * 1000)) return json(response, 429, { error: 'RATE_LIMIT' }, origin);
      if (!request.headers['content-type']?.startsWith('application/json')) return json(response, 415, { error: 'JSON_REQUIRED' }, origin);
      try {
        let body = '';
        for await (const chunk of request) {
          body += chunk;
          if (Buffer.byteLength(body) > 65536) {
            json(response, 413, { error: 'TOO_LARGE' }, origin);
            return;
          }
        }
        const created = store.create(JSON.parse(body).match);
        json(response, 201, created, origin);
      } catch (error) {
        const status = error.message === 'CAPACITY' ? 503 : error.message === 'INVALID_MATCH' || error instanceof SyntaxError ? 400 : 503;
        json(response, status, { error: status === 400 ? 'INVALID_MATCH' : 'UNAVAILABLE' }, origin);
      }
      return;
    }
    if (request.method !== 'GET' || !publicFiles.has(path === '/' ? 'index.html' : path.slice(1))) {
      json(response, 404, { error: 'NOT_FOUND' });
      return;
    }
    const file = path === '/' ? 'index.html' : path.slice(1);
    response.writeHead(200, {
      'Content-Type': mime[file.split('.').at(-1)] || 'application/octet-stream',
      'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    const content = createReadStream(resolve(root, file));
    content.on('error', () => response.destroy());
    content.pipe(response);
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;

  function send(socket, payload) {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 262144) { socket.terminate(); return; }
    socket.send(JSON.stringify(payload));
  }

  server.on('upgrade', (request, socket, head) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    if (path !== '/api/socket' || !allowed.has(request.headers.origin) || wss.clients.size >= 100 ||
      limited('connect:' + request.socket.remoteAddress, 120, 60000)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client));
  });

  wss.on('connection', (socket) => {
    socket.alive = true;
    let roomId;
    let count = 0;
    let windowStart = Date.now();
    const authentication = setTimeout(() => socket.close(1008, 'Authentication required'), 5000);
    socket.on('pong', () => { socket.alive = true; });
    socket.on('error', () => {});
    socket.on('message', (data, binary) => {
      try {
        if (binary) return socket.close(1008, 'JSON required');
        const packet = JSON.parse(data.toString());
        if (!roomId) {
          if (packet.type !== 'join') return socket.close(1008, 'Authentication required');
          const state = store.authenticate(packet.id, packet.token);
          if (!state) {
            send(socket, { type: 'error', error: 'ROOM_NOT_FOUND' });
            return socket.close(1008, 'Room unavailable');
          }
          clearTimeout(authentication);
          roomId = packet.id;
          const sockets = roomSockets.get(roomId) || new Set();
          if (sockets.size >= 12) return socket.close(1008, 'Room full');
          sockets.add(socket);
          roomSockets.set(roomId, sockets);
          send(socket, { type: 'state', snapshot: state });
          return;
        }
        if (Date.now() - windowStart >= 1000) { count = 0; windowStart = Date.now(); }
        if (++count > 30) return socket.close(1008, 'Too many commands');
        if (packet.type === 'ping') {
          const snapshot = store.get(roomId);
          if (!snapshot) {
            send(socket, { type: 'error', error: 'ROOM_EXPIRED' });
            return socket.close(1008, 'Room expired');
          }
          return send(socket, { type: 'state', snapshot });
        }
        if (packet.type !== 'command') return socket.close(1008, 'Unknown command');
        const result = store.command(roomId, packet);
        if (result.error) return send(socket, { type: 'error', error: result.error });
        for (const participant of roomSockets.get(roomId) || []) {
          send(participant, {
            type: 'state', snapshot: result.snapshot,
            ack: participant === socket ? result.ack : undefined,
            rejected: participant === socket ? result.rejected : undefined,
          });
        }
      } catch {
        send(socket, { type: 'error', error: 'UNAVAILABLE' });
        socket.close(1011, 'Retry connection');
      }
    });
    socket.on('close', () => {
      clearTimeout(authentication);
      const sockets = roomSockets.get(roomId);
      sockets?.delete(socket);
      if (sockets?.size === 0) roomSockets.delete(roomId);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.alive) { socket.terminate(); continue; }
      socket.alive = false;
      socket.ping();
    }
    for (const [key, bucket] of buckets) if (bucket.until < Date.now()) buckets.delete(key);
  }, 15000);
  const cleanup = setInterval(() => {
    try { store.cleanup(); } catch { console.error('Room cleanup failed'); }
  }, 600000);
  heartbeat.unref();
  cleanup.unref();

  return {
    server, store,
    async close() {
      clearInterval(heartbeat);
      clearInterval(cleanup);
      for (const socket of wss.clients) socket.terminate();
      await new Promise((done) => wss.close(done));
      await new Promise((done) => server.close(done));
      store.close();
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const database = process.env.DATABASE_PATH || '/data/rooms.sqlite';
  mkdirSync(dirname(database), { recursive: true });
  const origins = (process.env.ALLOWED_ORIGINS || 'https://tt.mattik.app,https://wulff007.github.io').split(',');
  const service = createService({ database, origins });
  service.server.listen(Number(process.env.PORT || 3017), '0.0.0.0', () => console.info('Table tennis rooms ready'));
  let closing = false;
  const stop = async () => { if (closing) return; closing = true; await service.close(); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

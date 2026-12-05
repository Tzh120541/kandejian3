#!/usr/bin/env node
'use strict';
/**
 * 「看得见」屏幕共享 + 语音  —— 单文件零依赖服务器
 *
 *   node server.js --port 8787
 *
 * 职责：
 *   1. 托管 web/ 下的三个页面（首页、老人端、子女端）
 *   2. WebSocket 信令 + 屏幕帧/语音包转发（房间模式，6 位数字房间号）
 *
 * 协议：
 *   文本帧  JSON 控制消息
 *   二进制帧 第 1 字节为类型：0x01 = JPEG 屏幕帧，0x02 = PCM16LE/16kHz 单声道语音
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { accept } = require('./ws');

// ---------------------------------------------------------------- 配置
const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}

const PORT = parseInt(arg('port', process.env.PORT || '8787'), 10);
const HOST = arg('host', '0.0.0.0');
const CERT = arg('cert', process.env.TLS_CERT || '');
const KEY = arg('key', process.env.TLS_KEY || '');
const WEB_ROOT = path.resolve(__dirname, '..', 'web');
const APK_PATH = path.resolve(__dirname, '..', 'dist', 'kandejian.apk');
const ROOM_HOLD_MS = 90 * 1000; // 老人端断线后，房间为其保留 90 秒
const MAX_CHILDREN = 4;
const MAX_BINARY = 3 * 1024 * 1024;
const ONLINE_TIMEOUT = 70 * 1000;

// ---------------------------------------------------------------- 房间
/** code -> { code, old, children:Set, timer, createdAt, stats } */
const rooms = new Map();

const now = () => Date.now();

function newCode() {
  for (let i = 0; i < 50; i++) {
    const code = String(100000 + crypto.randomInt(900000));
    if (!rooms.has(code)) return code;
  }
  throw new Error('room code exhausted');
}

function roomInfo(room) {
  return {
    code: room.code,
    online: !!room.old,
    viewers: room.children.size,
    createdAt: room.createdAt,
  };
}

function send(conn, msg) {
  if (conn && !conn.ws.closed) conn.ws.sendJSON(msg);
}

function broadcastChildren(room, msg) {
  for (const c of room.children) send(c, msg);
}

function cleanupRoom(code) {
  const room = rooms.get(code);
  if (!room) return;
  if (room.timer) clearTimeout(room.timer);
  rooms.delete(code);
  broadcastChildren(room, { t: 'closed', reason: 'room-expired' });
  for (const c of room.children) c.ws.close(4000, 'closed');
  console.log(`[room ${code}] 已关闭`);
}

// ---------------------------------------------------------------- 连接管理
const ipHits = new Map(); // ip -> { count, resetAt }

function allowConnect(ip) {
  const t = now();
  let h = ipHits.get(ip);
  if (!h || h.resetAt < t) {
    h = { count: 0, resetAt: t + 60 * 1000 };
    ipHits.set(ip, h);
  }
  h.count++;
  return h.count <= 60;
}

function handleConnection(ws, req, url) {
  const ip = (req.socket.remoteAddress || '?').replace('::ffff:', '');
  if (!allowConnect(ip)) {
    ws.sendJSON({ t: 'error', code: 'rate-limit' });
    ws.close(4029, 'rate limit');
    return;
  }

  const role = url.searchParams.get('role');
  let code = (url.searchParams.get('code') || '').trim();

  if (role !== 'old' && role !== 'child') {
    ws.sendJSON({ t: 'error', code: 'bad-role' });
    ws.close(4000, 'bad role');
    return;
  }

  const conn = { ws, role, code: '', ip, joinedAt: now() };

  if (role === 'old') {
    // 同一个房间号再次连入：视为老人端重连（旧连接可能还没被系统判定掉线）
    let room = code ? rooms.get(code) : null;
    if (!room) {
      if (code && rooms.has(code)) {
        ws.sendJSON({ t: 'error', code: 'in-use' });
        ws.close(4001, 'in use');
        return;
      }
      code = newCode();
      room = {
        code,
        old: null,
        children: new Set(),
        timer: null,
        createdAt: now(),
        stats: { frames: 0, bytes: 0, lastFrameAt: 0 },
      };
      rooms.set(code, room);
      console.log(`[room ${code}] 已创建 (${ip})`);
    } else if (room.old) {
      console.log(`[room ${code}] 老人端重连，替换旧连接`);
      room.old.ws.close(4006, 'replaced');
      room.old = null;
    }
    if (room.timer) {
      clearTimeout(room.timer);
      room.timer = null;
    }
    room.old = conn;
    conn.code = code;
    send(conn, { t: 'welcome', role: 'old', code, viewers: room.children.size });
    broadcastChildren(room, { t: 'peer-back', viewers: 1 });
    console.log(`[room ${code}] 老人端已连接 (${ip})`);
  } else {
    const room = code ? rooms.get(code) : null;
    if (!room) {
      ws.sendJSON({ t: 'error', code: 'no-room' });
      ws.close(4004, 'no room');
      return;
    }
    if (room.children.size >= MAX_CHILDREN) {
      ws.sendJSON({ t: 'error', code: 'full' });
      ws.close(4005, 'room full');
      return;
    }
    room.children.add(conn);
    conn.code = room.code;
    if (room.old) room.timer && clearTimeout(room.timer);
    send(conn, {
      t: 'welcome',
      role: 'child',
      code: room.code,
      peerAway: !room.old,
      viewers: room.children.size,
    });
    send(room.old, { t: 'peer-joined', viewers: room.children.size });
    console.log(`[room ${room.code}] 子女端已连接 (${ip})，共 ${room.children.size} 人`);
  }

  ws.on('text', (text) => {
    let msg;
    try { msg = JSON.parse(text); } catch (_) { return; }
    if (!msg || typeof msg.t !== 'string') return;
    const room = rooms.get(conn.code);
    if (!room) return;
    switch (msg.t) {
      case 'ping':
        send(conn, { t: 'pong', ts: msg.ts });
        break;
      case 'bye':
        conn.bye = true;
        ws.close(1000, 'bye');
        break;
      case 'stats':
        if (conn.role === 'old') {
          room.stats.frames = msg.frames | 0;
          room.stats.bytes = msg.bytes | 0;
          room.stats.lastFrameAt = now();
        }
        break;
      default:
        break;
    }
  });

  ws.on('binary', (buf) => {
    if (!buf.length) return;
    const room = rooms.get(conn.code);
    if (!room) return;
    const type = buf[0];
    if (buf.length > MAX_BINARY) return;

    if (conn.role === 'old') {
      if (type !== 0x01 && type !== 0x02) return;
      if (type === 0x01) {
        room.stats.frames++;
        room.stats.bytes += buf.length;
        room.stats.lastFrameAt = now();
      }
      for (const c of room.children) {
        if (c.ws.bufferedAmount > 2.5 * 1024 * 1024) continue; // 网络慢就不排队
        c.ws.sendBinary(buf);
      }
    } else {
      if (type !== 0x02) return; // 子女端只能发语音
      if (room.old && room.old.ws.bufferedAmount < 1.5 * 1024 * 1024) {
        room.old.ws.sendBinary(buf);
      }
    }
  });

  ws.on('close', () => {
    const room = rooms.get(conn.code);
    if (!room) return;
    if (conn.role === 'old') {
      if (room.old === conn) {
        room.old = null;
        if (conn.bye) {
          // 老人主动结束共享：整个房间立即结束
          console.log(`[room ${room.code}] 老人端主动结束`);
          cleanupRoom(room.code);
          return;
        }
        broadcastChildren(room, { t: 'peer-away' });
        console.log(`[room ${room.code}] 老人端断开，等待重连…`);
        room.timer = setTimeout(() => cleanupRoom(room.code), ROOM_HOLD_MS);
        room.timer.unref && room.timer.unref();
      }
    } else {
      room.children.delete(conn);
      if (room.old) send(room.old, { t: 'peer-left', viewers: room.children.size });
      console.log(`[room ${room.code}] 子女端断开，剩 ${room.children.size} 人`);
    }
  });
}

// ---------------------------------------------------------------- 静态文件
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.apk': 'application/vnd.android.package-archive',
  '.txt': 'text/plain; charset=utf-8',
};

function sendFile(req, res, file, cache) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('没有找到这个页面');
      return;
    }
    const etag = '"' + st.size.toString(16) + '-' + st.mtimeMs.toString(36) + '"';
    const headers = {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': cache ? 'public, max-age=3600' : 'no-cache',
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'display-capture=(self), microphone=(self), camera=()',
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, Object.assign(headers, { 'Content-Length': st.size }));
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  if (rel === '/download/app.apk') {
    sendFile(req, res, APK_PATH, false);
    return;
  }
  const file = path.join(WEB_ROOT, path.normalize(rel));
  if (!file.startsWith(WEB_ROOT + path.sep) && file !== WEB_ROOT) {
    res.writeHead(403).end('forbidden');
    return;
  }
  if (pathname === '/' || pathname.endsWith('.html')) sendFile(req, res, file, false);
  else sendFile(req, res, file, true);
}

// ---------------------------------------------------------------- HTTP
const handler = (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, uptime: Math.round(process.uptime()), rooms: rooms.size }));
    return;
  }

  if (p.startsWith('/api/room/')) {
    const code = p.slice('/api/room/'.length);
    const room = rooms.get(code);
    res.writeHead(room ? 200 : 404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(room ? { ok: true, ...roomInfo(room) } : { ok: false, code: 'no-room' }));
    return;
  }

  if (p === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end('method not allowed');
    return;
  }
  serveStatic(req, res, p);
};

const server =
  CERT && KEY
    ? https.createServer({ cert: fs.readFileSync(CERT), key: fs.readFileSync(KEY) }, handler)
    : http.createServer(handler);

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') {
    socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
    return;
  }
  const ws = accept(req, socket, head);
  if (ws) handleConnection(ws, req, url);
});

// 心跳
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.old) {
      const c = room.old;
      if (now() - c.ws.lastSeen > ONLINE_TIMEOUT) {
        c.ws.close(4002, 'timeout');
      } else {
        c.ws.ping();
      }
    }
    for (const c of room.children) {
      if (now() - c.ws.lastSeen > ONLINE_TIMEOUT) c.ws.close(4002, 'timeout');
      else c.ws.ping();
    }
  }
}, 25000).unref();

server.listen(PORT, HOST, () => {
  const lan = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of list || []) {
      if (it.family === 'IPv4' && !it.internal) lan.push(it.address);
    }
  }
  console.log('');
  console.log('  「看得见」服务已启动');
  console.log(`  本机:   ${CERT ? 'https' : 'http'}://localhost:${PORT}`);
  for (const ip of lan) console.log(`  局域网: ${CERT ? 'https' : 'http'}://${ip}:${PORT}`);
  console.log('');
});

process.on('SIGINT', () => {
  console.log('\n正在关闭…');
  for (const code of rooms.keys()) cleanupRoom(code);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
});

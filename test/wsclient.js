'use strict';
/** 测试用最小 WebSocket 客户端（浏览器同款掩码规则） */
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');

class WSClient extends EventEmitter {
  constructor(urlString) {
    super();
    this.url = new URL(urlString);
    this.buf = Buffer.alloc(0);
    this.open = false;
    this.socket = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const key = crypto.randomBytes(16).toString('base64');
      const req = http.request({
        host: this.url.hostname,
        port: this.url.port,
        path: this.url.pathname + this.url.search,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Key': key,
          'Sec-WebSocket-Version': '13',
        },
      });
      req.on('upgrade', (res, socket, head) => {
        if (res.headers['sec-websocket-accept'] !== expectedAccept(key)) {
          reject(new Error('bad accept'));
          return;
        }
        this.socket = socket;
        this.open = true;
        socket.on('data', (d) => this._onData(d));
        socket.on('close', () => { this.open = false; this.emit('close'); });
        socket.on('error', (e) => { if (this.listenerCount('error')) this.emit('error', e); });
        if (head && head.length) this._onData(head);
        resolve();
      });
      req.on('error', reject);
      req.end();
    });
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const b = this.buf;
      if (b.length < 2) return;
      const opcode = b[0] & 0x0f;
      let len = b[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (b.length < 4) return; len = b.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (b.length < 10) return; len = Number(b.readBigUInt64BE(2)); off = 10; }
      if (b.length < off + len) return;
      const payload = Buffer.from(b.subarray(off, off + len));
      this.buf = b.subarray(off + len);
      if (opcode === 0x1) this.emit('text', payload.toString('utf8'));
      else if (opcode === 0x2) this.emit('binary', payload);
      else if (opcode === 0x8) { this.open = false; this.emit('close'); try { this.socket.end(); } catch (_) {} return; }
      else if (opcode === 0x9) this._send(0xa, payload);
    }
  }

  _send(opcode, payload) {
    if (!this.socket || this.socket.destroyed) return;
    const mask = crypto.randomBytes(4);
    let header;
    if (payload.length < 126) header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
    else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
    this.socket.write(Buffer.concat([header, mask, masked]));
  }

  sendJSON(obj) { this._send(0x1, Buffer.from(JSON.stringify(obj))); }
  sendBinary(buf) { this._send(0x2, buf); }

  close() {
    try { this._send(0x8, Buffer.alloc(0)); } catch (_) {}
    setTimeout(() => { try { this.socket.destroy(); } catch (_) {} }, 20);
  }
}

function expectedAccept(key) {
  return crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}

module.exports = { WSClient };

/** 等待某事件（带超时），返回 Promise */
function once(emitter, event, timeout = 3000, filter) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      emitter.off(event, handler);
      reject(new Error(`timeout waiting ${event}`));
    }, timeout);
    function handler(...args) {
      if (filter && !filter(...args)) return;
      clearTimeout(timer);
      emitter.off(event, handler);
      resolve(args);
    }
    emitter.on(event, handler);
  });
}
module.exports.once = once;

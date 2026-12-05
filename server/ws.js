'use strict';
/**
 * 极简 WebSocket 服务端实现（RFC 6455 子集，零依赖）。
 * 支持：文本/二进制帧、分片重组、ping/pong、关闭握手。
 */

const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 4 * 1024 * 1024; // 单条消息上限 4MB

class WSConnection extends EventEmitter {
  constructor(socket, head) {
    super();
    this.socket = socket;
    this.buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
    this.closed = false;
    this.fragments = null;
    this.fragmentOpcode = 0;
    this.lastSeen = Date.now();

    socket.on('data', (chunk) => this._feed(chunk));
    socket.on('end', () => { this._onClose(); try { socket.end(); } catch (_) {} });
    socket.on('close', () => this._onClose());
    socket.on('error', () => this._onClose());
    socket.setNoDelay(true);

    if (this.buf.length) this._parse();
  }

  get bufferedAmount() {
    return this.socket.writableLength || 0;
  }

  _feed(chunk) {
    this.lastSeen = Date.now();
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    this._parse();
  }

  _parse() {
    while (!this.closed) {
      const b = this.buf;
      if (b.length < 2) return;

      const fin = (b[0] & 0x80) !== 0;
      const opcode = b[0] & 0x0f;
      const masked = (b[1] & 0x80) !== 0;
      let len = b[1] & 0x7f;
      let off = 2;

      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        const big = b.readBigUInt64BE(2);
        if (big > BigInt(MAX_MESSAGE)) return this._fail(1009, 'message too big');
        len = Number(big);
        off = 10;
      }

      if (len > MAX_MESSAGE) return this._fail(1009, 'message too big');

      const maskLen = masked ? 4 : 0;
      if (b.length < off + maskLen + len) return;

      let payload = b.subarray(off + maskLen, off + maskLen + len);
      if (masked) {
        const mask = b.subarray(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      } else {
        payload = Buffer.from(payload);
      }
      this.buf = b.subarray(off + maskLen + len);

      switch (opcode) {
        case 0x0: // continuation
          if (!this.fragments) return this._fail(1002, 'unexpected continuation');
          this.fragments.push(payload);
          if (this._fragmentSize() > MAX_MESSAGE) return this._fail(1009, 'message too big');
          if (fin) {
            const full = Buffer.concat(this.fragments);
            const op = this.fragmentOpcode;
            this.fragments = null;
            this._dispatch(op, full);
          }
          break;
        case 0x1: // text
        case 0x2: // binary
          if (!fin) {
            this.fragments = [payload];
            this.fragmentOpcode = opcode;
          } else {
            this._dispatch(opcode, payload);
          }
          break;
        case 0x8: // close
          this._sendClose(1000);
          this._onClose();
          return;
        case 0x9: // ping
          this._write(0xa, payload);
          break;
        case 0xa: // pong
          break;
        default:
          return this._fail(1002, 'bad opcode');
      }
    }
  }

  _fragmentSize() {
    if (!this.fragments) return 0;
    return this.fragments.reduce((n, b) => n + b.length, 0);
  }

  _dispatch(opcode, payload) {
    if (opcode === 0x1) {
      this.emit('text', payload.toString('utf8'));
    } else {
      this.emit('binary', payload);
    }
  }

  sendJSON(obj) {
    this._write(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
    return !this.closed;
  }

  sendBinary(buf) {
    this._write(0x2, buf);
    return !this.closed;
  }

  ping() {
    this._write(0x9, Buffer.alloc(0));
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code, 0);
    body.write(reason, 2);
    this._sendClose(code, body);
    this.closed = true;
    setTimeout(() => {
      try { this.socket.end(); } catch (_) {}
    }, 30);
  }

  _sendClose(code, body) {
    if (this.closed) return;
    try {
      this._write(0x8, body || Buffer.from([(code >> 8) & 0xff, code & 0xff]));
    } catch (_) {}
  }

  _fail(code, reason) {
    this.close(code, reason);
  }

  _write(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch (_) {
      this._onClose();
    }
  }

  _onClose() {
    if (this._closedEmitted) return;
    this._closedEmitted = true;
    this.closed = true;
    try { this.socket.destroy(); } catch (_) {}
    this.emit('close');
  }
}

/**
 * 处理 HTTP Upgrade 请求，成功返回 WSConnection。
 */
function accept(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (!key || req.headers.upgrade !== 'websocket') {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    return null;
  }
  const acceptKey = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + acceptKey + '\r\n\r\n'
  );
  return new WSConnection(socket, head);
}

module.exports = { accept };

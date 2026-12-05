/* 「看得见」公共逻辑：连接管理 + 语音采集/播放 + 小工具 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(msg, ms = 2600) {
  let t = document.querySelector('.toast');
  if (!t) {
    t = document.createElement('div');
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => t.classList.add('hidden'), ms);
}

export function screenShareSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
}

export function micSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

export function isSecure() {
  return window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
}

/* ------------------------------------------------------------------ 连接 */

export class Link {
  /**
   * @param {object} opts
   * @param {'old'|'child'} opts.role
   * @param {string} [opts.code]
   * @param {(msg:any)=>void} opts.onText
   * @param {(buf:ArrayBuffer)=>void} opts.onBinary
   * @param {()=>void} [opts.onOpen]
   * @param {(code:number, reason:string)=>void} [opts.onClose]
   * @param {(state:'connecting'|'open'|'closed'|'reconnecting')=>void} [opts.onState]
   */
  constructor(opts) {
    this.opts = opts;
    this.role = opts.role;
    this.code = opts.code || '';
    this.ws = null;
    this.closedByUs = false;
    this.attempts = 0;
    this.reconnectTimer = null;
    this.connect();
  }

  connect() {
    clearTimeout(this.reconnectTimer);
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    let url = `${proto}://${location.host}/ws?role=${this.role}`;
    if (this.code) url += `&code=${encodeURIComponent(this.code)}`;
    this.opts.onState && this.opts.onState(this.attempts ? 'reconnecting' : 'connecting');

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) {
      this._retry();
      return;
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      this.attempts = 0;
      this.opts.onState && this.opts.onState('open');
      this.opts.onOpen && this.opts.onOpen();
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        let msg;
        try { msg = JSON.parse(ev.data); } catch (_) { return; }
        if (msg.t === 'welcome' && msg.code) this.code = msg.code;
        this.opts.onText && this.opts.onText(msg);
      } else {
        this.opts.onBinary && this.opts.onBinary(ev.data);
      }
    };
    ws.onclose = (ev) => {
      this.ws = null;
      this.opts.onState && this.opts.onState('closed');
      this.opts.onClose && this.opts.onClose(ev.code, ev.reason);
      if (!this.closedByUs) this._retry();
    };
    ws.onerror = () => { /* onclose 会跟着触发 */ };
  }

  _retry() {
    if (this.closedByUs) return;
    this.attempts++;
    if (this.attempts > 40) return;
    const delay = Math.min(8000, 600 * Math.pow(1.6, Math.min(this.attempts, 8)));
    this.reconnectTimer = setTimeout(() => {
      if (!this.closedByUs) this.connect();
    }, delay);
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  sendBinary(bytes) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(bytes);
  }

  get buffered() {
    return this.ws ? this.ws.bufferedAmount : 0;
  }

  get online() {
    return !!(this.ws && this.ws.readyState === 1);
  }

  close(reason = 'bye') {
    this.closedByUs = true;
    clearTimeout(this.reconnectTimer);
    try { this.send({ t: 'bye', reason }); } catch (_) {}
    try { this.ws && this.ws.close(); } catch (_) {}
    this.ws = null;
  }
}

/* ------------------------------------------------------------------ 语音 */
/* 音频处理放在 /js/pcm-worklet.js（单独文件，兼容 iOS Safari） */

const WORKLET_URL = '/js/pcm-worklet.js';

async function loadWorklet(ctx) {
  await ctx.audioWorklet.addModule(WORKLET_URL);
}

export class Mic {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.muted = false;
  }

  /** @param {(chunk:Int16Array)=>void} onData */
  async start(onData) {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    await this.ctx.resume();
    this._armResume();
    await loadWorklet(this.ctx);
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.ctx, 'pcm-capture', {
      processorOptions: { targetRate: 16000 },
    });
    this.node.port.onmessage = (e) => {
      if (!this.muted) onData(new Int16Array(e.data));
    };
    // 静音接到输出，保证 worklet 被驱动（不产生本地回声）
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    src.connect(this.node);
    this.node.connect(silent);
    silent.connect(this.ctx.destination);
    return this;
  }

  setMuted(m) {
    this.muted = m;
    if (this.stream) this.stream.getAudioTracks().forEach((t) => (t.enabled = !m));
  }

  _armResume() {
    const ctx = this.ctx;
    const resume = () => {
      if (!ctx) return;
      ctx.resume().finally(() => {
        if (ctx.state === 'running') {
          document.removeEventListener('pointerdown', resume, true);
          document.removeEventListener('keydown', resume, true);
        }
      });
    };
    document.addEventListener('pointerdown', resume, true);
    document.addEventListener('keydown', resume, true);
  }

  stop() {
    try { this.node && this.node.disconnect(); } catch (_) {}
    try { this.stream && this.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
    try { this.ctx && this.ctx.close(); } catch (_) {}
    this.ctx = this.stream = this.node = null;
  }
}

export class Player {
  constructor() {
    this.ctx = null;
    this.node = null;
    this.analyser = null;
    this.muted = false;
  }

  async start() {
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    await this.ctx.resume();
    this._armResume();
    await loadWorklet(this.ctx);
    this.node = new AudioWorkletNode(this.ctx, 'pcm-play');
    this.gain = this.ctx.createGain();
    this.node.connect(this.gain);
    this.gain.connect(this.ctx.destination);
    return this;
  }

  _armResume() {
    const ctx = this.ctx;
    const resume = () => {
      if (!ctx) return;
      ctx.resume().finally(() => {
        if (ctx.state === 'running') {
          document.removeEventListener('pointerdown', resume, true);
          document.removeEventListener('keydown', resume, true);
        }
      });
    };
    document.addEventListener('pointerdown', resume, true);
    document.addEventListener('keydown', resume, true);
  }

  push(int16) {
    if (!this.node || this.muted) return;
    try {
      this.node.port.postMessage(int16, [int16.buffer]);
    } catch (_) {
      // 万一 buffer 已被转移，复制一份
      this.node.port.postMessage(int16.slice(0));
    }
  }

  setVolume(v) {
    if (this.gain) this.gain.gain.value = Math.max(0, Math.min(1, v));
  }

  setMuted(m) {
    this.muted = m;
    if (this.gain) this.gain.gain.value = m ? 0 : 1;
  }

  stop() {
    try { this.node && this.node.disconnect(); } catch (_) {}
    try { this.ctx && this.ctx.close(); } catch (_) {}
    this.ctx = this.node = null;
  }
}

export function withType(type, body) {
  const out = new Uint8Array(body.byteLength + 1);
  out[0] = type;
  out.set(new Uint8Array(body), 1);
  return out;
}

export function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

import { $, toast, Link, Mic, Player } from './common.js';

const joinWrap = $('#joinWrap');
const viewer = $('#viewer');
const canvas = $('#screen');
const ctx = canvas.getContext('2d');
const codeInput = $('#codeInput');
const joinBtn = $('#joinBtn');
const micBtn = $('#micBtn');
const hangBtn = $('#hangBtn');
const fsBtn = $('#fsBtn');
const overlay = $('#overlay');
const overlayTitle = $('#overlayTitle');
const overlayText = $('#overlayText');
const overlaySpin = $('#overlaySpin');
const overlayBtn = $('#overlayBtn');
const topbar = $('#topbar');
const bottombar = $('#bottombar');
const topCode = $('#topCode');
const topFps = $('#topFps');

const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const state = {
  link: null,
  mic: null,
  player: null,
  code: '',
  joined: false,
  frames: 0,
  fps: 0,
  lastFpsAt: 0,
  decoding: false,
  skips: 0,
  micReady: false,
  audioReady: false,
};

/* ---------------------------------------------------------------- 画布 */
function resize() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(window.innerWidth * dpr);
  canvas.height = Math.round(window.innerHeight * dpr);
  ctx.fillStyle = '#05070c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}
resize();
window.addEventListener('resize', resize);

async function decodeFrame(blob) {
  if (window.createImageBitmap) {
    try {
      const bmp = await createImageBitmap(blob);
      return {
        source: bmp,
        w: bmp.width,
        h: bmp.height,
        close: () => bmp.close && bmp.close(),
      };
    } catch (_) { /* 某些 Safari 版本会失败，走下面的 <img> 回退 */ }
  }
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.decoding = 'async';
  try {
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = rej;
      img.src = url;
    });
    if (img.decode) {
      try { await img.decode(); } catch (_) {}
    }
    return {
      source: img,
      w: img.naturalWidth,
      h: img.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

async function drawFrame(buf) {
  if (state.decoding) { state.skips++; return; }
  state.decoding = true;
  let frame;
  try {
    frame = await decodeFrame(new Blob([new Uint8Array(buf, 1)], { type: 'image/jpeg' }));
  } catch (_) {
    state.decoding = false;
    return;
  }
  try {
    const s = Math.min(canvas.width / frame.w, canvas.height / frame.h);
    const dw = Math.round(frame.w * s);
    const dh = Math.round(frame.h * s);
    const dx = Math.round((canvas.width - dw) / 2);
    const dy = Math.round((canvas.height - dh) / 2);
    ctx.fillStyle = '#05070c';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(frame.source, dx, dy, dw, dh);
  } finally {
    frame.close();
    state.decoding = false;
  }

  state.frames++;
  const now = performance.now();
  if (!state.lastFpsAt) state.lastFpsAt = now;
  if (now - state.lastFpsAt > 1000) {
    state.fps = Math.round((state.frames * 1000) / (now - state.lastFpsAt));
    state.frames = 0;
    state.lastFpsAt = now;
    topFps.textContent = state.fps + ' 帧/秒';
  }
  if (!overlay.classList.contains('hidden')) hideOverlay();
}

/* ---------------------------------------------------------------- 覆盖层 */
function showOverlay(title, text, spin = true, btnText = '返回') {
  overlayTitle.textContent = title;
  overlayText.textContent = text || '';
  overlaySpin.classList.toggle('hidden', !spin);
  overlayBtn.classList.toggle('hidden', !btnText);
  overlayBtn.textContent = btnText;
  overlay.classList.remove('hidden');
}

function hideOverlay() {
  overlay.classList.add('hidden');
}

overlayBtn.addEventListener('click', () => leave('已挂断'));

/* ---------------------------------------------------------------- 连接 */
function normalizeCode(v) {
  return (v || '').replace(/\D/g, '').slice(0, 6);
}

codeInput.addEventListener('input', () => {
  codeInput.value = normalizeCode(codeInput.value);
  $('#joinError').classList.add('hidden');
  if (codeInput.value.length === 6) setTimeout(() => join(), 120);
});

function join() {
  const code = normalizeCode(codeInput.value);
  if (code.length !== 6) {
    $('#joinError').textContent = '请输入 6 位数字。';
    $('#joinError').classList.remove('hidden');
    return;
  }
  state.code = code;
  try { localStorage.setItem('kdj.lastCode', code); } catch (_) {}
  $('#joinError').classList.add('hidden');
  joinBtn.disabled = true;
  $('#waitCard').classList.remove('hidden');
  $('#waitText').textContent = '正在连接 ' + code + ' …';

  state.link = new Link({
    role: 'child',
    code,
    onText: onMessage,
    onBinary: onBinary,
    onState: (s) => {
      if (s === 'open') $('#waitText').textContent = '已连上服务器，等待画面…';
      if (s === 'reconnecting' && state.joined) {
        showOverlay('正在重新连接…', '网络不稳，稍等一下', true);
      }
    },
    onClose: (c) => {
      if (!state.joined) {
        joinBtn.disabled = false;
        $('#waitCard').classList.add('hidden');
      }
    },
  });

  startAudioSoon();
}

async function startAudioSoon() {
  if (!state.player) {
    try {
      state.player = await new Player().start();
      state.audioReady = true;
    } catch (e) {
      toast('声音播放没有打开，请刷新页面再试');
    }
  }
  if (!state.mic) {
    try {
      state.mic = await new Mic().start((chunk) => {
        if (!state.link || !state.link.online) return;
        const out = new Uint8Array(chunk.buffer.byteLength + 1);
        out[0] = 0x02;
        out.set(new Uint8Array(chunk.buffer), 1);
        state.link.sendBinary(out);
      });
      state.micReady = true;
    } catch (e) {
      state.micReady = false;
      toast('没有麦克风权限，只能看不能说话');
      micBtn.textContent = '🎤 无麦克风';
      micBtn.disabled = true;
    }
  }
}

function onMessage(msg) {
  switch (msg.t) {
    case 'welcome':
      topCode.textContent = msg.code;
      state.joined = true;
      joinWrap.classList.add('hidden');
      viewer.classList.remove('hidden');
      document.body.style.background = '#05070c';
      if (msg.peerAway) {
        showOverlay('对方的手机还没开始共享', '请让家人打开「看得见」，点“开始共享”，并把 6 位数字告诉你。', true);
      } else {
        showOverlay('已连接，正在接收画面…', '对方开始共享后，这里就会出现画面。', true);
      }
      hideChromeLater();
      if (IS_IOS) {
        setTimeout(() => toast('iPhone 听不到声音？请关掉手机侧面的静音开关', 4500), 2000);
      }
      if (state.player && state.player.ctx && state.player.ctx.state !== 'running') {
        setTimeout(() => toast('点一下屏幕，打开声音', 4000), 1200);
      }
      break;
    case 'peer-away':
      showOverlay('对方暂时断开了', '正在等待对方重新连接…', true);
      break;
    case 'peer-back':
      showOverlay('已重新连接', '正在接收画面…', true);
      break;
    case 'peer-left':
      showOverlay('对方停止共享了', '可以挂断，或等对方重新开始。', false);
      break;
    case 'closed':
      if (state.link) state.link.closedByUs = true; // 房间已结束，不用再重连
      showOverlay('通话已结束', '对方已经关闭了共享。', false, '返回');
      break;
    case 'error': {
      joinBtn.disabled = false;
      $('#waitCard').classList.add('hidden');
      let text = '连接失败，请稍后再试。';
      if (msg.code === 'no-room') {
        text = '没有找到这个号码。请确认 6 位数字，或让对方先点“开始共享”。';
      } else if (msg.code === 'full') {
        text = '看的人太多了，请让对方重新开始。';
      }
      if (state.joined) {
        showOverlay('连接已断开', text, false, '返回');
      } else {
        $('#joinError').textContent = text;
        $('#joinError').classList.remove('hidden');
      }
      cleanup();
      break;
    }
    default:
      break;
  }
}

function onBinary(buf) {
  const type = new Uint8Array(buf)[0];
  if (type === 0x01) {
    drawFrame(buf);
  } else if (type === 0x02) {
    if (state.player) state.player.push(new Int16Array(buf.slice(1)));
  }
}

/* ---------------------------------------------------------------- 挂断 */
function leave(reason) {
  cleanup();
  toast(reason || '已挂断');
  joinWrap.classList.remove('hidden');
  viewer.classList.add('hidden');
  document.body.style.background = '';
  joinBtn.disabled = false;
  $('#waitCard').classList.add('hidden');
  state.joined = false;
  hideOverlay();
}

function cleanup() {
  try { state.mic && state.mic.stop(); } catch (_) {}
  try { state.player && state.player.stop(); } catch (_) {}
  state.mic = state.player = null;
  state.micReady = state.audioReady = false;
  if (state.link) {
    try { state.link.close('hangup'); } catch (_) {}
    state.link = null;
  }
}

/* ---------------------------------------------------------------- 控件 */
micBtn.addEventListener('click', () => {
  if (!state.mic) return;
  const m = !state.mic.muted;
  state.mic.setMuted(m);
  micBtn.textContent = m ? '🔇 已静音' : '🎤 说话';
  micBtn.classList.toggle('muted', m);
});

hangBtn.addEventListener('click', () => leave('已挂断'));
$('#cancelBtn').addEventListener('click', () => leave('已取消'));

fsBtn.addEventListener('click', async () => {
  try {
    if (!document.fullscreenElement) await viewer.requestFullscreen();
    else await document.exitFullscreen();
  } catch (_) {
    toast('这个浏览器不支持全屏');
  }
});

/* 点画面显示/隐藏控制条 */
let chromeTimer = null;
function hideChromeLater() {
  clearTimeout(chromeTimer);
  chromeTimer = setTimeout(() => {
    topbar.classList.add('hide');
    bottombar.classList.add('hide');
  }, 4500);
}
viewer.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button')) return;
  topbar.classList.toggle('hide');
  bottombar.classList.toggle('hide');
  if (!topbar.classList.contains('hide')) hideChromeLater();
});

window.addEventListener('beforeunload', () => {
  try { state.link && state.link.close('unload'); } catch (_) {}
});

/* 预填上次的号码 */
(function init() {
  const q = new URLSearchParams(location.search).get('code');
  const saved = q || (() => { try { return localStorage.getItem('kdj.lastCode'); } catch (_) { return ''; } })();
  if (saved) codeInput.value = normalizeCode(saved);
  if (q) setTimeout(() => { if (normalizeCode(codeInput.value).length === 6) join(); }, 300);
})();

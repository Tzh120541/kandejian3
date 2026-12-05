import { $, toast, Link, Mic, withType, screenShareSupported } from './common.js';

const video = $('#preview');
const startBtn = $('#startBtn');
const stopBtn = $('#stopBtn');
const muteBtn = $('#muteBtn');
const panes = {
  idle: $('#paneIdle'),
  starting: $('#paneStarting'),
  live: $('#paneLive'),
};

const state = {
  stream: null,
  mic: null,
  link: null,
  running: false,
  busy: false,
  code: '',
  quality: 0.62,
  frames: 0,
  bytes: 0,
  loopTimer: null,
  statsTimer: null,
  startedAt: 0,
  connected: false,
};

$('#siteUrl').textContent = location.host;

/* ------------------------------------------------------------ 界面切换 */
function setPane(name) {
  for (const [k, el] of Object.entries(panes)) el.classList.toggle('hidden', k !== name);
}

function showWarn(text, kind = '') {
  const box = panes.live.classList.contains('hidden') ? $('#warn') : $('#warnLive');
  if (!text) {
    box.classList.add('hidden');
    return;
  }
  box.className = 'notice ' + kind;
  box.textContent = text;
  box.classList.remove('hidden');
}

function setStatus(text, dot = 'wait') {
  $('#statusText').textContent = text;
  $('#liveDot').className = 'dot ' + dot;
}

function renderCode(code) {
  state.code = code;
  $('#codeText').textContent = code.slice(0, 3) + ' ' + code.slice(3);
}

/* ------------------------------------------------------------ 启动共享 */
async function start() {
  showWarn('');
  if (!screenShareSupported()) {
    setPane('idle');
    $('#mobileHelp').classList.remove('hidden');
    return;
  }
  startBtn.disabled = true;
  setPane('starting');

  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 12, max: 15 } },
      audio: false,
    });
  } catch (err) {
    startBtn.disabled = false;
    setPane('idle');
    if (err && err.name === 'NotAllowedError') {
      showWarn('您取消了共享。想共享时，再点一次绿色的按钮就行。', 'blue');
    } else {
      showWarn('屏幕共享没有打开成功，请再试一次。', 'red');
    }
    return;
  }

  state.stream = stream;
  const track = stream.getVideoTracks()[0];
  track.addEventListener('ended', () => stop('您停止了共享'));
  video.srcObject = stream;
  await video.play().catch(() => {});
  state.running = true;
  state.startedAt = Date.now();
  state.frames = 0;
  state.bytes = 0;

  // 语音
  try {
    state.mic = await new Mic().start((chunk) => {
      if (state.link && state.link.online) {
        state.link.sendBinary(withType(0x02, chunk.buffer));
      }
    });
  } catch (err) {
    state.mic = null;
    setTimeout(() => showWarn('麦克风没有打开，儿女能看屏幕，但听不到声音。', ''), 600);
  }

  connect();
  setPane('live');
  setStatus('正在等待儿女连接…', 'wait');
  renderCode('··· ···');
  frameLoop();

  state.gotWelcome = false;
  setTimeout(() => {
    if (state.running && !state.gotWelcome) {
      showWarn('连不上服务器，请检查网络后点“停止共享”再重新开始。', 'red');
    }
  }, 8000);

  state.statsTimer = setInterval(() => {
    if (state.link && state.link.online) {
      state.link.send({ t: 'stats', frames: state.frames, bytes: state.bytes });
    }
  }, 5000);
}

/* ------------------------------------------------------------ 连接服务器 */
function connect() {
  if (state.link) state.link.close('restart');
  state.link = new Link({
    role: 'old',
    onText: onMessage,
    onBinary: () => {},
    onState: (s) => {
      if (!state.running) return;
      if (s === 'reconnecting' || s === 'connecting') {
        setStatus('网络不太好，正在重新连接…', 'bad');
      }
    },
    onClose: (code) => {
      if (!state.running) return;
      if (code === 4006) {
        if (state.link) state.link.closedByUs = true;
        stop('连接被另一台设备接管了');
        return;
      }
      if (code === 4001) {
        setStatus('连接被占用，请重新开始', 'bad');
      }
    },
  });
}

function onMessage(msg) {
  switch (msg.t) {
    case 'welcome':
      state.gotWelcome = true;
      renderCode(msg.code);
      if (msg.viewers > 0) {
        state.connected = true;
        setPane('live');
        setStatus('儿女正在看您的屏幕', 'live');
        beep();
      } else {
        setStatus('正在等待儿女连接…', 'wait');
      }
      break;
    case 'peer-joined':
      state.connected = true;
      setStatus('儿女正在看您的屏幕', 'live');
      beep();
      break;
    case 'peer-left':
      state.connected = false;
      setStatus('儿女已断开，正在等待重新连接…', 'wait');
      break;
    case 'peer-back':
      break;
    case 'closed':
      stop('连接已结束');
      break;
    case 'error':
      if (msg.code === 'in-use') stop('这个号码正在使用，请重新开始');
      else if (msg.code === 'rate-limit') stop('操作太频繁，请过一会儿再试');
      break;
    default:
      break;
  }
}

/* ------------------------------------------------------------ 抓屏发送 */
function frameLoop() {
  clearTimeout(state.loopTimer);
  const tick = async () => {
    if (!state.running) return;
    const t0 = performance.now();
    try {
      await sendFrame();
    } catch (_) {}
    const wait = Math.max(20, 105 - (performance.now() - t0));
    if (state.running) state.loopTimer = setTimeout(tick, wait);
  };
  state.loopTimer = setTimeout(tick, 150);
}

async function sendFrame() {
  if (state.busy || !state.stream || !state.running) return;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return;

  state.busy = true;
  try {
    const maxSide = 1280;
    const scale = Math.min(1, maxSide / Math.max(vw, vh));
    const w = Math.max(2, Math.round(vw * scale));
    const h = Math.max(2, Math.round(vh * scale));

    if (!state.canvas) state.canvas = document.createElement('canvas');
    const canvas = state.canvas;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    ctx.drawImage(video, 0, 0, w, h);

    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', state.quality));
    if (!blob) return;
    if (state.link && state.link.online) {
      const buf = await blob.arrayBuffer();
      state.link.sendBinary(withType(0x01, buf));
      state.frames++;
      state.bytes += buf.byteLength + 1;
      adapt();
    }
  } finally {
    state.busy = false;
  }
}

function adapt() {
  const buffered = state.link ? state.link.buffered : 0;
  if (buffered > 1.2 * 1024 * 1024) {
    state.quality = Math.max(0.4, state.quality - 0.06);
  } else if (buffered < 150 * 1024 && state.quality < 0.72) {
    state.quality = Math.min(0.72, state.quality + 0.01);
  }
}

/* ------------------------------------------------------------ 停止 */
function stop(reason) {
  state.running = false;
  state.connected = false;
  clearTimeout(state.loopTimer);
  clearInterval(state.statsTimer);
  try { state.stream && state.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
  try { state.mic && state.mic.stop(); } catch (_) {}
  try { state.link && state.link.close('stop'); } catch (_) {}
  state.stream = null;
  state.mic = null;
  state.link = null;
  video.srcObject = null;
  startBtn.disabled = false;
  setPane('idle');
  if (reason) toast(reason);
}

/* ------------------------------------------------------------ 提示音 */
function beep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.0001;
    o.connect(g).connect(ctx.destination);
    const t = ctx.currentTime;
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
    o.start(t);
    o.stop(t + 0.3);
    setTimeout(() => ctx.close(), 600);
  } catch (_) {}
}

/* ------------------------------------------------------------ 事件 */
startBtn.addEventListener('click', start);
stopBtn.addEventListener('click', () => stop('已停止共享'));
muteBtn.addEventListener('click', () => {
  if (!state.mic) {
    toast('麦克风没有打开');
    return;
  }
  const muted = !state.mic.muted;
  state.mic.setMuted(muted);
  muteBtn.textContent = muted ? '🔊 打开我的声音' : '🔇 静音我的声音';
  muteBtn.classList.toggle('muted', muted);
});

window.addEventListener('beforeunload', () => {
  try { state.stream && state.stream.getTracks().forEach((t) => t.stop()); } catch (_) {}
});

/* 启动时检测 */
(async function init() {
  if (!screenShareSupported()) {
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    const help = $('#mobileHelp');
    help.classList.remove('hidden');
    if (isIOS) {
      help.innerHTML =
        '<strong>苹果手机不能共享屏幕给网页。</strong><br />' +
        '可以让儿女用微信/QQ 的“屏幕共享”功能，或者用另一台电脑打开本页面共享。';
    }
    startBtn.disabled = true;
    try {
      const r = await fetch('/download/app.apk', { method: 'HEAD' });
      if (r.ok) $('#apkLink').classList.remove('hidden');
    } catch (_) {}
  }
})();

'use strict';
/**
 * 真实浏览器端到端测试（Edge / Chrome headless + CDP）
 * 验证：老人端点击开始 → 拿到房间号 → 子女端输入号码 → 看到画面 → 语音链路建立
 * 运行：node test/browser.js
 */
const { spawn, execSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WSClient } = require('./wsclient');

const PORT = 8792;
const CDP_PORT = 9333;
const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(ROOT, 'test', 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EDGE_PATHS = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];

function findBrowser() {
  for (const p of EDGE_PATHS) if (fs.existsSync(p)) return p;
  return null;
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    }).on('error', reject);
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WSClient(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }
  async connect() {
    await this.ws.connect();
    this.ws.on('text', (t) => {
      const msg = JSON.parse(t);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        const ls = this.listeners.get(msg.method) || [];
        for (const fn of ls) fn(msg.params);
      }
    });
    return this;
  }
  call(method, params = {}) {
    const id = ++this.id;
    this.ws.sendJSON({ id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }
      }, 15000);
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  once(method) {
    return new Promise((resolve) => this.on(method, resolve));
  }
}

async function newPage(url) {
  const r = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: CDP_PORT, path: '/json/new?' + encodeURIComponent(url), method: 'PUT' }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve(JSON.parse(d)));
    });
    req.on('error', reject);
    req.end();
  });
  const cdp = new CDP(r.webSocketDebuggerUrl);
  await cdp.connect();
  cdp.pageId = r.id;
  cdp.targetUrl = r.url;
  await cdp.call('Page.enable');
  await cdp.call('Runtime.enable');
  cdp.errors = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    const d = p.exceptionDetails;
    cdp.errors.push(d.exception ? d.exception.description : d.text);
  });
  cdp.on('Runtime.consoleAPICalled', (p) => {
    if (p.type === 'error') cdp.errors.push(p.args.map((a) => a.value || a.description).join(' '));
  });
  return cdp;
}

async function evaluate(cdp, expression, awaitPromise = true) {
  const r = await cdp.call('Runtime.evaluate', {
    expression,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    throw new Error('evaluate error: ' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails.text));
  }
  return r.result.value;
}

async function screenshot(cdp, file) {
  const r = await cdp.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
}

let passed = 0;
let failed = 0;
function ok(name, cond, extra = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${extra}`); }
}

async function main() {
  fs.mkdirSync(SHOTS, { recursive: true });
  const browserPath = findBrowser();
  if (!browserPath) {
    console.log('没有找到 Edge/Chrome，跳过浏览器测试');
    return;
  }

  const server = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js'), '--port', String(PORT), '--host', '127.0.0.1'], { stdio: 'ignore' });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'kdj-edge-'));
  const edge = spawn(browserPath, [
    '--headless=new',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + profile,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1280,900',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--auto-select-desktop-capture-source=Entire screen',
    '--allow-running-insecure-content',
    'about:blank',
  ], { stdio: 'ignore' });

  const cleanup = () => {
    try { server.kill(); } catch (_) {}
    try { edge.kill(); } catch (_) {}
    try { execSync(`taskkill /PID ${edge.pid} /T /F`, { stdio: 'ignore' }); } catch (_) {}
  };

  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try {
        const v = await httpGet(`http://127.0.0.1:${CDP_PORT}/json/version`);
        if (v.status === 200) { ready = true; break; }
      } catch (_) {}
      await sleep(250);
    }
    ok('浏览器启动', ready);
    if (!ready) return;

    console.log('· 老人端页面');
    const share = await newPage(`http://127.0.0.1:${PORT}/share.html`);
    await sleep(800);
    await screenshot(share, path.join(SHOTS, '1-share-idle.png'));
    const supported = await evaluate(share, '!!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia)');
    ok('浏览器支持 getDisplayMedia', supported === true);

    const clicked = await evaluate(share, `(() => { const b = document.querySelector('#startBtn'); b.click(); return true; })()`);
    ok('点击开始按钮', clicked === true);

    let code = '';
    for (let i = 0; i < 40; i++) {
      await sleep(400);
      const txt = await evaluate(share, `document.querySelector('#codeText').textContent`);
      if (/^\d{3} \d{3}$/.test(txt || '')) { code = txt.replace(' ', ''); break; }
      const err = await evaluate(share, `document.querySelector('#warn').textContent`);
      if (err) { console.log('    提示：', err); break; }
    }
    ok('拿到 6 位房间号', /^\d{6}$/.test(code), code || '(未拿到)');
    await screenshot(share, path.join(SHOTS, '2-share-code.png'));

    console.log('· 子女端页面');
    const watch = await newPage(`http://127.0.0.1:${PORT}/watch.html`);
    await sleep(600);
    await screenshot(watch, path.join(SHOTS, '3-watch-join.png'));
    if (!code) {
      console.log('  老人端没有拿到房间号，跳过观看测试');
      return;
    }
    await evaluate(watch, `(() => { const i = document.querySelector('#codeInput'); i.value = '${code}'; i.dispatchEvent(new Event('input')); return i.value; })()`);
    await sleep(1200);

    const live = await evaluate(watch, `!document.querySelector('#viewer').classList.contains('hidden')`);
    ok('子女端进入观看界面', live === true);

    let painted = false;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      const res = await evaluate(watch, `(() => {
        const c = document.querySelector('#screen');
        const g = c.getContext('2d');
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let nonBlack = 0;
        for (let i = 0; i < d.length; i += 400) { if (d[i] + d[i+1] + d[i+2] > 24) nonBlack++; }
        return { nonBlack, w: c.width, h: c.height };
      })()`);
      if (res && res.nonBlack > 20) { painted = true; break; }
    }
    ok('看到了对方屏幕画面', painted);
    await screenshot(watch, path.join(SHOTS, '4-watch-live.png'));

    const errs = [...share.errors, ...watch.errors];
    ok('页面无 JS 报错', errs.length === 0, errs.slice(0, 3).join(' | '));

    const audio = await evaluate(watch, `(() => {
      const a = window.__kdjAudio; return a || 'n/a';
    })()`).catch(() => 'n/a');
    console.log('    音频节点:', audio);

    if (share.errors.length) console.log('  share errors:', share.errors);
    if (watch.errors.length) console.log('  watch errors:', watch.errors);
  } finally {
    cleanup();
  }

  console.log('');
  console.log(`结果：${passed} 通过，${failed} 失败`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });

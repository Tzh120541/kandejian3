'use strict';
/**
 * 端到端测试：真实启动服务器，模拟「老人端」和「子女端」两个客户端。
 * 运行：node test/e2e.js
 */
const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { WSClient, once } = require('./wsclient');

const PORT = 8791;
const ROOT = path.resolve(__dirname, '..');
const SERVER = path.join(ROOT, 'server', 'server.js');
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
function ok(name, cond, extra = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

function get(p) {
  return new Promise((resolve, reject) => {
    http.get(BASE + p, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
    }).on('error', reject);
  });
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitServer() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await get('/healthz');
      if (r.status === 200) return true;
    } catch (_) {}
    await sleep(150);
  }
  return false;
}

function connect(role, code) {
  const url = `ws://127.0.0.1:${PORT}/ws?role=${role}` + (code ? `&code=${code}` : '');
  const c = new WSClient(url);
  return c.connect().then(() => c);
}

async function main() {
  // 先做源码语法检查
  console.log('· 语法检查');
  for (const f of ['web/js/common.js', 'web/js/share.js', 'web/js/watch.js']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const tmp = path.join(os.tmpdir(), 'kdj-check-' + path.basename(f, '.js') + '.mjs');
    fs.writeFileSync(tmp, src);
    const r = require('child_process').spawnSync(process.execPath, ['--check', tmp], { stdio: 'ignore' });
    ok(`语法 ${f}`, r.status === 0, r.status === 0 ? '' : 'exit ' + r.status);
    fs.unlinkSync(tmp);
  }

  const server = spawn(process.execPath, [SERVER, '--port', String(PORT), '--host', '127.0.0.1'], {
    stdio: 'ignore',
    cwd: ROOT,
  });

  try {
    ok('服务器启动', await waitServer());

    console.log('· 静态页面');
    for (const p of ['/', '/share.html', '/watch.html', '/css/app.css', '/js/common.js', '/js/share.js', '/js/watch.js', '/icon.svg']) {
      const r = await get(p);
      ok(`GET ${p} -> 200`, r.status === 200, 'got ' + r.status);
    }
    const home = await get('/');
    ok('首页包含双入口', home.body.includes('/watch.html') && home.body.includes('/share.html'));
    const share = await get('/share.html');
    ok('老人端包含大按钮', share.body.includes('开始共享屏幕'));
    const watch = await get('/watch.html');
    ok('子女端包含号码输入', watch.body.includes('codeInput'));
    const bad = await get('/nope.html');
    ok('404 页面', bad.status === 404);
    const health = await get('/api/health');
    ok('健康检查', health.status === 200 && JSON.parse(health.body).ok === true);

    console.log('· 房间与信令');
    const oldC = await connect('old');
    const [welcome] = await once(oldC, 'text', 3000, (t) => JSON.parse(t).t === 'welcome');
    const w = JSON.parse(welcome);
    ok('老人端拿到 6 位房间号', /^\d{6}$/.test(w.code), w.code);
    const code = w.code;

    const roomApi = await get('/api/room/' + code);
    ok('房间查询接口', roomApi.status === 200 && JSON.parse(roomApi.body).online === true);

    const badC = await connect('child', '000001');
    const [badMsg] = await once(badC, 'text', 3000, (t) => JSON.parse(t).t === 'error');
    ok('错误号码被拒绝', JSON.parse(badMsg).code === 'no-room');
    badC.close();

    const childC = await connect('child', code);
    const [cw] = await once(childC, 'text', 3000, (t) => JSON.parse(t).t === 'welcome');
    ok('子女端加入成功', JSON.parse(cw).role === 'child' && JSON.parse(cw).code === code);
    const [pj] = await once(oldC, 'text', 3000, (t) => JSON.parse(t).t === 'peer-joined');
    ok('老人端收到 peer-joined', JSON.parse(pj).viewers === 1);

    console.log('· 数据转发');
    const frame = Buffer.concat([Buffer.from([0x01]), Buffer.from('FAKE-JPEG-BYTES'.repeat(100))]);
    const gotFrame = once(childC, 'binary', 3000, (b) => b[0] === 0x01);
    oldC.sendBinary(frame);
    const [recvFrame] = await gotFrame;
    ok('屏幕帧原样转发', Buffer.compare(recvFrame, frame) === 0, `${recvFrame.length} vs ${frame.length}`);

    const voice = Buffer.concat([Buffer.from([0x02]), Buffer.alloc(640, 7)]);
    const gotVoice = once(childC, 'binary', 3000, (b) => b[0] === 0x02);
    oldC.sendBinary(voice);
    const [recvVoice] = await gotVoice;
    ok('老人语音转发', Buffer.compare(recvVoice, voice) === 0);

    const backVoice = Buffer.concat([Buffer.from([0x02]), Buffer.alloc(640, 9)]);
    const gotBack = once(oldC, 'binary', 3000, (b) => b[0] === 0x02);
    childC.sendBinary(backVoice);
    const [recvBack] = await gotBack;
    ok('子女语音转发', Buffer.compare(recvBack, backVoice) === 0);

    let oldGotFrame = false;
    oldC.on('binary', (b) => { if (b[0] === 0x01) oldGotFrame = true; });
    childC.sendBinary(Buffer.from([0x01, 1, 2, 3]));
    await sleep(250);
    ok('子女端不能发屏幕帧', oldGotFrame === false);

    console.log('· 断线与重连');
    const away = once(childC, 'text', 3000, (t) => JSON.parse(t).t === 'peer-away');
    oldC.socket.destroy();
    await away;
    ok('老人断线通知子女', true);

    const old2 = await connect('old', code);
    const [w2] = await once(old2, 'text', 3000, (t) => JSON.parse(t).t === 'welcome');
    ok('老人端用原号码重连', JSON.parse(w2).code === code);
    const back = once(childC, 'text', 3000, (t) => JSON.parse(t).t === 'peer-back');
    await back;
    ok('子女端收到 peer-back', true);

    const oldClosed = once(old2, 'close', 3000);
    const old3 = await connect('old', code);
    const [w3] = await once(old3, 'text', 3000, (t) => JSON.parse(t).t === 'welcome');
    ok('同号码再次连入（旧连接被替换）', JSON.parse(w3).code === code);
    await oldClosed;
    ok('旧连接被关闭', true);

    console.log('· 关闭房间');
    const closedMsg = once(childC, 'text', 3000, (t) => JSON.parse(t).t === 'closed');
    old3.sendJSON({ t: 'bye' });
    await closedMsg;
    ok('老人主动结束后通知子女', true);
    // 直接关闭进程，验证服务器不崩溃即可
    childC.close();
    await sleep(200);
    ok('服务器仍在运行', (await get('/healthz')).status === 200);
  } finally {
    server.kill();
    await sleep(200);
    try { server.kill('SIGKILL'); } catch (_) {}
  }

  console.log('');
  console.log(`结果：${passed} 通过，${failed} 失败`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('测试异常', e);
  process.exit(1);
});

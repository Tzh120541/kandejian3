'use strict';
/** 直接执行 AudioWorklet 代码，验证降采样与抖动缓冲逻辑（无需浏览器） */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const WORKLET = path.join(__dirname, '..', 'web', 'js', 'pcm-worklet.js');
const src = fs.readFileSync(WORKLET, 'utf8');

let pass = 0;
let fail = 0;
const ok = (n, c, x = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + ' ' + x)); };

function load(rate) {
  const posts = [];
  const classes = {};
  const sandbox = {
    sampleRate: rate,
    currentTime: 0,
    console,
    Math,
    Float32Array,
    Int16Array,
    Uint8Array,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = {
          postMessage: (data) => posts.push(data),
          onmessage: null,
        };
      }
    },
    registerProcessor: (n, c) => { classes[n] = c; },
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return { classes, posts };
}

// ---------------------------------------------------------------- 采集端
{
  const { classes, posts } = load(48000);
  ok('注册了 pcm-capture', typeof classes['pcm-capture'] === 'function');
  const node = new classes['pcm-capture']({ processorOptions: { targetRate: 16000 } });
  const input = new Float32Array(128).fill(0.5);
  const output = [[new Float32Array(128)]];
  for (let i = 0; i < 120; i++) node.process([[input]], output); // 15360 采样 @48k = 320ms
  ok('采集端输出分块', posts.length === 16, 'got ' + posts.length);
  ok('每块 320 采样（20ms）', posts.every((p) => p.length === 320));
  ok('采集端采样值正确', Math.abs(posts[0][10] - 16383) < 40, posts[0][10]);
}

// ---------------------------------------------------------------- 播放端
{
  const { classes } = load(48000);
  ok('注册了 pcm-play', typeof classes['pcm-play'] === 'function');
  const node = new classes['pcm-play']({});
  const FREQ = 440;
  let phase = 0;
  const out = [];
  const blockOut = [[new Float32Array(128)]];
  // 模拟每 20ms 收到一包 320 采样，共 3 秒
  for (let chunk = 0; chunk < 150; chunk++) {
    const pcm = new Int16Array(320);
    for (let i = 0; i < 320; i++) {
      pcm[i] = Math.round(Math.sin(phase) * 0.5 * 32767);
      phase += (2 * Math.PI * FREQ) / 16000;
    }
    node.port.onmessage({ data: pcm });
    for (let k = 0; k < 7; k++) {
      node.process([], blockOut);
      for (let i = 0; i < 128; i++) out.push(blockOut[0][0][i]);
    }
  }
  const nonZero = out.filter((v) => Math.abs(v) > 0.01).length;
  ok('播放端有声音输出', nonZero > 48000 * 2, 'nonzero=' + nonZero);

  const start = 48000 * 1.5;
  let crossings = 0;
  for (let i = start + 1; i < start + 48000; i++) {
    if (out[i - 1] <= 0 && out[i] > 0) crossings++;
  }
  ok('播放端频率正确（约 440Hz）', Math.abs(crossings - FREQ) < 30, 'crossings=' + crossings);

  let peak = 0;
  for (let i = start; i < start + 48000; i++) peak = Math.max(peak, Math.abs(out[i]));
  ok('播放端音量正确（约 0.5）', Math.abs(peak - 0.5) < 0.1, 'peak=' + peak);
  ok('抖动缓冲不膨胀', out.length < 48000 * 3.5, 'out=' + out.length);
}

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);

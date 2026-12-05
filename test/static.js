'use strict';
/** 静态一致性检查：worklet 语法、DOM id 引用、资源存在性 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
let pass = 0;
let fail = 0;
const ok = (n, c, x = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + ' ' + x)); };

// 1. worklet 文件语法
{
  const f = path.join(ROOT, 'web/js/pcm-worklet.js');
  const r = spawnSync(process.execPath, ['--check', f], { stdio: 'ignore' });
  ok('pcm-worklet.js 语法', r.status === 0);
  const common = fs.readFileSync(path.join(ROOT, 'web/js/common.js'), 'utf8');
  ok('common.js 引用 worklet 文件', common.includes("'/js/pcm-worklet.js'"));
}

// 2. 页面与脚本
const pages = [
  ['web/share.html', 'web/js/share.js'],
  ['web/watch.html', 'web/js/watch.js'],
  ['web/index.html', null],
];

for (const [htmlFile, jsFile] of pages) {
  const html = fs.readFileSync(path.join(ROOT, htmlFile), 'utf8');
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  ok(`${htmlFile} 有标题`, /<title>/i.test(html));
  ok(`${htmlFile} 引用样式`, html.includes('/css/app.css'));
  if (!jsFile) continue;

  const js = fs.readFileSync(path.join(ROOT, jsFile), 'utf8');
  const used = new Set([...js.matchAll(/\$\('#([A-Za-z0-9_-]+)'\)/g)].map((m) => m[1]));
  const missing = [...used].filter((id) => !ids.has(id));
  ok(`${jsFile} 引用的 id 都存在`, missing.length === 0, missing.join(','));

  const srcs = [...html.matchAll(/src="(\/js\/[^"]+)"/g)].map((m) => m[1]);
  for (const s of srcs) ok(`资源存在 ${s}`, fs.existsSync(path.join(ROOT, 'web', s)));
}

// 3. 老人端关键尺寸
const css = fs.readFileSync(path.join(ROOT, 'web/css/app.css'), 'utf8');
ok('按钮最小高度 >= 84px', /\.btn[\s\S]{0,400}min-height:\s*84px/.test(css));
ok('大按钮足够高', /\.big-action[\s\S]{0,120}min-height:\s*34vh/.test(css));
ok('号码字号足够大', /\.code[\s\S]{0,200}font-size:\s*clamp\(58px/.test(css));

// 4. 兼容性：不要出现只有桌面 Chrome 才有的 API
const watch = fs.readFileSync(path.join(ROOT, 'web/js/watch.js'), 'utf8');
ok('发送端用 createImageBitmap 且有回退', /createImageBitmap/.test(watch) && /new Image\(\)/.test(watch));

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);

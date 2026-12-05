'use strict';
/** Android 工程静态自检：资源引用、类名、括号配平 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', 'android');
let pass = 0;
let fail = 0;
const ok = (n, c, x = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ ' + n + ' ' + x)); };

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = walk(ROOT);
const javaFiles = files.filter((f) => f.endsWith('.java'));
const xmlFiles = files.filter((f) => f.endsWith('.xml'));
const java = javaFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
const xml = xmlFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

// 1. 大括号/圆括号配平（粗略但能发现明显缺失）
for (const f of javaFiles) {
  const src = fs.readFileSync(f, 'utf8');
  const count = (c) => (src.match(new RegExp('\\' + c, 'g')) || []).length;
  const name = path.relative(ROOT, f);
  ok(`括号配平 ${name}`, count('{') === count('}') && count('(') === count(')'),
    `{${count('{')}/${count('}')} (${count('(')}/${count(')')}`);
}

// 2. R.id 引用必须存在
const layoutIds = new Set([...xml.matchAll(/@\+id\/([A-Za-z0-9_]+)/g)].map((m) => m[1]));
const usedIds = new Set([...java.matchAll(/R\.id\.([A-Za-z0-9_]+)/g)].map((m) => m[1]));
const missingIds = [...usedIds].filter((i) => !layoutIds.has(i));
ok('R.id 引用都存在', missingIds.length === 0, missingIds.join(','));

// 3. R.string / @string 引用必须存在
const strings = new Set([...xml.matchAll(/<string name="([A-Za-z0-9_]+)"/g)].map((m) => m[1]));
const usedStrings = new Set([
  ...[...java.matchAll(/R\.string\.([A-Za-z0-9_]+)/g)].map((m) => m[1]),
  ...[...xml.matchAll(/@string\/([A-Za-z0-9_]+)/g)].map((m) => m[1]),
]);
const missingStrings = [...usedStrings].filter((s) => !strings.has(s));
ok('字符串资源都存在', missingStrings.length === 0, missingStrings.join(','));

// 4. R.drawable / @drawable 引用必须存在
const drawables = new Set(
  files.filter((f) => f.includes('res\\drawable') || f.includes('res/drawable'))
    .map((f) => path.basename(f).replace(/\.xml$/, ''))
);
const usedDrawables = new Set([
  ...[...java.matchAll(/R\.drawable\.([A-Za-z0-9_]+)/g)].map((m) => m[1]),
  ...[...xml.matchAll(/@drawable\/([A-Za-z0-9_]+)/g)].map((m) => m[1]),
]);
const missingDrawables = [...usedDrawables].filter((d) => !drawables.has(d));
ok('drawable 资源都存在', missingDrawables.length === 0, missingDrawables.join(','));

// 5. 颜色引用
const colors = new Set([...xml.matchAll(/<color name="([A-Za-z0-9_]+)"/g)].map((m) => m[1]));
const usedColors = new Set([...xml.matchAll(/@color\/([A-Za-z0-9_]+)/g)].map((m) => m[1]));
const missingColors = [...usedColors].filter((c) => !colors.has(c));
ok('颜色资源都存在', missingColors.length === 0, missingColors.join(','));

// 6. Manifest 里的类必须存在
const manifest = fs.readFileSync(path.join(ROOT, 'app/src/main/AndroidManifest.xml'), 'utf8');
const manifestClasses = [...manifest.matchAll(/android:name="\.([A-Za-z0-9_.]+)"/g)].map((m) => m[1]);
const pkg = 'com.kandejian.app';
for (const c of manifestClasses) {
  const f = path.join(ROOT, 'app/src/main/java', pkg.split('.').join('/'), c.replace(/\./g, '/') + '.java');
  ok(`Manifest 类存在 ${c}`, fs.existsSync(f), f);
}

// 7. 关键 API 使用与 minSdk 匹配（粗查）
ok('minSdk >= 26（前台服务/通知渠道）', /minSdk\s+26/.test(fs.readFileSync(path.join(ROOT, 'app/build.gradle'), 'utf8')));
ok('声明 mediaProjection 前台服务类型', manifest.includes('mediaProjection'));

console.log(`\n结果：${pass} 通过，${fail} 失败`);
process.exit(fail ? 1 : 0);

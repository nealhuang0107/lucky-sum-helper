// 把 core.js 內嵌進 scriptable/LuckyHint.js 的 CORE 區段（保留頂端使用者設定）。
// 執行：node scripts/build-scriptable.mjs        （--check：只檢查是否同步，CI 用）
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const core = readFileSync(join(root, 'core.js'), 'utf8').replace(/\r\n/g, '\n');
const target = join(root, 'scriptable', 'LuckyHint.js');
const src = readFileSync(target, 'utf8').replace(/\r\n/g, '\n');
const re = /(\/\/ ===== CORE:BEGIN[^\n]*\n)[\s\S]*?(\/\/ ===== CORE:END =====)/;
if (!re.test(src)) { console.error('LuckyHint.js 找不到 CORE 標記'); process.exit(1); }
// Scriptable 沒有 module 時讓 core 掛到 globalThis.LuckyCore；有 module 時也另外指定
const body = 'const LuckyCore = (function () {\n  const module = { exports: {} };\n' + core + '\n  return module.exports;\n})();\n';
const out = src.replace(re, (_, a, b) => a + body + b);
if (process.argv.includes('--check')) {
  if (out !== src) { console.error('scriptable/LuckyHint.js 與 core.js 不同步，請執行 node scripts/build-scriptable.mjs'); process.exit(1); }
  console.log('LuckyHint.js 已與 core.js 同步');
} else {
  writeFileSync(target, out);
  console.log('已更新 scriptable/LuckyHint.js');
}

// 執行：node tests/run-tests.mjs（不需 npm）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const C = require('../core.js');
const fixture = (name) => readFileSync(join(here, 'fixtures', name), 'utf8');
const hintScript = readFileSync(join(here, '..', 'scriptable', 'LuckyHint.js'), 'utf8');

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + '\n      ' + e.message); }
}
function eq(a, b, msg) {
  const A = JSON.stringify(a), B = JSON.stringify(b);
  if (A !== B) throw new Error((msg || '') + ' 期望 ' + B + '，實際 ' + A);
}
function ok(v, msg) { if (!v) throw new Error(msg || '條件不成立'); }
function near(a, b, eps, msg) { if (Math.abs(a - b) > (eps ?? 1e-9)) throw new Error((msg || '') + ' 期望 ≈' + b + '，實際 ' + a); }
const DEF = C.defaultSettings();
const past = (s) => s.split(' ').map(x => ({ n: +x.slice(2), code: x.slice(0, 2) }));

console.log('組合數');
test('組合數加總 = 1000 且與暴力枚舉一致', () => {
  eq(C.COMBOS.reduce((s, c) => s + c, 0), 1000);
  const cnt = new Array(28).fill(0);
  for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 10; c++) cnt[a + b + c]++;
  eq(Array.from(C.COMBOS), cnt);
});
test('標準賠率與規則頁一致（1000x、333x、13.3x）', () => {
  near(C.STD_ODDS[0], 1000); near(C.STD_ODDS[1], 333.33, 0.01); near(C.STD_ODDS[13], 13.33, 0.01);
});
test('S/B/E/O 各 500 種組合（50%）', () => {
  const p = (f) => C.COMBOS.reduce((s, c, n) => s + (f(n) ? c : 0), 0);
  eq([p(n => n <= 13), p(n => n >= 14), p(n => n % 2 === 0), p(n => n % 2 === 1)], [500, 500, 500, 500]);
});

console.log('策略 B');
test('未傾斜 → 跳過，提示格式', () => {
  const b = C.strategyB({ S: 48, B: 52, E: 49, O: 51 }, DEF);
  ok(b.every(r => r.status === 'skip'));
  eq(C.hintText(b), '⛔ 跳過（S48/B52、E49/O51 未傾斜）（' + C.REMINDER + '）');
});
test('S 36 / B 64 → 押 S 300，動態 EV = 0.5/0.36 − 1', () => {
  const b = C.strategyB({ S: 36, B: 64, E: 50, O: 50 }, DEF);
  eq(b[0].status, 'bet'); eq(b[0].side, 'S'); eq(b[0].amount, 300);
  near(b[0].evPct, 0.5 / 0.36 - 1);
  eq(C.hintText(b), '✅ 押 S 300｜比例 36%｜估 EV +39%（' + C.REMINDER + '）');
});
test('兩組同時傾斜 → 兩邊都推薦，預算平分且取單位', () => {
  const b = C.strategyB({ S: 35, B: 65, E: 66, O: 34 }, { ...DEF, budget: 310 });
  eq(b.map(r => [r.side, r.amount]), [['S', 150], ['O', 150]]);
  ok(/押 S 150.*；押 O 150/.test(C.hintText(b)));
});
test('預設門檻 46/54：46/54 觸發、47/53 接近但未達、48/52 起無套利空間', () => {
  eq([DEF.skewLow, DEF.skewHigh], [46, 54]);
  eq(C.strategyB({ S: 54, B: 46, E: 50, O: 50 }, DEF)[0].side, 'B');
  eq(C.strategyB({ S: 54, B: 46, E: 50, O: 50 }, DEF)[0].status, 'bet');
  const r = C.strategyB({ S: 47, B: 53, E: 50, O: 50 }, DEF)[0];
  eq(r.status, 'skip'); eq(r.reason, '接近但未達門檻');
  eq(C.strategyB({ S: 48, B: 52, E: 50, O: 50 }, DEF)[0].reason, '無套利空間');
  eq(C.strategyB({ S: 50, B: 50, E: 50, O: 50 }, DEF)[0].reason, '無套利空間');
});
test('「接近」跟著自訂門檻走（38/62：39 接近、40 起無套利）', () => {
  const old = { ...DEF, skewLow: 38, skewHigh: 62 };
  eq(C.strategyB({ S: 38, B: 62, E: 50, O: 50 }, old)[0].status, 'bet');
  eq(C.strategyB({ S: 39, B: 61, E: 50, O: 50 }, old)[0].reason, '接近但未達門檻');
  eq(C.strategyB({ S: 40, B: 60, E: 50, O: 50 }, old)[0].reason, '無套利空間');
});
test('抽成扣在動態 EV 上', () => {
  const r = C.strategyB({ S: 36, B: 64, E: 50, O: 50 }, { ...DEF, feePct: 10 })[0];
  near(r.evPct, 0.5 * 0.9 / 0.36 - 1);
});
test('抽成大到 EV ≤ 0 → 跳過', () => {
  const r = C.strategyB({ S: 38, B: 62, E: 50, O: 50 }, { ...DEF, feePct: 30 })[0]; // 0.5*0.7/0.38 = 0.92
  eq(r.status, 'skip'); eq(r.reason, '傾斜但 EV ≤ 0');
});
test('固定倍數模式：EV = 0.5x − 1；x ≤ 2 一律跳過', () => {
  const f195 = C.strategyB({ S: 30, B: 70, E: 50, O: 50 }, { ...DEF, oddsMode: 'fixed', fixedOdds: 1.95 })[0];
  eq(f195.status, 'skip'); near(f195.evPct, -0.025);
  ok(/S30\/B70 傾斜但 EV ≤ 0/.test(C.hintText(C.strategyB({ S: 30, B: 70, E: 50, O: 50 }, { ...DEF, oddsMode: 'fixed', fixedOdds: 1.95 }))));
  const f22 = C.strategyB({ S: 30, B: 70, E: 50, O: 50 }, { ...DEF, oddsMode: 'fixed', fixedOdds: 2.2 })[0];
  eq(f22.status, 'bet'); near(f22.evPct, 0.1);
  eq(C.strategyB({ S: 48, B: 52, E: 50, O: 50 }, { ...DEF, oddsMode: 'fixed', fixedOdds: 3 })[0].status, 'skip', '未傾斜也跳過');
});
test('缺比例 → 辨識不全提示', () => {
  eq(C.hintText(C.strategyB({}, DEF)), '⚠️ 辨識不全：缺 S/B/E/O 比例（' + C.REMINDER + '）');
  const h = C.hintText(C.strategyB({ S: 35, B: 65 }, DEF));
  ok(h.startsWith('⚠️ 辨識不全：缺 E/O 比例｜✅ 押 S 300'), h);
});
test('比例加總不是 100 → 比例異常', () => {
  const b = C.strategyB({ S: 46, B: 64, E: 45, O: 55 }, DEF);
  eq(b[0].status, 'bad'); ok(/比例異常 S46\+B64≠100/.test(C.hintText(b)));
});
test('兩邊都推薦但預算只夠一單位 → 跳過', () => {
  const b = C.strategyB({ S: 30, B: 70, E: 30, O: 70 }, { ...DEF, budget: 10, unit: 10 });
  ok(b.every(r => r.status === 'skip' && r.reason === '預算不足一個下注單位'));
});

console.log('設定防呆');
test('壞值回預設、賠率模式只接受 dynamic/fixed', () => {
  const r = C.sanitizeSettingsDetailed({ feePct: 'abc', budget: 2000, unit: 5000, skewLow: 70, oddsMode: 'weird', fixedOdds: 0 });
  eq(r.settings.feePct, 0); eq(r.settings.budget, 2000); eq(r.settings.unit, 10); eq(r.settings.skewLow, 46);
  eq(r.settings.oddsMode, 'dynamic'); eq(r.settings.fixedOdds, 1.95);
  ok(['feePct', 'unit', 'skewLow', 'oddsMode', 'fixedOdds'].every(k => r.fixed.includes(k)));
  eq(C.sanitizeSettings({ oddsMode: 'fixed' }).oddsMode, 'fixed');
});
test('null / 非物件 → 全預設', () => { eq(C.sanitizeSettings(null), DEF); eq(C.sanitizeSettings('x'), DEF); });

console.log('Parser（依真實截圖轉寫）');
test('real-1：Live Text 逐行，格下為下注金額、橫幅含逗號金額、餘額 87.37k', () => {
  const r = C.parseText(fixture('real-1-liveText.txt'));
  eq(r.pool, 1140684); eq(r.players, 138); eq(r.countdown, 6);
  eq(r.pct, { S: 46, B: 54, E: 45, O: 55 });
  eq(r.past, past('BE14 BE22 SO5 SO9 SO7 BO19 SO13 BE16 BE18 SO7'));
  eq(r.warnings, []);
});
test('real-2：標籤與百分比交錯、O 被讀成 0、往期字母拆行', () => {
  const r = C.parseText(fixture('real-2-columns.txt'));
  eq(r.pool, 690076); eq(r.players, 98); eq(r.countdown, 12);
  eq(r.pct, { S: 51, B: 49, E: 43, O: 57 });
  eq(r.past, past('SO5 SO11 BE20 SE12 BE14 SO3 BO17 SE8 BO21 SE6'));
});
test('real-3：順序打亂、沒有「往期」字樣、往期字母黏號碼', () => {
  const r = C.parseText(fixture('real-3-scrambled.txt'));
  eq(r.pool, 860376); eq(r.players, 112); eq(r.countdown, 11);
  eq(r.pct, { S: 51, B: 49, E: 43, O: 57 });
  eq(r.past, past('SE8 BO15 SO11 BE22 SE4 BO21 SO9 BE14 SE10 BO23'));
});
test('real-4：聊天室疊在上方、徽章上的 % 沒被辨識（只剩 47 53 46 54）', () => {
  const r = C.parseText(fixture('real-4-chat-overlay.txt'));
  eq(r.pct, { S: 47, B: 53, E: 46, O: 54 });
  eq(r.countdown, 35); eq(r.pool, 109565); eq(r.players, 19);
  eq(r.past, past('BE16 BO15 SO13 SE10 BE14 BE14 BE16 SO13 SO1 BO23'));
  eq(r.warnings, []);
});
test('real-4＋上一則 LuckyHint 通知橫幅：不再讀成 S46/B9、倒數 6s', () => {
  const r = C.parseText(fixture('real-4-with-banner.txt'));
  eq(r.pct, { S: 47, B: 53, E: 46, O: 54 }); eq(r.countdown, 35);
});
test('混進雜訊 % 時用 S+B=100、E+O=100 配對', () => {
  eq(C.parseText('任務 9% S B E O 47% 53% 46% 54%').pct, { S: 47, B: 53, E: 46, O: 54 });
  eq(C.parseText('S B E 0\n47%\n53\n46%\n54').pct, { S: 47, B: 53, E: 46, O: 54 });
  eq(C.parseText('SBEO 47 53 46 54').pct, { S: 47, B: 53, E: 46, O: 54 });
});
test('裸數字加總不是 100 就不硬配（號碼格的 0 不會被當比例）', () => {
  eq(C.parseText('S B E O\n0 1 2 3 4 5 6\n0 0 0 0').pct, { S: null, B: null, E: null, O: null });
});
console.log('Parser：iOS 辨識變形（以 real-4 為底，只改 S/B/E/O 面板那幾行）');
const P4 = { S: 47, B: 53, E: 46, O: 54 };
[
  ['variant-misread.txt', '錯字：5З%（西里爾 З）、S4%（5→S）'],
  ['variant-pct-as-9.txt', '% 被讀成 9 或 °：479、53°、549'],
  ['variant-split.txt', '53 被拆成「5」「3」'],
  ['variant-order-labeled.txt', '順序變成 E O S B（有標籤）'],
  ['variant-interleaved-rows.txt', '兩列：S B / 47% 46% / E O / 53% 54%'],
  ['variant-letters-misread.txt', '標籤 S→5、B→8、O→0'],
  ['variant-separate-lines.txt', '數字與 % 分行、中間有空行'],
  ['variant-banner-simplified.txt', '通知中心橫幅（簡體 倒数/封盘）＋錯字'],
].forEach(([f, why]) => test(f + '：' + why, () => {
  const r = C.parseText(fixture(f));
  eq(r.pct, P4); eq(r.countdown, 35); eq(r.pool, 109565);
  eq(r.past.length, 10);
}));
test('variant-b-missing：B 完全沒讀到，但 S 有標籤 → 用 100−S 補並警告', () => {
  const r = C.parseText(fixture('variant-b-missing.txt'));
  eq(r.pct, P4); ok(r.warnings.includes('B 由 100−S 推算'), r.warnings.join());
});
test('variant-53-dropped：沒標籤又少一個 → 只給 E/O，不猜 S/B 方向', () => {
  const r = C.parseText(fixture('variant-53-dropped.txt'));
  eq(r.pct, { S: null, B: null, E: 46, O: 54 });
  eq(C.hintText(C.strategyB(r.pct, DEF)), '⚠️ 辨識不全：缺 S/B 比例｜✅ 押 E 300｜比例 46%｜估 EV +9%（' + C.REMINDER + '）');
});
test('同一個數字不會同時給兩個字母', () => {
  const r = C.parseText('S B E O\n50%\n50%');
  const vals = Object.values(r.pct).filter(v => v !== null);
  ok(vals.length <= 2, JSON.stringify(r.pct));
});
test('交錯順序（47 46 53 54）依配對而非位置', () => eq(C.parseText('47% 46% 53% 54%').pct, P4));
test('優先剛好 100 的配對（47+54=101 不會搶走 47+53）', () => eq(C.parseText('S B E O 47% 46% 54% 53%').pct, P4));
test('倒數有多個候選時取單獨一行的', () => eq(C.parseText('Lv.7 升級剩 9s 內\n35s\nS 47% B 53% E 46% O 54%').countdown, 35));
test('往期字母與號碼分兩串也能對上', () => {
  const r = C.parseText('往期\nNew\nBE SO SE BO\n14 5 8 19');
  eq(r.past, past('BE14 SO5 SE8 BO19'));
});
test('字母與號碼不一致的往期丟掉', () => eq(C.parseText('往期 BE 5 SO 7').past, past('SO7')));
test('有「獎池」關鍵字時以關鍵字為準（貼文字用）', () => eq(C.parseText('獎池 1,234,567 某玩家 獲得 9,999,999').pool, 1234567));
test('全形數字正規化', () => eq(C.parseText('１２３４５６ Ｓ ４０％').pool, 123456));
test('空字串不爆炸', () => {
  const r = C.parseText('');
  eq(r.pool, null); eq(r.past, []); eq(r.pct, { S: null, B: null, E: null, O: null });
});

console.log('端到端：截圖文字 → 提示');
test('real-1（S46/B54、E45/O55）→ 預設 46/54 兩組都押冷門；舊門檻 38/62 則跳過', () => {
  const pct = C.parseText(fixture('real-1-liveText.txt')).pct;
  eq(C.hintText(C.strategyB(pct, DEF)), '✅ 押 S 150｜比例 46%｜估 EV +9%；押 E 150｜比例 45%｜估 EV +11%（' + C.REMINDER + '）');
  eq(C.hintText(C.strategyB(pct, { ...DEF, skewLow: 38, skewHigh: 62 })), '⛔ 跳過（S46/B54、E45/O55 未傾斜）（' + C.REMINDER + '）');
});
test('real-4（含舊通知橫幅）→ S47 未達、押 E，沒有辨識不全', () => {
  eq(runHint(fixture('real-4-with-banner.txt')), '✅ 押 E 300｜比例 46%｜估 EV +9%（' + C.REMINDER + '）｜倒數 35s');
});
test('新提醒文字「EV 假設開獎 50%，尚未驗證」的橫幅被截到、在任何位置斷行 → 50% 不會被當成比例', () => {
  const base = fixture('real-4-with-banner.txt').replace(/\r\n/g, '\n');
  const want = C.parseText(base).pct;
  const banner = '⚠️ 辨識不全：缺 S/B 比例（' + C.REMINDER + '）';
  for (let cut = 1; cut < banner.length; cut++) {
    const t = base.replace('LuckyHint\n', 'LuckyHint\n' + banner.slice(0, cut) + '\n' + banner.slice(cut) + '\n');
    eq(C.parseText(t).pct, want, '斷在第 ' + cut + ' 字');
  }
  eq(C.parseText(base.replace('LuckyHint\n', 'LuckyHint\n（EV 假設開獎\n50%，尚未驗證）\n')).pct, want);
});
test('skewed → 押 S 150、押 O 150', () => {
  const h = C.hintText(C.strategyB(C.parseText(fixture('skewed-synthetic.txt')).pct, DEF));
  eq(h, '✅ 押 S 150｜比例 35%｜估 EV +43%；押 O 150｜比例 34%｜估 EV +47%（' + C.REMINDER + '）');
});

console.log('Scriptable 腳本');
function runHint(param) {
  const ctx = { args: { shortcutParameter: param }, module: { exports: {} } };
  vm.runInNewContext(hintScript, ctx);
  return ctx.module.exports.output;
}
test('LuckyHint.js 內嵌的 core 與 core.js 同步', () => {
  const core = readFileSync(join(here, '..', 'core.js'), 'utf8').replace(/\r\n/g, '\n');
  ok(hintScript.replace(/\r\n/g, '\n').includes(core), '請執行 node scripts/build-scriptable.mjs');
});
test('辨識不全 → 原文存進 Scriptable 文件夾、通知帶版本號（iCloud 失敗就改存本機）', () => {
  const files = {};
  const mk = (dir, fail) => ({
    documentsDirectory: () => dir, joinPath: (a, b) => a + '/' + b,
    writeString: (p, s) => { if (fail) throw new Error('no iCloud'); files[p] = s; },
  });
  const ctx = { args: { shortcutParameter: 'S B E O\n47%' }, module: { exports: {} },
    FileManager: { iCloud: () => mk('/icloud', true), local: () => mk('/local', false) } };
  vm.runInNewContext(hintScript, ctx);
  const out = ctx.module.exports.output;
  ok(out.includes('原文存於 Scriptable/LuckyHint-last-fail.txt') && out.includes('｜v' + C.VERSION), out);
  ok(files['/local/LuckyHint-last-fail.txt'].includes('=== 辨識原文 ===\nS B E O\n47%'));
  ok(files['/local/LuckyHint-last-ocr.txt'], '每次都存最近一次');
  ok(!runHint(fixture('real-4-chat-overlay.txt')).includes('原文'), '成功時不加尾巴');
});
test('捷徑文字 → 一行提示（含倒數）', () => {
  eq(runHint(fixture('real-1-liveText.txt')), '✅ 押 S 150｜比例 46%｜估 EV +9%；押 E 150｜比例 45%｜估 EV +11%（' + C.REMINDER + '）｜倒數 6s');
  ok(runHint(fixture('skewed-synthetic.txt')).startsWith('✅ 押 S 150'));
  ok(runHint('').startsWith('⚠️ 辨識不全：缺 S/B/E/O 比例'));
  ok(!runHint('x').includes('\n'), '只有一行');
});

console.log('策略 A（手動區）');
function stateWith(odds, pool) { const s = C.emptyState(); s.pool = pool; Object.entries(odds).forEach(([n, o]) => { s.odds[+n] = o; }); return s; }
test('配注依 1/賠率、單位取整', () => {
  const al = C.allocate([{ n: 12, odds: 61, eff: 61 }, { n: 13, odds: 63, eff: 63 }], 1000, 10);
  eq(al.bets.map(b => b.amount), [510, 490]); near(al.coverage, 0.148);
});
test('溢價 ≥ 2.5 倍且獎池達標 → 推薦；獎池不足 → 跳過', () => {
  eq(C.strategyA(stateWith({ 12: 61, 13: 63, 10: 16 }, 500000), DEF).picks.map(p => p.n), [12, 13]);
  eq(C.strategyA(stateWith({ 12: 61 }, 299999), DEF).status, 'skip');
});

console.log('歷史紀錄');
const P0 = past('BE14 BE22 SO5 SO9 SO7 BO19');
function entryWith(pct, prev, now) {
  const b = C.strategyB(pct, DEF);
  return C.makeEntry({ pool: 100000, pct, past: prev }, b, now || new Date(2026, 11, 14, 16, 23, 0));
}
test('makeEntry 記錄建議、傾斜、往期', () => {
  const e = entryWith({ S: 35, B: 65, E: 50, O: 50 }, P0);
  eq(e.ts, '2026-12-14 16:23:00'); eq(e.tilted, true); eq(e.bSides.map(b => [b.side, b.amount]), [['S', 300]]);
  eq(e.prevResults.length, 6);
});
test('自動補登：往期往後移一格，最新那筆就是本局開獎', () => {
  const e = entryWith({ S: 35, B: 65, E: 50, O: 50 }, P0);
  const n = C.autoSettle([e], past('SO3 BE14 BE22 SO5 SO9 SO7 BO19'));
  eq(n, 1); eq(e.result, 3); eq(e.resultSrc, 'auto');
});
test('自動補登：中間隔了好幾局也找得到', () => {
  const e = entryWith({ S: 35, B: 65, E: 50, O: 50 }, P0);
  C.autoSettle([e], past('SE8 BO17 SO3 BE14 BE22 SO5 SO9'));
  eq(e.result, 3);
});
test('自動補登：同一局（往期沒動）不補、對不上不補', () => {
  const e = entryWith({ S: 35, B: 65, E: 50, O: 50 }, P0);
  eq(C.autoSettle([e], P0), 0); eq(e.result, null);
  eq(C.autoSettle([e], past('SO3 BE16 BE22 SO5')), 0);
});
test('同一局重複解析只保留最新判斷', () => {
  let list = [];
  list = C.upsertEntry(list, entryWith({ S: 40, B: 60, E: 50, O: 50 }, P0));
  list = C.upsertEntry(list, entryWith({ S: 35, B: 65, E: 50, O: 50 }, P0));
  eq(list.length, 1); eq(list[0].pct.S, 35);
  list = C.upsertEntry(list, entryWith({ S: 50, B: 50, E: 50, O: 50 }, past('SO3 BE14 BE22 SO5')));
  eq(list.length, 2);
});
test('統計：建議次數、命中率、估算盈虧、傾斜頻率', () => {
  const e1 = entryWith({ S: 35, B: 65, E: 50, O: 50 }, P0);       // 押 S 300，倍數 1/0.35
  const e2 = entryWith({ S: 50, B: 50, E: 34, O: 66 }, past('SO3 BE14 BE22')); // 押 E 300，倍數 1/0.34
  const e3 = entryWith({ S: 48, B: 52, E: 49, O: 51 }, past('SE8 SO3 BE14')); // 未傾斜
  e1.result = 3; e2.result = 15; e3.result = 8;
  const st = C.computeStats([e1, e2, e3]);
  eq(st.rounds, 3); near(st.tiltRate, 2 / 3); eq(st.bCalls, 2); eq(st.bSettled, 2); eq(st.bHits, 1); near(st.bHitRate, 0.5);
  near(st.bPnl, 300 * (1 / 0.35 - 1) - 300, 1e-6); eq(st.bInvested, 600);
  const csv = C.toCsv([e1, e2, e3]);
  eq(csv.split('\r\n').length, 4); ok(csv.includes('2026-12-14 16:23:00'));
});
test('歷史資料防呆：壞資料剔除、v1 舊紀錄可讀', () => {
  eq(C.sanitizeHistory('garbage'), []);
  eq(C.sanitizeHistory([null, { id: 1 }, { id: 'a', ts: 't', result: 99 }]).length, 0);
  const v1 = C.sanitizeHistory([{ id: 'a', ts: 't', pool: 1, picks: [{ n: 12, odds: 61, eff: 61, amount: 500 }], total: 500, bSides: [{ pair: 'S/B', side: 'S', share: 35 }], result: 12 }]);
  eq(v1.length, 1); eq(v1[0].resultSrc, 'manual'); eq(v1[0].prevResults, []);
  const st = C.computeStats(v1); eq(st.hits, 1); eq(st.bHits, 1);
});

console.log('往期列容錯');
test('variant-past-misread：往期 B→8、S→5/$、O→0/o 仍讀得出，比例不受影響', () => {
  const r = C.parseText(fixture('variant-past-misread.txt'));
  eq(r.past, past('BE14 BE22 SO5 SO9 SO7 BO19 SO13 BE16 BE18 SO7'));
  eq(r.pct, { S: 46, B: 54, E: 45, O: 55 });
});
test('號碼格的「5 0 6」「8 0 9」不會被當成往期（字母與號碼不一致）', () => {
  eq(C.parseText('4\n0\n5\n0\n6\n0\n8\n0\n9').past, []);
});

console.log('每局記錄：同局去重、往期位移補登');
const R1 = past('BE14 BE22 SO5 SO9 SO7 BO19 SO13 BE16 BE18 SO7');
const shiftIn = (news, base) => past(news).concat(base).slice(0, 10);
test('pastShift：下一局位移 1、漏記兩局位移 3、同一局 0 → null', () => {
  eq(C.pastShift(R1, shiftIn('SE8', R1)), 1);
  eq(C.pastShift(R1, shiftIn('SE8 BO17 SO3', R1)), 3);
  eq(C.pastShift(R1, R1), null);
  ok(C.samePast(R1, R1));
  ok(!C.samePast(R1, shiftIn('SE8', R1)));
});
test('pastShift：OCR 錯一格（16→18）仍對得上；少讀一筆（錯位）或無關的往期 → 留空', () => {
  const misread = shiftIn('SE8', R1); misread[8] = { n: 18, code: 'BE' };
  eq(C.pastShift(R1, misread), 1);
  const dropped = shiftIn('SE8', R1); dropped.splice(4, 1);     // 中間漏一筆 → 後半錯位
  eq(C.pastShift(R1, dropped), null);
  eq(C.pastShift(R1, past('SE0 SE2 SE4 SE6 SE8 SE10 SE12 BE14 BE16 BE18')), null);
  eq(C.pastShift(R1.slice(0, 3), shiftIn('SE8', R1)), null, '太短不判斷');
});
test('pastShift：重複的往期（兩種位移都對得上）→ 看不出來就留空', () => {
  const rep = past('BE14 BE14 BE14 BE14 BE14 BE14');
  eq(C.pastShift(rep, past('BE14 BE14 BE14 BE14 BE14 BE14 BE14 BE14')), null);
});
const T0 = new Date(2026, 11, 14, 16, 0, 0);
const at = (min) => new Date(T0.getTime() + min * 60000);
function logOnce(log, pct, prev, min) {
  return C.logRound(log, { pct, past: prev }, C.strategyB(pct, DEF), at(min || 0));
}
test('同一局觸發三次 → 一筆，觸發次數 3；缺的比例由後來的讀數補上', () => {
  let r = logOnce([], { S: 35, B: 65, E: null, O: null }, R1, 0);
  eq(r.status, 'new');
  r = logOnce(r.log, { S: 35, B: 65, E: 48, O: 52 }, R1, 0.2);
  eq(r.status, 'dup');
  r = logOnce(r.log, { S: 35, B: 65, E: 48, O: 52 }, R1, 0.4);
  eq(r.log.length, 1); eq(r.log[0].seen, 3);
  eq(r.log[0].pct, { S: 35, B: 65, E: 48, O: 52 });
  eq(r.log[0].advice.map(a => [a.pair, a.status, a.side]), [['S/B', 'bet', 'S'], ['E/O', 'skip', 'E']]);
  eq(r.log[0].ts, '2026-12-14 16:00:00'); eq(r.log[0].tsLast, '2026-12-14 16:00:24');
  ok(!r.log[0].pctConflict);
});
test('同一局兩次比例都完整卻不同 → 保留第一次並標記，統計略過', () => {
  let r = logOnce([], { S: 35, B: 65, E: 48, O: 52 }, R1);
  r = logOnce(r.log, { S: 38, B: 62, E: 48, O: 52 }, R1);
  eq(r.log.length, 1); eq(r.log[0].pct.S, 35); ok(r.log[0].pctConflict);
  r = logOnce(r.log, { S: 50, B: 50, E: 50, O: 50 }, shiftIn('SE8', R1));
  const st = C.oddsStats(r.log);
  eq(st.settled, 1); eq(st.conflicts, 1); eq(st.used, 0);
});
test('往期讀不到 4 筆 → 不記錄', () => {
  const r = logOnce([], { S: 35, B: 65, E: 48, O: 52 }, past('BE14 BE22 SO5'));
  eq(r.status, 'skip'); eq(r.log.length, 0);
});
test('下一局的最新往期＝上一局開獎；漏記一局時用位移對回去，漏掉的那局不硬造', () => {
  let r = logOnce([], { S: 35, B: 65, E: 48, O: 52 }, R1, 0);
  const R2 = shiftIn('SE8', R1);
  r = logOnce(r.log, { S: 60, B: 40, E: 50, O: 50 }, R2, 1);
  eq(r.settled, 1); eq(r.log[0].outcome, { n: 8, code: 'SE' }); eq(r.log[0].shift, 1);
  // 第 3 局沒觸發；第 4 局的往期多了兩筆
  const R4 = shiftIn('BO17 SO3', R2);
  r = logOnce(r.log, { S: 50, B: 50, E: 50, O: 50 }, R4, 3);
  eq(r.settled, 1); eq(r.log[1].outcome, { n: 3, code: 'SO' }); eq(r.log[1].shift, 2);
  eq(r.log.length, 3); eq(r.log[2].outcome, null);
  // 同一局再觸發不會改動已補登的結果
  r = logOnce(r.log, { S: 50, B: 50, E: 50, O: 50 }, R4, 3.2);
  eq(r.log.length, 3); eq(r.log[0].outcome.n, 8); eq(r.log[1].outcome.n, 3);
});
test('往期讀歪（中間漏一筆）→ 開獎留空，不猜', () => {
  let r = logOnce([], { S: 35, B: 65, E: 48, O: 52 }, R1, 0);
  const bad = shiftIn('SE8', R1); bad.splice(3, 1);
  r = logOnce(r.log, { S: 50, B: 50, E: 50, O: 50 }, bad, 1);
  eq(r.settled, 0); eq(r.log[0].outcome, null); eq(r.log.length, 2);
});
test('sanitizeLog：壞資料剔除', () => {
  eq(C.sanitizeLog('x'), []);
  eq(C.sanitizeLog([null, { ts: 1 }, { ts: 'a', past: [{ n: 5, code: 'BE' }], outcome: { n: 30 } }]).map(e => [e.past.length, e.outcome]), [[0, null]]);
});

console.log('冷門勝率統計');
// 造 n 局：冷門比例 ratio%（S/B 與 E/O 都一樣），其中 winS 局 S 贏、winE 局 E 贏；工具建議押 S
function synth(n, ratio, winsSB, winsEO, bet) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const sWin = i < winsSB, eWin = i < winsEO;
    // 找一個同時滿足 S/B 與 E/O 結果的號碼
    let num = 0; while (!((num <= 13) === sWin && (num % 2 === 0) === eWin)) num++;
    out.push({ pct: { S: ratio, B: 100 - ratio, E: ratio, O: 100 - ratio }, outcome: { n: num, code: C.codeOf(num) },
      advice: [{ pair: 'S/B', status: bet ? 'bet' : 'skip', side: 'S' }, { pair: 'E/O', status: 'skip', side: 'E' }] });
  }
  return out;
}
test('Wilson 95% 區間', () => {
  const ci = C.wilson(5, 10); near(ci[0], 0.2366, 1e-4); near(ci[1], 0.7634, 1e-4);
  eq(C.wilson(0, 0), null);
});
test('勝率、平均比例、押冷門每 100 回報、照建議押', () => {
  const st = C.oddsStats(synth(10, 40, 5, 4, true));
  const sb = st.pairs['S/B'], eo = st.pairs['E/O'];
  eq([sb.n, sb.wins], [10, 5]); near(sb.rate, 0.5); near(sb.avgRatio, 0.4);
  near(sb.retPer100, (5 * 1.5 - 5) / 10 * 100);          // +25
  near(sb.fairPer100, (0.5 / 0.4 - 1) * 100);             // +25
  eq([eo.n, eo.wins], [10, 4]); near(eo.retPer100, (4 * 1.5 - 6) / 10 * 100); // 0
  eq(st.pooled.n, 20); eq(st.pooled.wins, 9);
  eq(st.tool.n, 10); near(st.tool.retPer100, 25);
  eq(st.verdict.code, 'insufficient');
});
test('50/50 的局沒有冷門 → 不算樣本；未開獎不算', () => {
  const recs = [{ pct: { S: 50, B: 50, E: 50, O: 50 }, outcome: { n: 3 }, advice: [] }, { pct: { S: 40, B: 60, E: 50, O: 50 }, outcome: null, advice: [] }];
  const st = C.oddsStats(recs);
  eq([st.rounds, st.settled, st.used, st.pooled.n], [2, 1, 0, 0]);
});
test('結論：< 100 局資料不足；冷門贏 50% → 公平；贏得跟比例一樣 → 沒有優勢；分不開 → 繼續記錄', () => {
  eq(C.oddsStats(synth(99, 30, 50, 50)).verdict.code, 'insufficient');
  eq(C.oddsStats(synth(400, 30, 200, 200)).verdict.code, 'fair');
  eq(C.oddsStats(synth(400, 30, 120, 120)).verdict.code, 'ratio');
  eq(C.oddsStats(synth(100, 47, 48, 48)).verdict.code, 'inconclusive');
  ok(/負 EV/.test(C.oddsStats(synth(400, 40, 100, 100)).verdict.text), '比比例還差');
});
test('區間分不開時，逐局似然比夠強也能下結論', () => {
  // 300 局 S/B 45%、冷門贏 50%（區間含 45% 也含 50%？），似然比幫忙判斷
  const st = C.oddsStats(synth(300, 45, 150, 150));
  ok(['fair', 'inconclusive'].includes(st.verdict.code));
  ok(st.pooled.llr > 0, '偏向公平');
});
test('統計文字含結論、樣本數、區間、回報', () => {
  const t = C.oddsStatsText(C.oddsStats(synth(10, 40, 5, 4, true)));
  ok(t.startsWith('結論：資料不足'), t);
  ok(t.includes('S/B：冷門贏 5/10 = 50%（95% 區間 23.7%~76.3%）'), t);
  ok(t.includes('一律押冷門（回報 1/比例）：每 100 實際 +25，若公平應為 +25'), t);
  ok(t.includes('照工具建議押（10 次'), t);
});
test('記錄 CSV 匯出 → 匯入（網頁用）統計一致', () => {
  let r = logOnce([], { S: 35, B: 65, E: 48, O: 52 }, R1, 0);
  r = logOnce(r.log, { S: 60, B: 40, E: 34, O: 66 }, shiftIn('SE8', R1), 1);
  r = logOnce(r.log, { S: 50, B: 50, E: 50, O: 50 }, shiftIn('BO17 SE8', R1), 2);
  const csv = C.logToCsv(r.log);
  ok(csv.split('\r\n')[1].includes('押 S 300,跳過,8,SE,1'), csv);
  const back = C.parseLogCsv('﻿' + csv);
  eq(back.length, 3);
  eq(JSON.stringify(C.oddsStats(back)), JSON.stringify(C.oddsStats(r.log)));
  eq(C.parseLogCsv('a,b\n1,2'), null, '欄名不對');
});
test('網頁歷史紀錄也能套同一套統計', () => {
  const e = entryWith({ S: 35, B: 65, E: 50, O: 50 }, P0); e.result = 3;
  const st = C.oddsStats(C.historyToRecords([e]));
  eq(st.pairs['S/B'].wins, 1); eq(st.tool.n, 1); eq(st.pairs['E/O'].n, 0);
});

console.log('Scriptable：記錄檔');
function memFs() {
  const files = {};
  const fm = {
    documentsDirectory: () => '/icloud', joinPath: (a, b) => a + '/' + b,
    fileExists: (p) => p in files, readString: (p) => files[p], writeString: (p, s) => { files[p] = s; },
  };
  return { files, FileManager: { iCloud: () => fm, local: () => fm } };
}
function runHintFs(fs, param) {
  const ctx = { args: { shortcutParameter: param }, module: { exports: {} }, FileManager: fs.FileManager };
  vm.runInNewContext(hintScript, ctx);
  return ctx.module.exports.output;
}
test('捷徑執行 → 寫 LuckyHint-log.json、通知尾巴「已記錄 N 局」；同局去重；下一局補登開獎', () => {
  const fs = memFs();
  const t1 = fixture('real-1-liveText.txt');
  ok(runHintFs(fs, t1).endsWith('｜倒數 6s｜已記錄 1 局'));
  ok(runHintFs(fs, t1).endsWith('｜已記錄 1 局'), '同一局');
  const t2 = t1.replace(/往期\r?\n/, '往期\nSE\n8\n').replace('46%', '36%').replace('54%', '64%');
  const out2 = runHintFs(fs, t2);
  ok(out2.startsWith('✅ 押 S 150') && out2.endsWith('｜已記錄 2 局'), out2);
  const log = JSON.parse(fs.files['/icloud/LuckyHint-log.json']);
  eq(log.length, 2); eq(log[0].seen, 2); eq(log[0].outcome, { n: 8, code: 'SE' }); eq(log[1].advice[0].status, 'bet');
});
test('記錄檔壞掉 → 不覆寫，通知提醒', () => {
  const fs = memFs(); fs.files['/icloud/LuckyHint-log.json'] = '{壞';
  ok(runHintFs(fs, fixture('real-1-liveText.txt')).endsWith('｜記錄檔讀不到，這局未記錄'));
  eq(fs.files['/icloud/LuckyHint-log.json'], '{壞');
});
test('往期讀不到 → 不記錄、通知不加尾巴', () => {
  const fs = memFs();
  ok(!runHintFs(fs, 'S B E O 47% 53% 46% 54%').includes('已記錄'));
  ok(!('/icloud/LuckyHint-log.json' in fs.files));
});

console.log(`\n通過 ${pass}，失敗 ${fail}`);
process.exit(fail ? 1 : 0);

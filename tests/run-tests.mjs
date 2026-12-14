// 執行：node tests/run-tests.mjs
// 從 index.html 擷取 CORE:BEGIN ~ CORE:END 的純函式核心，在 vm 裡測試（不需 npm）。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(here, '..', 'index.html'), 'utf8');
const m = html.match(/\/\* ===== CORE:BEGIN[\s\S]*?\*\/([\s\S]*?)\/\* ===== CORE:END/);
if (!m) { console.error('找不到 CORE 區段'); process.exit(1); }
const C = vm.runInNewContext(m[1] + '\nLuckyCore;', {});
const fixture = (name) => readFileSync(join(here, 'fixtures', name), 'utf8');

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

console.log('組合數與標準賠率');
test('組合數加總 = 1000', () => eq(C.COMBOS.reduce((s, c) => s + c, 0), 1000));
test('組合數與暴力枚舉一致', () => {
  const cnt = new Array(28).fill(0);
  for (let a = 0; a < 10; a++) for (let b = 0; b < 10; b++) for (let c = 0; c < 10; c++) cnt[a + b + c]++;
  eq(Array.from(C.COMBOS), cnt);
});
test('標準賠率 = 1000/組合數', () => {
  near(C.STD_ODDS[0], 1000); near(C.STD_ODDS[13], 1000 / 75); near(C.STD_ODDS[10], 1000 / 63);
});

console.log('配注');
test('依 1/賠率 比例分配、單位取整、總額不超過預算', () => {
  const al = C.allocate([{ n: 12, odds: 61, eff: 61 }, { n: 13, odds: 63, eff: 63 }], 1000, 10);
  eq(al.total, 1000);
  ok(al.bets.every(b => b.amount % 10 === 0), '金額要是 10 的倍數');
  eq(al.bets.map(b => b.amount), [510, 490]);
  near(al.coverage, (73 + 75) / 1000);
  const exp = 0.073 * 510 * 61 + 0.075 * 490 * 63;
  near(al.expReturn, exp, 1e-6); near(al.ev, exp - 1000, 1e-6);
});
test('各號回報接近均衡', () => {
  const al = C.allocate([{ n: 10, odds: 40, eff: 40 }, { n: 14, odds: 50, eff: 50 }, { n: 16, odds: 45, eff: 45 }], 1000, 10);
  const pays = al.bets.map(b => b.payout);
  ok(Math.max(...pays) - Math.min(...pays) <= 50 * 10, '回報差距不超過一單位×最高賠率');
});
test('預算不足一單位時總額為 0', () => {
  const al = C.allocate([{ n: 12, odds: 61, eff: 61 }], 5, 10);
  eq(al.total, 0);
});
test('空清單', () => eq(C.allocate([], 1000, 10).total, 0));

console.log('策略 A');
function stateWith(odds, pool) {
  const s = C.emptyState(); s.pool = pool;
  Object.entries(odds).forEach(([n, o]) => { s.odds[+n] = o; });
  return s;
}
test('溢價 ≥ 2.5 倍且獎池達標 → 下注', () => {
  const r = C.strategyA(stateWith({ 12: 61, 13: 63, 10: 16, 14: 12 }, 500000), DEF);
  eq(r.status, 'bet'); eq(r.picks.map(p => p.n), [12, 13]);
});
test('獎池 < 30 萬 → 跳過', () => {
  const r = C.strategyA(stateWith({ 12: 61 }, 299999), DEF);
  eq(r.status, 'skip'); ok(/門檻/.test(r.reasons[0]));
});
test('獎池未知且未勾選假設 → 跳過；勾選 → 可下注', () => {
  const s = stateWith({ 12: 61 }, null);
  eq(C.strategyA(s, DEF).status, 'skip');
  s.poolAssumed = true;
  eq(C.strategyA(s, DEF).status, 'bet');
});
test('剛好 2.5 倍算通過、略低不通過', () => {
  const std13 = 1000 / 75;
  eq(C.strategyA(stateWith({ 13: std13 * 2.5 }, 400000), DEF).status, 'bet');
  eq(C.strategyA(stateWith({ 13: std13 * 2.49 }, 400000), DEF).status, 'skip');
});
test('平台抽成會讓原本過門檻的號碼不過', () => {
  const s = stateWith({ 13: 34 }, 400000); // 34/13.33 = 2.55
  eq(C.strategyA(s, DEF).status, 'bet');
  eq(C.strategyA(s, { ...DEF, feePct: 5 }).status, 'skip'); // 32.3/13.33 = 2.42
});
test('擴展區 8~19 也掃描，核心區排前面；7 與 20 不掃', () => {
  const r = C.strategyA(stateWith({ 8: 60, 19: 60, 15: 40, 7: 200, 20: 200 }, 400000), DEF);
  eq(r.picks.map(p => p.n), [15, 8, 19]);
  eq(r.picks.map(p => p.zone), ['core', 'ext', 'ext']);
});
test('EV 扣抽成', () => {
  const r0 = C.strategyA(stateWith({ 13: 60 }, 400000), DEF);
  const r5 = C.strategyA(stateWith({ 13: 60 }, 400000), { ...DEF, feePct: 5 });
  near(r0.alloc.expReturn, 0.075 * 1000 * 60, 1e-6);
  near(r5.alloc.expReturn, 0.075 * 1000 * 57, 1e-6);
});

console.log('策略 B');
test('S 35 / B 65 → 反壓 S', () => {
  const [sb, eo] = C.strategyB({ S: 35, B: 65, E: 47, O: 53 }, DEF);
  eq(sb.status, 'bet'); eq(sb.side, 'S');
  eq(eo.status, 'skip'); ok(/無套利空間/.test(eo.reason));
});
test('邊界 38 / 62 觸發', () => eq(C.strategyB({ S: 62, B: 38, E: 50, O: 50 }, DEF)[0].side, 'B'));
test('39 / 61 → 接近但未達門檻', () => {
  const r = C.strategyB({ S: 39, B: 61, E: 50, O: 50 }, DEF)[0];
  eq(r.status, 'skip'); ok(/未達門檻/.test(r.reason));
});
test('E/O 傾斜反壓', () => eq(C.strategyB({ S: 50, B: 50, E: 70, O: 30 }, DEF)[1].side, 'O'));
test('缺比例 → unknown', () => eq(C.strategyB({ S: null, B: 60 }, DEF)[0].status, 'unknown'));
test('自訂門檻 40/60', () => eq(C.strategyB({ S: 40, B: 60, E: 50, O: 50 }, { ...DEF, skewLow: 40, skewHigh: 60 })[0].status, 'bet'));

console.log('設定防呆');
test('壞值回預設', () => {
  const r = C.sanitizeSettingsDetailed({ feePct: 'abc', premiumMult: -1, budget: 2000, unit: 5000, skewLow: 70, skewHigh: 60 });
  eq(r.settings.feePct, 0); eq(r.settings.premiumMult, 2.5); eq(r.settings.budget, 2000);
  eq(r.settings.skewLow, 38); eq(r.settings.skewHigh, 60); eq(r.settings.unit, 10);
  ok(r.fixed.includes('feePct') && r.fixed.includes('unit'), '要回報被修正的欄位');
});
test('null / 非物件 → 全預設', () => { eq(C.sanitizeSettings(null), DEF); eq(C.sanitizeSettings('x'), DEF); });

console.log('Parser');
const EXPECT_A = [980, 320, 150, 95, 60, 44, 33, 26, 21, 17, 16, 15, 61, 63, 12, 13, 14, 15, 18, 22, 27, 34, 46, 65, 98, 160, 330, 990];
test('iOS 原況文字（號碼/賠率交錯）', () => {
  const r = C.parseText(fixture('sample-interleaved.txt'));
  eq(r.pool, 1286450); eq(r.pct, { S: 46, B: 54, E: 45, O: 55 });
  eq(Array.from(r.odds), EXPECT_A); eq(r.layout, 'interleaved');
});
test('整排號碼、整排賠率（含賠率值等於號碼的陷阱）', () => {
  const r = C.parseText(fixture('sample-rows.txt'));
  eq(r.pool, 856300); eq(r.pct, { S: 35, B: 65, E: 47, O: 53 });
  eq(Array.from(r.odds), [1000, 330, 160, 98, 64, 46, 34, 27, 22, 18, 16, 14, 13, 13, 40, 30, 15, 16, 18, 23, 28, 35, 47, 66, 99, 165, 320, 1010]);
  eq(r.layout, 'rows');
});
test('Tesseract 風格雜訊、無逗號獎池、缺一格', () => {
  const r = C.parseText(fixture('sample-noisy.txt'));
  eq(r.pool, 1286450); eq(r.pct, { S: 46, B: 54, E: 45, O: 55 });
  const exp = EXPECT_A.slice(); exp[25] = null;
  eq(Array.from(r.odds), exp);
  ok(r.warnings.some(w => /1 格/.test(w)), '要警告缺格');
});
test('全形數字與 % 正規化', () => {
  const r = C.parseText('獎池 ３２０，０００ Ｓ ４０％ B 60% E 50% O 50%');
  eq(r.pool, 320000); eq(r.pct.S, 40);
});
test('空字串不爆炸', () => {
  const r = C.parseText('');
  eq(r.pool, null); eq(r.odds.filter(x => x !== null).length, 0);
});
test('確認表標黃：缺格、低於 0.3 倍', () => {
  const s = C.emptyState(); s.odds[13] = 2; s.odds[12] = 61;
  const f = C.validate(s);
  eq(f.cells[13], 'low'); eq(f.cells[12], 'ok'); eq(f.cells[0], 'missing'); eq(f.pool, 'missing');
});
test('S+B 不合 100 標黃', () => {
  const s = C.emptyState(); s.pct = { S: 46, B: 64, E: 45, O: 55 };
  const f = C.validate(s); eq(f.pct.S, 'bad'); eq(f.pct.E, 'ok');
});

console.log('端到端');
test('樣本 1：策略 A 推 12、13；B 無套利', () => {
  const r = C.parseText(fixture('sample-interleaved.txt'));
  const s = C.emptyState(); Object.assign(s, { pool: r.pool, pct: r.pct, odds: r.odds });
  const an = C.analyze(s, DEF);
  ok(an.go); eq(an.a.picks.map(p => p.n), [12, 13]); ok(an.b.every(b => b.status === 'skip'));
});
test('樣本 2：A 推 14、B 推 S', () => {
  const r = C.parseText(fixture('sample-rows.txt'));
  const s = C.emptyState(); Object.assign(s, { pool: r.pool, pct: r.pct, odds: r.odds });
  const an = C.analyze(s, DEF);
  eq(an.a.picks.map(p => p.n), [14]); eq(an.b[0].side, 'S');
});

console.log('歷史紀錄');
test('記錄、結算、統計、CSV', () => {
  const s = stateWith({ 12: 61, 13: 63 }, 500000); s.pct = { S: 35, B: 65, E: 50, O: 50 };
  const an = C.analyze(s, DEF);
  const e1 = C.makeEntry(s, an, new Date(2026, 11, 14, 9, 5, 7));
  eq(e1.ts, '2026-12-14 09:05:07'); eq(e1.total, 1000); eq(e1.bSides.map(b => b.side), ['S']);
  const e2 = JSON.parse(JSON.stringify(e1)); e2.id = 'b';
  e1.result = 13; e2.result = 20;
  const st = C.computeStats([e1, e2]);
  eq(st.settled, 2); eq(st.invested, 2000); near(st.returned, 490 * 63); eq(st.hits, 1); near(st.hitRate, 0.5);
  eq(st.bCalls, 2); eq(st.bHits, 1);
  const csv = C.toCsv([e1, e2]);
  ok(csv.split('\r\n').length === 3, 'CSV 3 行'); ok(csv.includes('2026-12-14 09:05:07'));
});
test('未開獎不計入盈虧', () => {
  const e = { id: 'x', ts: 't', pool: 1, picks: [{ n: 1, odds: 2, eff: 2, amount: 10 }], total: 10, bSides: [], result: null };
  const st = C.computeStats([e]); eq(st.settled, 0); eq(st.unsettled, 1); eq(st.hitRate, null);
});
test('歷史資料防呆：壞資料剔除', () => {
  eq(C.sanitizeHistory('garbage'), []);
  eq(C.sanitizeHistory([null, { id: 1 }, { id: 'a', ts: 't', picks: [], bSides: [], result: 99 }]).length, 0);
  eq(C.sanitizeHistory([{ id: 'a', ts: 't', picks: [], bSides: [], result: 5, total: 0 }]).length, 1);
});

console.log(`\n通過 ${pass}，失敗 ${fail}`);
process.exit(fail ? 1 : 0);

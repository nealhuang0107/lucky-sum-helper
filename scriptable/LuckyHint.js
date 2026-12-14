// Variables used by Scriptable.
// icon-color: yellow; icon-glyph: dice;
/*
 * LuckyHint：給 iOS 捷徑用的一行下注提示（策略 B：大小單雙反壓）
 * 輸入：捷徑「執行程式碼 / Run Script」傳入的文字（從影像擷取文字的結果）
 * 輸出：一行提示文字 → 捷徑接「顯示通知」
 * 只計算與提示，不會自動點擊或下注。
 *
 * ↓↓↓ 你的設定（改這裡就好）↓↓↓
 */
const SETTINGS = {
  budget: 300,         // 單局預算（S/B 與 E/O 都推薦時平分）
  unit: 10,            // 下注單位
  skewLow: 46,         // 冷門方 ≤ 這個 % 才算傾斜
  skewHigh: 54,        // 熱門方 ≥ 這個 % 才算傾斜
  feePct: 0,           // 平台抽成 %（動態模式用）
  oddsMode: 'dynamic', // 'dynamic'＝回報約 1/比例；'fixed'＝固定倍數
  fixedOdds: 1.95      // oddsMode 為 'fixed' 時的倍數
};
/* ↑↑↑ 設定結束 ↑↑↑ */

// ===== CORE:BEGIN（由 scripts/build-scriptable.mjs 從 core.js 自動貼上，請勿手改）=====
const LuckyCore = (function () {
  const module = { exports: {} };
/*
 * 幸運數字 0~27 助手：核心純函式（網頁 index.html 與 Scriptable 腳本共用）
 * - 網頁：<script src="./core.js"> → 全域 LuckyCore
 * - Node / Scriptable：module.exports
 * 修改後請執行 `node scripts/build-scriptable.mjs` 同步 scriptable/LuckyHint.js。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else root.LuckyCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '2.3.1';

  // 三個 0~9 相加的組合數（總和 1000）；標準賠率 = 1000 / 組合數
  var COMBOS = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 63, 69, 73, 75, 75, 73, 69, 63, 55, 45, 36, 28, 21, 15, 10, 6, 3, 1];
  var TOTAL = 1000;
  var STD_ODDS = COMBOS.map(function (c) { return TOTAL / c; });
  var CORE_RANGE = [10, 17];
  var EXT_RANGE = [8, 19];
  var REMINDER = 'EV 假設開獎 50%，尚未驗證';

  var SETTING_SPECS = {
    budget:      { def: 300,    min: 1,    max: 1e9,  label: '單局預算', hint: '策略 B 建議金額總額（兩組都推薦時平分）' },
    unit:        { def: 10,     min: 1,    max: 1e7,  label: '下注單位', hint: '金額取此倍數' },
    skewLow:     { def: 46,     min: 1,    max: 49,   label: '傾斜門檻（冷門 ≤ %）', hint: '策略 B' },
    skewHigh:    { def: 54,     min: 51,   max: 99,   label: '傾斜門檻（熱門 ≥ %）', hint: '策略 B' },
    feePct:      { def: 0,      min: 0,    max: 50,   label: '平台抽成 %', hint: '動態賠率模式的 EV 會扣掉' },
    fixedOdds:   { def: 1.95,   min: 1,    max: 100,  label: '固定倍數 x', hint: '賠率模式＝固定時使用；EV = 0.5x − 1' },
    premiumMult: { def: 2.5,    min: 1,    max: 20,   label: '策略 A 溢價倍數', hint: '手動區用：賠率(扣抽成) ÷ 標準賠率' },
    poolMin:     { def: 300000, min: 0,    max: 1e10, label: '策略 A 獎池門檻', hint: '手動區用' }
  };
  var ODDS_MODES = { dynamic: '動態（1 / 比例）', fixed: '固定倍數' };

  function defaultSettings() {
    var o = {};
    Object.keys(SETTING_SPECS).forEach(function (k) { o[k] = SETTING_SPECS[k].def; });
    o.oddsMode = 'dynamic';
    return o;
  }

  function toNum(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, '').trim());
    return isFinite(n) ? n : null;
  }

  /** 解析失敗或超出範圍的欄位一律回到預設值；回傳 { settings, fixed:[欄位名] } */
  function sanitizeSettingsDetailed(raw) {
    var src = (raw && typeof raw === 'object') ? raw : {};
    var out = {}, fixed = [];
    Object.keys(SETTING_SPECS).forEach(function (k) {
      var spec = SETTING_SPECS[k];
      var v = toNum(src[k]);
      if (v === null || v < spec.min || v > spec.max) {
        if (src[k] !== undefined) fixed.push(k);
        v = spec.def;
      }
      out[k] = v;
    });
    if (out.unit > out.budget) { out.unit = Math.min(SETTING_SPECS.unit.def, out.budget); fixed.push('unit'); }
    if (src.oddsMode !== undefined && !ODDS_MODES[src.oddsMode]) fixed.push('oddsMode');
    out.oddsMode = ODDS_MODES[src.oddsMode] ? src.oddsMode : 'dynamic';
    return { settings: out, fixed: fixed };
  }
  function sanitizeSettings(raw) { return sanitizeSettingsDetailed(raw).settings; }

  function effOdds(odds, feePct) { return odds * (1 - (feePct || 0) / 100); }
  function roundUnit(x, unit) { return Math.floor(x / unit + 1e-9) * unit; }

  /* ================= 策略 B：大小單雙極端反壓（主路徑） ================= */

  /** 押某方的估計回報倍數（含本金） */
  function sideOdds(sharePct, s) {
    if (s.oddsMode === 'fixed') return s.fixedOdds;
    return (1 - s.feePct / 100) / (sharePct / 100);
  }

  /**
   * 回傳兩組判斷：[{ pair:'S/B', keys:['S','B'], status:'bet'|'skip'|'missing'|'bad', a, b,
   *   tilted, side, share, odds, evPct, amount, reason }]
   */
  function strategyB(pct, settings) {
    var s = sanitizeSettings(settings);
    var p = pct || {};
    var res = [['S', 'B'], ['E', 'O']].map(function (pair) {
      var a = toNum(p[pair[0]]), b = toNum(p[pair[1]]);
      var r = { pair: pair.join('/'), keys: pair, status: 'missing', a: a, b: b, tilted: false, side: null, share: null, odds: null, evPct: null, amount: 0, reason: '' };
      if (a === null || b === null) { r.reason = '缺 ' + pair.filter(function (k, i) { return (i ? b : a) === null; }).join('/') + ' 比例'; return r; }
      if (a < 0 || b < 0 || a + b <= 0 || Math.abs(a + b - 100) > 3) { r.status = 'bad'; r.reason = pair[0] + a + '+' + pair[1] + b + '≠100'; return r; }
      var low = Math.min(a, b), high = Math.max(a, b);
      r.share = low;
      r.side = a <= b ? pair[0] : pair[1];
      r.tilted = low <= s.skewLow && high >= s.skewHigh;
      r.odds = sideOdds(low, s);
      r.evPct = 0.5 * r.odds - 1;
      if (!r.tilted) { r.status = 'skip'; r.reason = low >= s.skewLow + 2 ? '無套利空間' : '接近但未達門檻'; return r; }
      if (!(r.evPct > 0)) { r.status = 'skip'; r.reason = '傾斜但 EV ≤ 0'; return r; }
      r.status = 'bet'; r.reason = '反壓冷門 ' + r.side;
      return r;
    });
    var bets = res.filter(function (r) { return r.status === 'bet'; });
    if (bets.length) {
      var each = roundUnit(s.budget / bets.length, s.unit);
      bets.forEach(function (r) {
        r.amount = each;
        if (each <= 0) { r.status = 'skip'; r.reason = '預算不足一個下注單位'; }
      });
    }
    return res;
  }

  /** 給捷徑通知 / 看板用的一行提示 */
  function hintText(b) {
    var bets = b.filter(function (r) { return r.status === 'bet'; });
    var incomplete = b.filter(function (r) { return r.status === 'missing' || r.status === 'bad'; });
    var parts = [];
    var betText = bets.map(function (r) {
      return '押 ' + r.side + ' ' + r.amount + '｜比例 ' + fmtPct(r.share) + '%｜估 EV ' + signPct(r.evPct);
    }).join('；');
    if (incomplete.length) {
      var missingKeys = [], bad = [];
      incomplete.forEach(function (r) {
        if (r.status === 'bad') bad.push(r.reason);
        else r.keys.forEach(function (k, i) { if ((i ? r.b : r.a) === null) missingKeys.push(k); });
      });
      var w = '⚠️ 辨識不全：' + (missingKeys.length ? '缺 ' + missingKeys.join('/') + ' 比例' : '') + (missingKeys.length && bad.length ? '、' : '') + (bad.length ? '比例異常 ' + bad.join('、') : '');
      parts.push(w);
      if (bets.length) parts.push('✅ ' + betText);
    } else if (bets.length) {
      parts.push('✅ ' + betText);
    } else {
      var calm = [], other = [];
      b.forEach(function (r) {
        var label = r.keys[0] + fmtPct(r.a) + '/' + r.keys[1] + fmtPct(r.b);
        if (!r.tilted) calm.push(label); else other.push(label + ' ' + r.reason);
      });
      var why = [];
      if (calm.length) why.push(calm.join('、') + ' 未傾斜');
      if (other.length) why.push(other.join('、'));
      parts.push('⛔ 跳過（' + why.join('；') + '）');
    }
    return parts.join('｜') + '（' + REMINDER + '）';
  }

  function fmtPct(x) { return x === null || x === undefined ? '?' : String(Math.round(x * 10) / 10); }
  function signPct(x) { var v = Math.round(x * 100); return (v >= 0 ? '+' : '') + v + '%'; }

  /* ================= 策略 A（手動區，需自行取得各號賠率） ================= */

  function emptyState() {
    return { pool: null, poolAssumed: false, players: null, countdown: null, pct: { S: null, B: null, E: null, O: null }, past: [], odds: new Array(28).fill(null) };
  }

  /** 依 1/賠率 比例分配預算，金額取下注單位倍數（最大餘數法） */
  function allocate(picks, budget, unit) {
    var list = (picks || []).filter(function (p) { return p && p.eff > 0; });
    if (!list.length || !(budget > 0) || !(unit > 0)) return { bets: [], total: 0, coverage: 0, expReturn: 0, ev: 0, evPct: 0 };
    var W = list.reduce(function (s, p) { return s + 1 / p.eff; }, 0);
    var totalUnits = Math.floor(budget / unit + 1e-9);
    var rows = list.map(function (p) {
      var rawUnits = totalUnits * (1 / p.eff) / W;
      var u = Math.floor(rawUnits + 1e-9);
      return { n: p.n, odds: p.odds, eff: p.eff, units: u, rem: rawUnits - u };
    });
    var left = totalUnits - rows.reduce(function (s, r) { return s + r.units; }, 0);
    rows.slice().sort(function (a, b) { return b.rem - a.rem || a.n - b.n; }).forEach(function (r) {
      if (left > 0) { r.units++; left--; }
    });
    var bets = rows.map(function (r) {
      var amount = r.units * unit;
      return { n: r.n, odds: r.odds, eff: r.eff, amount: amount, payout: amount * r.eff, prob: COMBOS[r.n] / TOTAL };
    });
    var total = 0, coverage = 0, expReturn = 0;
    bets.forEach(function (b) {
      total += b.amount;
      if (b.amount > 0) coverage += b.prob;
      expReturn += b.prob * b.payout;
    });
    var ev = expReturn - total;
    return { bets: bets, total: total, coverage: coverage, expReturn: expReturn, ev: ev, evPct: total > 0 ? ev / total : 0 };
  }

  function strategyA(state, settings) {
    var s = sanitizeSettings(settings);
    var res = { status: 'skip', reasons: [], picks: [], scanned: [], alloc: null };
    if (state.pool === null || state.pool === undefined) {
      if (!state.poolAssumed) { res.reasons.push('獎池未知（請填獎池）'); return res; }
    } else if (state.pool < s.poolMin) {
      res.reasons.push('獎池 ' + Math.round(state.pool).toLocaleString('en-US') + ' < 門檻 ' + s.poolMin.toLocaleString('en-US'));
      return res;
    }
    for (var n = EXT_RANGE[0]; n <= EXT_RANGE[1]; n++) {
      var o = state.odds[n];
      if (!(o > 0)) continue;
      var eff = effOdds(o, s.feePct);
      var row = { n: n, odds: o, eff: eff, std: STD_ODDS[n], premium: eff / STD_ODDS[n], zone: (n >= CORE_RANGE[0] && n <= CORE_RANGE[1]) ? 'core' : 'ext' };
      res.scanned.push(row);
      if (row.premium >= s.premiumMult) res.picks.push(row);
    }
    if (!res.scanned.length) { res.reasons.push('8~19 號沒有輸入賠率'); return res; }
    if (!res.picks.length) {
      var best = res.scanned.slice().sort(function (a, b) { return b.premium - a.premium; })[0];
      res.reasons.push('8~19 號無溢價 ≥ ' + s.premiumMult + ' 倍（最高 ' + best.n + ' 號 ' + best.premium.toFixed(2) + ' 倍）');
      return res;
    }
    res.picks.sort(function (a, b) { return (a.zone === b.zone ? 0 : a.zone === 'core' ? -1 : 1) || a.n - b.n; });
    res.alloc = allocate(res.picks, s.budget, s.unit);
    if (res.alloc.total <= 0) { res.reasons.push('預算不足一個下注單位'); return res; }
    res.status = 'bet';
    return res;
  }

  /* ================= Parser（依真實版面） ================= */
  // 版面：左上 人數 / 總獎池（無逗號大整數）、右上 自己餘額（xx.xxk）、倒數（06s）、
  // S/B/E/O 四格百分比、0~27 格（格下數字是「自己的下注金額」，不是賠率）、往期（BE 14…，最左最新）。

  function normalizeText(t) {
    return String(t || '')
      .replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/[Ａ-Ｚａ-ｚ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/％/g, '%').replace(/，/g, ',').replace(/．/g, '.').replace(/：/g, ':')
      .replace(/\r\n?/g, '\n');
  }

  function findSpans(text, re) {
    var out = [], m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) { out.push({ start: m.index, end: m.index + m[0].length, m: m }); if (m[0] === '') re.lastIndex++; }
    return out;
  }
  function overlaps(spans, s, e) { return spans.some(function (x) { return s < x.end && e > x.start; }); }

  function codeOf(n) { return (n <= 13 ? 'S' : 'B') + (n % 2 === 0 ? 'E' : 'O'); }

  /** 往期列：兩字母（S/B + E/O，O 可能被辨識成 0）＋ 號碼；號碼與字母須一致 */
  function parsePast(text, from) {
    var seg = text.slice(from);
    var out = [], spans = [];
    // 容錯：S 讀成 5/$、B 讀成 8（前面不能是數字或字母）、O 讀成 0/o；號碼與字母須一致才收，所以誤判很少
    findSpans(seg, /(^|[^A-Za-z\d])([SB58$])[ \t]*\n?[ \t]*([EO0o])[ \t]*\n?[ \t]*(\d{1,2})(?![\d%.,kK])/g).forEach(function (sp) {
      var first = { '5': 'S', '$': 'S', '8': 'B' }[sp.m[2]] || sp.m[2];
      var second = /[0o]/.test(sp.m[3]) ? 'O' : sp.m[3];
      var n = parseInt(sp.m[4], 10);
      if (n > 27) return;
      var code = first + second;
      if (codeOf(n) !== code) return;
      out.push({ n: n, code: code });
      spans.push({ start: from + sp.start, end: from + sp.end });
    });
    if (out.length) return { past: out, spans: spans };
    // 備援：字母與號碼分成兩串（例如先一整排 BE SO…，再一整排 14 5…）
    var codes = findSpans(seg, /\b([SB])([EO0])\b/g).map(function (sp) { return sp.m[1] + (sp.m[2] === '0' ? 'O' : sp.m[2]); });
    if (codes.length < 2) return { past: [], spans: [] };
    var afterCodes = seg.slice(seg.search(/\b[SB][EO0]\b/));
    var nums = findSpans(afterCodes, /(?:^|[^\d.,%])(\d{1,2})(?![\d%.,kK])/g).map(function (sp) { return parseInt(sp.m[1], 10); }).filter(function (n) { return n <= 27; });
    // 在數字串中找一段能與字母串逐一對上的連續區間
    for (var off = 0; off + codes.length <= nums.length; off++) {
      var okAll = true;
      for (var i = 0; i < codes.length; i++) if (codeOf(nums[off + i]) !== codes[i]) { okAll = false; break; }
      if (okAll) return { past: codes.map(function (c, i) { return { n: nums[off + i], code: c }; }), spans: [] };
    }
    return { past: [], spans: [] };
  }

  /* ---------- S/B/E/O 比例：用 S+B=100、E+O=100 配對，而不是靠出現順序 ---------- */

  function sums100(a, b) { return a > 0 && b > 0 && a < 100 && b < 100 && Math.abs(a + b - 100) <= 1; }

  var GROUP = { S: 0, B: 0, E: 1, O: 1 };
  var LABEL_RE = /^[SBEO]$/;          // 單獨一個字母才當標籤
  var CLUSTER_RE = /^[SBEO508$]$/;     // 標籤列裡可能被讀成數字的字母（S→5、B→8、O→0）
  // 小徽章上常見的錯字：З(西里爾)→3、S/$→5、O/o→0、B→8、l/I/|→1
  var MISREAD = { 'З': '3', 'з': '3', 'S': '5', 's': '5', '$': '5', 'O': '0', 'o': '0', 'B': '8', 'l': '1', 'I': '1', '|': '1' };

  /** 單一 token → 候選比例 { val, conf, label }；conf 3＝有 %、2＝乾淨裸數字/°、1＝錯字修正 */
  function readPctToken(tok, nextTok) {
    var m, pctNext = /^[%％]$/.test(nextTok || '');
    // 「S47%」＝標籤黏數字；「S4%」較像 54% 的 5 被讀成 S，交給下面的錯字修正
    if ((m = /^([SBEO])[:：]?(\d{2})[%％]$/.exec(tok))) return { val: +m[2], conf: 3, label: m[1] };
    if ((m = /^(\d{1,2}(?:\.\d+)?)[%％]$/.exec(tok))) return { val: parseFloat(m[1]), conf: 3 };
    if ((m = /^(\d{1,2})$/.exec(tok))) return { val: +m[1], conf: pctNext ? 3 : 2 };
    if ((m = /^(\d{2})[°º]$/.exec(tok))) return { val: +m[1], conf: 2 };
    if ((m = /^(\d{2})9$/.exec(tok))) return { val: +m[1], conf: 1 };           // 「53%」的 % 被讀成 9
    if ((m = /^([\dЗзSs$OoBlI|]{2})([%％°º]?)$/.exec(tok)) && /\d/.test(m[1])) {
      var fixed = m[1].replace(/[ЗзSs$OoBlI|]/g, function (c) { return MISREAD[c]; });
      return { val: +fixed, conf: m[2] ? 2 : 1 };
    }
    return null;
  }

  /**
   * 回傳 { pct, warnings, spans }。
   * 1. 收集候選：任何「數字%」都算；裸數字、錯字、拆成兩個 token 的數字只在 S/B/E/O 面板附近才算
   *    （面板＝標籤列或第一個 % 開始，到號碼格 0 1 2 3… 之前），避免吃到號碼格與金幣數字。
   * 2. 找兩組互不重疊、各自加總 ≈100 的配對，分數＝信心 − 間距 − 非剛好 100 的扣分。
   * 3. 哪組是 S/B：先看標籤，否則較早出現的那組；組內方向同樣先看標籤，否則先出現的是 S / E。
   * 4. 只配到一組時，另一組只有在「單一數字且有標籤」時才用 100 − x 補，否則留空（不亂猜方向）。
   */
  function findPct(text, excluded) {
    var out = { pct: { S: null, B: null, E: null, O: null }, warnings: [], spans: [] };
    var toks = findSpans(text, /[^\s]+/g).filter(function (s) { return !overlaps(excluded, s.start, s.end); })
      .map(function (s) { return { t: s.m[0], start: s.start, end: s.end }; });
    var n = toks.length;
    function tk(i) { return i >= 0 && i < n ? toks[i].t : ''; }

    // 標籤列：S B E O（允許中間夾別的 token，也允許整串黏成 SBEO）
    var clusterIdx = {}, clusterStart = -1;
    for (var i = 0; i < n && clusterStart < 0; i++) {
      if (/^SBE[O0]$/.test(tk(i))) { clusterIdx[i] = 1; clusterStart = i; break; }
      if (!/^[S5$]$/.test(tk(i))) continue;
      var want = [/^[B8]$/, /^E$/, /^[O0]$/], k = 0, got = [i];
      for (var j = i + 1; j < n && j <= i + 12 && k < 3; j++) if (want[k].test(tk(j))) { got.push(j); k++; }
      if (k === 3) { got.forEach(function (g) { clusterIdx[g] = 1; }); clusterStart = i; }
    }

    // 候選
    var cands = [];
    var strictFirst = -1;
    for (i = 0; i < n; i++) {
      if (clusterIdx[i]) continue;
      var c = readPctToken(tk(i), tk(i + 1));
      if (!c || !(c.val > 0 && c.val < 100)) continue;
      c.i0 = i; c.i1 = c.conf === 3 && /^[%％]$/.test(tk(i + 1)) ? i + 1 : i;
      if (!c.label && LABEL_RE.test(tk(i - 1)) && !clusterIdx[i - 1] && !CLUSTER_RE.test(tk(i - 2))) c.label = tk(i - 1);
      cands.push(c);
      if (c.conf === 3 && strictFirst < 0) strictFirst = i;
    }
    var anchor = clusterStart >= 0 ? (strictFirst >= 0 ? Math.min(clusterStart, strictFirst) : clusterStart) : strictFirst;
    if (anchor < 0) { out.warnings.push('找不到 S/B/E/O 比例'); return out; }
    var lastLabel = Math.max.apply(null, [anchor].concat(Object.keys(clusterIdx).map(Number)));
    var winEnd = anchor + 24;
    for (i = lastLabel + 1; i < n && i < winEnd; i++) {            // 號碼格 0 1 2 3… 開始就停
      if (/^[0O]$/.test(tk(i))) {
        var seq = toks.slice(i, i + 8).map(function (x) { return x.t; });
        var p1 = seq.indexOf('1'), p2 = seq.indexOf('2'), p3 = seq.indexOf('3');
        if (p1 > 0 && p2 > p1 && p3 > p2) { winEnd = i; break; }
      }
    }
    function inWin(c) { return c.i0 >= anchor && c.i1 < winEnd; }
    cands = cands.filter(function (c) { return c.conf === 3 || inWin(c); });
    // 「5」「3」被拆成兩個 token
    for (i = anchor; i + 1 < winEnd && i + 1 < n; i++) {
      if (clusterIdx[i] || clusterIdx[i + 1]) continue;
      if (/^\d$/.test(tk(i)) && /^\d[%％]?$/.test(tk(i + 1))) {
        var v = +(tk(i) + tk(i + 1).charAt(0));
        if (v >= 10) cands.push({ val: v, conf: /[%％]/.test(tk(i + 1)) ? 2 : 0.5, i0: i, i1: i + 1 });
      }
    }

    function disjoint(a, b) { return a.i1 < b.i0 || b.i1 < a.i0; }
    function pairScore(a, b) { return a.conf + b.conf - (a.val + b.val === 100 ? 0 : 1); }
    var pairs = [];
    for (i = 0; i < cands.length; i++) for (j = i + 1; j < cands.length; j++) {
      var a = cands[i], b = cands[j];
      if (!disjoint(a, b) || !sums100(a.val, b.val)) continue;
      if (a.label && b.label && GROUP[a.label] !== GROUP[b.label]) continue;
      if (a.label && b.label && a.label === b.label) continue;
      pairs.push(a.i0 < b.i0 ? [a, b] : [b, a]);
    }
    function groupOf(p) {
      var g = p.map(function (c) { return c.label ? GROUP[c.label] : null; }).filter(function (x) { return x !== null; });
      return g.length ? g[0] : null;
    }
    function lo(p) { return Math.min(p[0].i0, p[1].i0); }
    function hi(p) { return Math.max(p[0].i1, p[1].i1); }
    var best = null;
    pairs.forEach(function (p) {
      pairs.forEach(function (q) {
        if (p === q || lo(p) > lo(q)) return;
        if (!(disjoint(p[0], q[0]) && disjoint(p[0], q[1]) && disjoint(p[1], q[0]) && disjoint(p[1], q[1]))) return;
        var gp = groupOf(p), gq = groupOf(q);
        if (gp !== null && gq !== null && gp === gq) return;
        var spread = Math.max(hi(p), hi(q)) - lo(p);
        var score = pairScore(p[0], p[1]) + pairScore(q[0], q[1]) - spread * 0.05;
        if (!best || score > best.score) best = { score: score, p: p, q: q };
      });
    });

    function assign(p, group) {
      var keys = group === 0 ? ['S', 'B'] : ['E', 'O'];
      var first = p[0], second = p[1];
      var lab = p[0].label || p[1].label;
      if (lab) {
        var holder = p[0].label ? p[0] : p[1], other = holder === p[0] ? p[1] : p[0];
        first = lab === keys[0] ? holder : other; second = first === holder ? other : holder;
        if (holder.label !== keys[0] && holder.label !== keys[1]) { first = p[0]; second = p[1]; }
      }
      out.pct[keys[0]] = first.val; out.pct[keys[1]] = second.val;
      p.forEach(function (c) { out.spans.push({ start: toks[c.i0].start, end: toks[c.i1].end }); });
    }

    if (best) {
      var gp = groupOf(best.p), gq = groupOf(best.q);
      var pGroup = gp !== null ? gp : gq !== null ? 1 - gq : 0;     // 沒標籤：先出現的那組是 S/B
      assign(best.p, pGroup); assign(best.q, 1 - pGroup);
      return out;
    }

    // 只配到一組：另一組只在有標籤時用 100 − x 補
    var single = null;
    pairs.forEach(function (p) { if (!single || pairScore(p[0], p[1]) > pairScore(single[0], single[1])) single = p; });
    if (single) {
      var g = groupOf(single);
      var lone = cands.filter(function (c) {
        return c.label && disjoint(c, single[0]) && disjoint(c, single[1]) && (g === null || GROUP[c.label] !== g);
      }).sort(function (x, y) { return y.conf - x.conf; })[0];
      if (g === null && lone) g = 1 - GROUP[lone.label];
      if (g === null) {
        // 沒標籤：面板裡在這組「之前」還有別的數字 → 這組是後面的 E/O；在「之後」才有 → 這組是 S/B
        var others = cands.filter(function (c) { return inWin(c) && c.conf >= 2 && disjoint(c, single[0]) && disjoint(c, single[1]); });
        var before = others.some(function (c) { return c.i1 < lo(single); });
        var after = others.some(function (c) { return c.i0 > hi(single); });
        if (before !== after) g = before ? 1 : 0;
      }
      if (g !== null) {
        assign(single, g);
        if (lone) {
          var pairKeys = GROUP[lone.label] === 0 ? ['S', 'B'] : ['E', 'O'];
          var otherKey = pairKeys[0] === lone.label ? pairKeys[1] : pairKeys[0];
          out.pct[lone.label] = lone.val; out.pct[otherKey] = 100 - lone.val;
          out.warnings.push(otherKey + ' 由 100−' + lone.label + ' 推算');
        } else out.warnings.push('只配到一組比例');
        return out;
      }
    }
    // 沒有任何可配對的組合：有標籤的 % 照標籤放，其餘留空（不再依出現順序硬塞）
    cands.forEach(function (c) { if (c.label && c.conf >= 2 && out.pct[c.label] === null) out.pct[c.label] = c.val; });
    var strict = cands.filter(function (c) { return c.conf === 3; });
    if (strict.length < 4) out.warnings.push('百分比只找到 ' + strict.length + ' 個');
    if (!cands.some(function (c) { return c.label; }) && strict.length) {
      // 舊行為的備援：完全沒標籤時依序放（會被 strategyB 標成比例異常，提示使用者）
      strict.slice(0, 4).forEach(function (c, k) { out.pct[['S', 'B', 'E', 'O'][k]] = c.val; });
    }
    return out;
  }

  // LuckyHint 自己的通知（含「捷徑」通知中心標題）若還停在畫面上，會被一起截圖辨識 → 整行丟掉。簡體字也擋。
  var OWN_HINT_LINE = /LuckyHint|[⚠✅⛔]|押\s*[SBEO]\s*\d|辨[識识]不全|封[盤盘]|估\s*算|假\s*[設设]|[設设]\s*開\s*[獎奖]|開[獎奖]\s*50|尚\s*未\s*[驗验]|未\s*[驗验]\s*[證证]|[驗验]\s*[證证]\s*[）)]|估\s*EV|\bEV\b|倒[數数]\s*\d|傾斜|倾斜|≠|比例|原文已複製|分[鐘钟]前|^\s*捷[徑径]\s*$/;
  function stripOwnHints(text) {
    return text.split('\n').filter(function (l) { return !OWN_HINT_LINE.test(l); }).join('\n');
  }

  /** 容錯解析 iOS「從影像擷取文字」/ Tesseract 的輸出 */
  function parseText(input) {
    var text = stripOwnHints(normalizeText(input));
    var r = { pool: null, players: null, countdown: null, pct: { S: null, B: null, E: null, O: null }, past: [], warnings: [] };
    var excluded = [];
    // 日期、時間、No.30+、xx.xxk 餘額、往期 → 都不是獎池
    findSpans(text, /\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}:\d{2}(?::\d{2})?|No\.?\s*\d+\+?|\d+(?:\.\d+)?\s*[kK萬wW](?![a-zA-Z])/g).forEach(function (s) { excluded.push(s); });

    // 倒數：06s / 6 秒
    // 多個候選時優先取「自己一行」的（遊戲倒數單獨一行；混在句子裡的多半是別的文字）
    var cds = findSpans(text, /(?:^|[^\dA-Za-z.])(\d{1,2}) ?(?:s|秒)(?![A-Za-z])/g).filter(function (s) { return !overlaps(excluded, s.start + s.m[0].indexOf(s.m[1]), s.end); });
    var cd = cds.filter(function (s) {
      var ls = text.lastIndexOf('\n', s.start + s.m[0].indexOf(s.m[1]) - 1) + 1, le = text.indexOf('\n', s.end);
      return /^\s*\d{1,2} ?(?:s|秒)\s*$/.test(text.slice(ls, le < 0 ? text.length : le));
    })[0] || cds[0];
    if (cd) { r.countdown = parseInt(cd.m[1], 10); excluded.push({ start: cd.start, end: cd.end }); }

    // 百分比：S/B/E/O 徽章（見 findPct）
    var pf = findPct(text, excluded);
    r.pct = pf.pct;
    pf.warnings.forEach(function (w) { r.warnings.push(w); });
    pf.spans.forEach(function (sp) { excluded.push(sp); });

    // 往期（「往期」關鍵字之後優先；沒有關鍵字就全文找）
    var kwPast = text.search(/往\s*期/);
    var past = parsePast(text, kwPast >= 0 ? kwPast : 0);
    if (!past.past.length && kwPast >= 0) past = parsePast(text, 0);
    r.past = past.past;
    past.spans.forEach(function (s) { excluded.push(s); });

    // 總獎池：不含逗號、≥1000 的最大整數（逗號數字多半是「某某獲得 49,875 金幣」橫幅）
    var tokens = findSpans(text, /\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?/g).filter(function (s) { return !overlaps(excluded, s.start, s.end); }).map(function (s) {
      return { v: parseFloat(s.m[0].replace(/,/g, '')), comma: s.m[0].indexOf(',') >= 0, dot: s.m[0].indexOf('.') >= 0, start: s.start, end: s.end };
    });
    var kw = /(?:總?[獎奖彩]池|總投注|jackpot|pool)/i.exec(text);
    var poolTok = null;
    if (kw) poolTok = tokens.filter(function (t) { return t.start >= kw.index && t.start - kw.index - kw[0].length <= 20 && t.v >= 100; })[0] || null;
    if (!poolTok) {
      tokens.forEach(function (t) { if (!t.comma && !t.dot && t.v >= 1000 && t.v < 1e10 && (!poolTok || t.v > poolTok.v)) poolTok = t; });
    }
    if (!poolTok) {
      tokens.forEach(function (t) {
        var ctx = text.slice(Math.max(0, t.start - 6), t.end + 4);
        if (t.comma && !/獲得|获得|金幣|全路|全壘/.test(ctx) && (!poolTok || t.v > poolTok.v)) poolTok = t;
      });
    }
    if (poolTok) {
      r.pool = poolTok.v;
      // 人數：獎池前面最近的小整數（左上兩行：人數在上、獎池在下）
      var prev = tokens.filter(function (t) { return t.end <= poolTok.start && poolTok.start - t.end <= 12 && !t.comma && !t.dot && t.v >= 1 && t.v < 100000; }).pop();
      if (prev) r.players = prev.v;
    } else r.warnings.push('找不到總獎池');
    if (!r.past.length) r.warnings.push('找不到往期結果');
    return r;
  }

  /* ================= 歷史紀錄 ================= */

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function formatTs(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function isValidResult(v) { return v === null || (Number.isInteger(v) && v >= 0 && v <= 27); }
  function isPast(x) { return x && Number.isInteger(x.n) && x.n >= 0 && x.n <= 27 && x.code === codeOf(x.n); }

  function sanitizeHistory(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (e) {
      return e && typeof e === 'object' && typeof e.id === 'string' && typeof e.ts === 'string' &&
        isValidResult(e.result === undefined ? null : e.result);
    }).map(function (e) {
      var pct = e.pct && typeof e.pct === 'object' ? e.pct : {};
      return {
        id: e.id, ts: e.ts, pool: toNum(e.pool),
        pct: { S: toNum(pct.S), B: toNum(pct.B), E: toNum(pct.E), O: toNum(pct.O) },
        tilted: !!e.tilted,
        picks: Array.isArray(e.picks) ? e.picks.filter(function (p) { return p && Number.isInteger(p.n) && p.n >= 0 && p.n <= 27 && p.amount >= 0 && p.eff > 0; }) : [],
        total: toNum(e.total) || 0,
        bSides: Array.isArray(e.bSides) ? e.bSides.filter(function (b) { return b && 'SBEO'.indexOf(b.side) >= 0 && b.side.length === 1; }).map(function (b) {
          return { pair: b.pair, side: b.side, share: toNum(b.share), amount: toNum(b.amount) || 0, odds: toNum(b.odds) };
        }) : [],
        prevResults: Array.isArray(e.prevResults) ? e.prevResults.filter(isPast).slice(0, 10) : [],
        result: e.result === undefined ? null : e.result,
        resultSrc: e.resultSrc === 'auto' ? 'auto' : (e.result === undefined || e.result === null ? null : 'manual')
      };
    });
  }

  /** 由一次解析＋判斷產生紀錄（策略 B 為主；策略 A 手動結果可選） */
  function makeEntry(parsed, bRes, now, aRes) {
    var d = now || new Date();
    var picks = aRes && aRes.status === 'bet' ? aRes.alloc.bets.filter(function (b) { return b.amount > 0; }).map(function (b) {
      return { n: b.n, odds: b.odds, eff: b.eff, amount: b.amount };
    }) : [];
    return {
      id: d.getTime().toString(36) + Math.random().toString(36).slice(2, 6),
      ts: formatTs(d), pool: parsed.pool === undefined ? null : parsed.pool,
      pct: { S: parsed.pct.S, B: parsed.pct.B, E: parsed.pct.E, O: parsed.pct.O },
      tilted: bRes.some(function (r) { return r.tilted; }),
      picks: picks, total: picks.reduce(function (s, p) { return s + p.amount; }, 0),
      bSides: bRes.filter(function (r) { return r.status === 'bet'; }).map(function (r) {
        return { pair: r.pair, side: r.side, share: r.share, amount: r.amount, odds: r.odds };
      }),
      prevResults: (parsed.past || []).slice(0, 10),
      result: null, resultSrc: null
    };
  }

  function roundKey(e) {
    return e.prevResults && e.prevResults.length >= 3 ? e.prevResults.slice(0, 5).map(function (x) { return x.code + x.n; }).join(',') : null;
  }

  /** 新紀錄加入清單：同一局（往期列相同）只保留最新一次判斷；回傳新清單 */
  function upsertEntry(entries, entry) {
    var key = roundKey(entry);
    var list = entries.filter(function (e) {
      if (key) return roundKey(e) !== key || e.result !== null;
      return true;
    });
    list.unshift(entry);
    return list;
  }

  /**
   * 以最新往期列自動補登：紀錄當時看到的往期 prevResults 在新往期列 latest 中往後位移了 k 格（k ≥ 1），
   * 則 latest[k-1] 就是那一局的開獎。比對號碼＋SB/EO，至少連續 min(3, 長度) 筆相同。
   * 回傳補登筆數（直接修改 entries）。
   */
  function autoSettle(entries, latest) {
    var L = (latest || []).filter(isPast);
    var count = 0;
    entries.forEach(function (e) {
      if (e.result !== null || !e.prevResults || !e.prevResults.length) return;
      var P = e.prevResults, need = Math.min(3, P.length);
      for (var k = 1; k + need <= L.length; k++) {
        var ok = true;
        for (var i = 0; i < need; i++) {
          if (L[k + i].n !== P[i].n || L[k + i].code !== P[i].code) { ok = false; break; }
        }
        if (ok) { e.result = L[k - 1].n; e.resultSrc = 'auto'; count++; return; }
      }
    });
    return count;
  }

  function sideHit(side, n) {
    if (side === 'S') return n <= 13;
    if (side === 'B') return n >= 14;
    if (side === 'E') return n % 2 === 0;
    if (side === 'O') return n % 2 === 1;
    return false;
  }

  function settle(entry) {
    if (entry.result === null) return null;
    var ret = 0;
    entry.picks.forEach(function (p) { if (p.n === entry.result) ret += p.amount * p.eff; });
    var bPnl = 0, bHits = 0;
    entry.bSides.forEach(function (b) {
      var hit = sideHit(b.side, entry.result);
      if (hit) bHits++;
      bPnl += hit ? b.amount * ((b.odds || 0) - 1) : -b.amount;
    });
    return { returned: ret, pnl: ret - entry.total, hit: ret > 0, bPnl: bPnl, bHits: bHits };
  }

  function computeStats(entries) {
    var st = {
      rounds: entries.length, tiltRounds: 0, tiltRate: null, settled: 0, unsettled: 0,
      bCalls: 0, bSettled: 0, bHits: 0, bHitRate: null, bInvested: 0, bPnl: 0, bRoi: null,
      aSettled: 0, invested: 0, returned: 0, pnl: 0, hits: 0, hitRate: null
    };
    entries.forEach(function (e) {
      if (e.tilted) st.tiltRounds++;
      st.bCalls += e.bSides.length;
      if (e.result === null) { if (e.bSides.length || e.total > 0) st.unsettled++; return; }
      st.settled++;
      var s = settle(e);
      e.bSides.forEach(function (b) { st.bSettled++; st.bInvested += b.amount; if (sideHit(b.side, e.result)) st.bHits++; });
      st.bPnl += s.bPnl;
      if (e.total > 0) { st.aSettled++; st.invested += e.total; st.returned += s.returned; if (s.hit) st.hits++; }
    });
    st.pnl = st.returned - st.invested;
    if (st.rounds) st.tiltRate = st.tiltRounds / st.rounds;
    if (st.bSettled) st.bHitRate = st.bHits / st.bSettled;
    if (st.bInvested > 0) st.bRoi = st.bPnl / st.bInvested;
    if (st.aSettled) st.hitRate = st.hits / st.aSettled;
    return st;
  }

  function csvCell(v) {
    var s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCsv(entries) {
    var rows = [['時間', '獎池', 'S%', 'B%', 'E%', 'O%', '傾斜', '策略B建議', '策略B金額', '策略B估計倍數', '開獎號碼', '補登方式', '策略B估算盈虧', '策略A號碼', '策略A投入', '策略A盈虧']];
    entries.forEach(function (e) {
      var s = settle(e);
      rows.push([
        e.ts, e.pool === null ? '' : e.pool, e.pct.S, e.pct.B, e.pct.E, e.pct.O, e.tilted ? 'Y' : '',
        e.bSides.map(function (b) { return b.side; }).join(' '),
        e.bSides.map(function (b) { return b.amount; }).join(' '),
        e.bSides.map(function (b) { return b.odds === null ? '' : Math.round(b.odds * 100) / 100; }).join(' '),
        e.result === null ? '' : e.result, e.resultSrc === 'auto' ? '自動' : e.resultSrc === 'manual' ? '手動' : '',
        s && e.bSides.length ? Math.round(s.bPnl * 100) / 100 : '',
        e.picks.map(function (p) { return p.n + ':' + p.amount; }).join(' '),
        e.total || '',
        s && e.total > 0 ? Math.round(s.pnl * 100) / 100 : ''
      ]);
    });
    return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  }

  /* ================= 每局記錄（Scriptable 手機端）＋ 冷門勝率檢驗 ================= */
  // 背景：S/B/E/O 比例每局開局定一次、當作賠率（回報 ≈ 本金 / 比例）。
  // 公平開獎時 S/B、E/O 各 50% → 反壓冷門 EV = 0.5/比例 − 1 > 0；
  // 若平台讓開獎跟著顯示比例走 → EV ≈ 0 或負。要靠記錄分辨。

  var PAIRS = [['S', 'B'], ['E', 'O']];

  function pairValid(a, b) { return a !== null && b !== null && a > 0 && b > 0 && Math.abs(a + b - 100) <= 3; }
  function pastEq(x, y) { return x && y && x.n === y.n && x.code === y.code; }

  /** older 往期列在 newer 中位移 k 格是否對得上（容許 OCR 錯一格：重疊 ≥ 6 時最多 1 格不同） */
  function shiftFits(older, newer, k) {
    var m = Math.min(older.length, newer.length - k);
    if (m < 4) return false;
    var miss = 0;
    for (var i = 0; i < m; i++) if (!pastEq(older[i], newer[k + i])) miss++;
    return miss <= (m >= 6 ? 1 : 0);
  }

  /** 同一局？往期列不位移就對得上 */
  function samePast(a, b) { return !!(a && b) && shiftFits(a, b, 0) && !shiftFits(a, b, 1); }

  /**
   * older 之後經過幾局才看到 newer：唯一對得上的位移 k（≥1）；
   * 0（同一局）、對不上、或有多個位移都對得上（看不出來）→ null，寧可留空不亂猜。
   */
  function pastShift(older, newer) {
    if (!older || !newer || older.length < 4 || newer.length < 5) return null;
    if (shiftFits(older, newer, 0)) return null;
    var hits = [];
    for (var k = 1; k <= newer.length - 4; k++) if (shiftFits(older, newer, k)) hits.push(k);
    return hits.length === 1 ? hits[0] : null;
  }

  function adviceOf(bRes) {
    return (bRes || []).map(function (r) {
      return { pair: r.pair, status: r.status, side: r.side, share: r.share, amount: r.amount || 0 };
    });
  }

  function sanitizeLog(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (e) { return e && typeof e === 'object' && typeof e.ts === 'string' && Array.isArray(e.past); }).map(function (e) {
      var pct = e.pct && typeof e.pct === 'object' ? e.pct : {};
      var oc = e.outcome && isPast(e.outcome) ? { n: e.outcome.n, code: e.outcome.code } : null;
      return {
        id: String(e.id || e.ts), ts: e.ts, tsLast: typeof e.tsLast === 'string' ? e.tsLast : e.ts, seen: toNum(e.seen) || 1,
        pct: { S: toNum(pct.S), B: toNum(pct.B), E: toNum(pct.E), O: toNum(pct.O) },
        pctConflict: !!e.pctConflict,
        past: e.past.filter(isPast).slice(0, 10),
        advice: Array.isArray(e.advice) ? e.advice.filter(function (a) { return a && (a.pair === 'S/B' || a.pair === 'E/O'); }) : [],
        outcome: oc, shift: oc ? toNum(e.shift) : null
      };
    });
  }

  /**
   * 把一次解析加進記錄（log 由舊到新）。回傳 { log, status, settled, reason }：
   * - status 'new'：新的一局；'dup'：同一局又觸發一次（往期列相同）→ 合併成一筆；'skip'：往期讀不到 4 筆，無法辨認是哪一局。
   * - 同一局比例不同時：缺的補上；兩次都完整卻不同 → 保留第一次並標 pctConflict（統計時略過）。
   * - settled：這張截圖的往期列補上了幾局的開獎（以往期位移比對，對不上就留空）。
   */
  function logRound(log, parsed, bRes, now) {
    var list = sanitizeLog(log);
    var past = (parsed.past || []).filter(isPast).slice(0, 10);
    var res = { log: list, status: 'skip', settled: 0, reason: '' };
    if (past.length < 4) { res.reason = '往期只讀到 ' + past.length + ' 筆，無法辨認是哪一局'; return res; }
    var ts = formatTs(now || new Date());
    var pct = { S: toNum(parsed.pct.S), B: toNum(parsed.pct.B), E: toNum(parsed.pct.E), O: toNum(parsed.pct.O) };
    var adv = adviceOf(bRes);

    // 先補登舊局的開獎（最近 50 筆還沒開獎的）
    for (var i = Math.max(0, list.length - 50); i < list.length; i++) {
      var e = list[i];
      if (e.outcome) continue;
      var k = pastShift(e.past, past);
      if (k) { e.outcome = { n: past[k - 1].n, code: past[k - 1].code }; e.shift = k; res.settled++; }
    }

    // 同一局：和最近幾筆比
    var dup = null;
    for (i = list.length - 1; i >= Math.max(0, list.length - 5); i--) if (samePast(list[i].past, past)) { dup = list[i]; break; }
    if (dup) {
      dup.seen++; dup.tsLast = ts;
      PAIRS.forEach(function (pr, gi) {
        var oldOk = pairValid(dup.pct[pr[0]], dup.pct[pr[1]]), newOk = pairValid(pct[pr[0]], pct[pr[1]]);
        if (!oldOk && newOk) {
          dup.pct[pr[0]] = pct[pr[0]]; dup.pct[pr[1]] = pct[pr[1]];
          var a = adv.filter(function (x) { return x.pair === pr.join('/'); })[0];
          dup.advice = dup.advice.filter(function (x) { return x.pair !== pr.join('/'); });
          if (a) dup.advice.splice(gi, 0, a);
        } else if (oldOk && newOk && (dup.pct[pr[0]] !== pct[pr[0]] || dup.pct[pr[1]] !== pct[pr[1]])) dup.pctConflict = true;
      });
      res.status = 'dup';
      return res;
    }
    list.push({
      id: (now || new Date()).getTime().toString(36), ts: ts, tsLast: ts, seen: 1, pct: pct, pctConflict: false,
      past: past, advice: adv, outcome: null, shift: null
    });
    res.status = 'new';
    return res;
  }

  /** Wilson 95% 信賴區間 */
  function wilson(k, n) {
    if (!n) return null;
    var z = 1.96, p = k / n, d = 1 + z * z / n;
    var c = (p + z * z / (2 * n)) / d, h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
    return [Math.max(0, c - h), Math.min(1, c + h)];
  }

  function newAcc() { return { n: 0, wins: 0, ratioSum: 0, ret: 0, fairExp: 0, llr: 0 }; }
  function addSample(acc, ratio, win) {
    acc.n++; if (win) acc.wins++;
    acc.ratioSum += ratio;
    acc.ret += win ? 1 / ratio - 1 : -1;
    acc.fairExp += 0.5 / ratio - 1;
    acc.llr += win ? Math.log(0.5 / ratio) : Math.log(0.5 / (1 - ratio));   // >0 偏向公平 50%、<0 偏向顯示比例
  }
  function finishAcc(acc) {
    var n = acc.n;
    return {
      n: n, wins: acc.wins, rate: n ? acc.wins / n : null, ci: wilson(acc.wins, n),
      avgRatio: n ? acc.ratioSum / n : null,
      retPer100: n ? acc.ret / n * 100 : null,          // 實際記錄的模擬回報（每押 100 的淨盈虧）
      fairPer100: n ? acc.fairExp / n * 100 : null,     // 若真是 50% 應有的期望
      llr: acc.llr
    };
  }

  var MIN_ROUNDS = 100;
  var LLR_STRONG = Math.log(20);   // 似然比 20 倍

  /**
   * 冷門勝率檢驗。records：[{ pct, outcome:{n}|null, advice:[{pair,status,side}], pctConflict }]
   * 回傳 { rounds, settled, used, pairs:{'S/B','E/O'}, pooled, tool, verdict:{code,text} }
   * verdict.code：'insufficient' | 'fair'（符合 50%，優勢可能是真的）| 'ratio'（符合顯示比例，沒有優勢）| 'inconclusive'
   */
  function oddsStats(records) {
    var recs = records || [];
    var acc = { 'S/B': newAcc(), 'E/O': newAcc() }, pooled = newAcc(), tool = newAcc();
    var toolPair = { 'S/B': newAcc(), 'E/O': newAcc() };
    var settled = 0, used = 0, conflicts = 0;
    recs.forEach(function (e) {
      if (!e.outcome || !Number.isInteger(e.outcome.n)) return;
      settled++;
      if (e.pctConflict) { conflicts++; return; }
      var n = e.outcome.n, any = false;
      PAIRS.forEach(function (pr) {
        var a = toNum(e.pct[pr[0]]), b = toNum(e.pct[pr[1]]);
        if (!pairValid(a, b) || a === b) return;
        var side = a < b ? pr[0] : pr[1], ratio = Math.min(a, b) / 100;
        var win = sideHit(side, n);
        var key = pr.join('/');
        addSample(acc[key], ratio, win); addSample(pooled, ratio, win); any = true;
        var adv = (e.advice || []).filter(function (x) { return x.pair === key; })[0];
        if (adv && adv.status === 'bet') {
          var s = adv.side || side;
          var r = (s === side ? Math.min(a, b) : Math.max(a, b)) / 100;
          addSample(tool, r, sideHit(s, n)); addSample(toolPair[key], r, sideHit(s, n));
        }
      });
      if (any) used++;
    });
    var out = {
      rounds: recs.length, settled: settled, used: used, conflicts: conflicts,
      pairs: { 'S/B': finishAcc(acc['S/B']), 'E/O': finishAcc(acc['E/O']) },
      pooled: finishAcc(pooled), tool: finishAcc(tool),
      toolPairs: { 'S/B': finishAcc(toolPair['S/B']), 'E/O': finishAcc(toolPair['E/O']) }
    };
    out.verdict = verdictOf(out);
    return out;
  }

  function verdictOf(st) {
    var p = st.pooled;
    if (st.used < MIN_ROUNDS) return { code: 'insufficient', text: '資料不足：已開獎 ' + st.used + ' 局，至少要 ' + MIN_ROUNDS + ' 局才開始判讀' };
    var fairIn = p.ci[0] <= 0.5 && 0.5 <= p.ci[1];
    var ratioIn = p.ci[0] <= p.avgRatio && p.avgRatio <= p.ci[1];
    var fair = { code: 'fair', text: '符合公平 50%：冷門勝率沒有被壓低，反壓優勢看起來是真的' };
    var ratio = { code: 'ratio', text: '符合顯示比例：冷門只贏到比例那麼多，反壓沒有優勢（扣抽成後為負）' };
    if (fairIn && !ratioIn) return fair;
    if (ratioIn && !fairIn) return ratio;
    if (!fairIn && !ratioIn && p.rate < p.avgRatio) { ratio.text = '冷門贏得比顯示比例還少：反壓是負 EV'; return ratio; }
    // 區間分不開時用逐局似然比（傾斜大的局資訊量大）
    if (p.llr >= LLR_STRONG) { fair.text += '（依逐局似然比）'; return fair; }
    if (p.llr <= -LLR_STRONG) { ratio.text += '（依逐局似然比）'; return ratio; }
    return { code: 'inconclusive', text: '還分不出來：' + st.used + ' 局的結果同時符合 50% 與顯示比例，繼續記錄' };
  }

  function pct1(x) { return x === null || x === undefined ? '—' : (Math.round(x * 1000) / 10) + '%'; }
  function per100(x) { return x === null || x === undefined ? '—' : (x >= 0 ? '+' : '') + (Math.round(x * 10) / 10); }

  /** 給 Scriptable Alert / 網頁 <pre> 的多行文字 */
  function oddsStatsText(st) {
    var L = [];
    L.push('結論：' + st.verdict.text);
    L.push('記錄 ' + st.rounds + ' 局，已開獎 ' + st.settled + ' 局，納入統計 ' + st.used + ' 局' + (st.conflicts ? '（' + st.conflicts + ' 局比例前後不一，略過）' : ''));
    function block(name, a) {
      if (!a.n) { L.push(name + '：還沒有樣本'); return; }
      L.push(name + '：冷門贏 ' + a.wins + '/' + a.n + ' = ' + pct1(a.rate) + '（95% 區間 ' + pct1(a.ci[0]) + '~' + pct1(a.ci[1]) + '）');
      L.push('  對照：公平 50%｜顯示比例平均 ' + pct1(a.avgRatio));
      L.push('  一律押冷門（回報 1/比例）：每 100 實際 ' + per100(a.retPer100) + '，若公平應為 ' + per100(a.fairPer100));
    }
    block('S/B', st.pairs['S/B']);
    block('E/O', st.pairs['E/O']);
    block('合計', st.pooled);
    L.push('似然比 ln = ' + (Math.round(st.pooled.llr * 100) / 100) + '（≥ +3 偏向公平、≤ −3 偏向顯示比例）');
    var t = st.tool;
    L.push(t.n ? '照工具建議押（' + t.n + ' 次，命中 ' + pct1(t.rate) + '）：每 100 實際 ' + per100(t.retPer100) + '，若公平應為 ' + per100(t.fairPer100) : '照工具建議押：還沒有已開獎的建議');
    return L.join('\n');
  }

  function adviceText(a) {
    if (!a) return '';
    if (a.status === 'bet') return '押 ' + a.side + ' ' + a.amount;
    if (a.status === 'skip') return '跳過';
    return '辨識不全';
  }

  function logToCsv(log) {
    var rows = [['時間', '最後時間', '觸發次數', 'S%', 'B%', 'E%', 'O%', '比例前後不一', 'S/B建議', 'E/O建議', '開獎號碼', '開獎代碼', '往期位移', '當時往期']];
    sanitizeLog(log).forEach(function (e) {
      var adv = function (p) { return adviceText(e.advice.filter(function (a) { return a.pair === p; })[0]); };
      rows.push([e.ts, e.tsLast, e.seen, e.pct.S, e.pct.B, e.pct.E, e.pct.O, e.pctConflict ? 'Y' : '', adv('S/B'), adv('E/O'),
        e.outcome ? e.outcome.n : '', e.outcome ? e.outcome.code : '', e.shift || '',
        e.past.map(function (x) { return x.code + x.n; }).join(' ')]);
    });
    return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
  }

  function parseCsvRows(text) {
    var rows = [], row = [], cell = '', q = false, s = String(text || '').replace(/^﻿/, '');
    for (var i = 0; i < s.length; i++) {
      var c = s[i];
      if (q) {
        if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && s[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  /** 讀回 logToCsv 匯出的 CSV（網頁匯入用）→ oddsStats 吃的格式；欄名對不上回傳 null */
  function parseLogCsv(text) {
    var rows = parseCsvRows(text);
    if (!rows.length) return null;
    var h = rows[0], col = function (name) { return h.indexOf(name); };
    var need = ['時間', 'S%', 'B%', 'E%', 'O%', 'S/B建議', 'E/O建議', '開獎號碼'];
    if (need.some(function (k) { return col(k) < 0; })) return null;
    function adv(pair, v) {
      var m = /押\s*([SBEO])\s*(\d*)/.exec(v || '');
      return m ? { pair: pair, status: 'bet', side: m[1], amount: +m[2] || 0 } : { pair: pair, status: v === '跳過' ? 'skip' : 'missing', side: null, amount: 0 };
    }
    return rows.slice(1).filter(function (r) { return r.length >= h.length && r[col('時間')]; }).map(function (r) {
      var n = toNum(r[col('開獎號碼')]);
      return {
        ts: r[col('時間')],
        pct: { S: toNum(r[col('S%')]), B: toNum(r[col('B%')]), E: toNum(r[col('E%')]), O: toNum(r[col('O%')]) },
        pctConflict: col('比例前後不一') >= 0 && r[col('比例前後不一')] === 'Y',
        advice: [adv('S/B', r[col('S/B建議')]), adv('E/O', r[col('E/O建議')])],
        outcome: n !== null && Number.isInteger(n) && n >= 0 && n <= 27 ? { n: n, code: codeOf(n) } : null
      };
    });
  }

  /** 網頁歷史紀錄 → oddsStats 吃的格式 */
  function historyToRecords(entries) {
    return (entries || []).map(function (e) {
      return {
        ts: e.ts, pct: e.pct, pctConflict: false,
        advice: PAIRS.map(function (pr) {
          var b = (e.bSides || []).filter(function (x) { return x.pair === pr.join('/'); })[0];
          return b ? { pair: b.pair, status: 'bet', side: b.side, amount: b.amount } : { pair: pr.join('/'), status: 'skip', side: null, amount: 0 };
        }),
        outcome: e.result === null || e.result === undefined ? null : { n: e.result, code: codeOf(e.result) }
      };
    });
  }

  return {
    VERSION: VERSION, COMBOS: COMBOS, TOTAL: TOTAL, STD_ODDS: STD_ODDS, CORE_RANGE: CORE_RANGE, EXT_RANGE: EXT_RANGE,
    REMINDER: REMINDER, SETTING_SPECS: SETTING_SPECS, ODDS_MODES: ODDS_MODES,
    defaultSettings: defaultSettings, sanitizeSettings: sanitizeSettings, sanitizeSettingsDetailed: sanitizeSettingsDetailed,
    toNum: toNum, effOdds: effOdds, strategyB: strategyB, hintText: hintText,
    emptyState: emptyState, allocate: allocate, strategyA: strategyA,
    normalizeText: normalizeText, parseText: parseText, codeOf: codeOf,
    sanitizeHistory: sanitizeHistory, makeEntry: makeEntry, upsertEntry: upsertEntry, autoSettle: autoSettle,
    sideHit: sideHit, settle: settle, computeStats: computeStats, toCsv: toCsv, formatTs: formatTs,
    samePast: samePast, pastShift: pastShift, sanitizeLog: sanitizeLog, logRound: logRound, wilson: wilson,
    oddsStats: oddsStats, oddsStatsText: oddsStatsText, logToCsv: logToCsv, parseLogCsv: parseLogCsv, historyToRecords: historyToRecords,
    MIN_ROUNDS: MIN_ROUNDS
  };
});

  return module.exports;
})();
// ===== CORE:END =====

const LAST_FILE = 'LuckyHint-last-ocr.txt';   // 每次執行都覆寫：最近一次的辨識原文＋解析結果
const FAIL_FILE = 'LuckyHint-last-fail.txt';  // 只在「辨識不全」時覆寫：最近一次失敗的原文
const LOG_FILE = 'LuckyHint-log.json';        // 每局一筆：比例、往期、工具建議、開獎（看統計用）
const inShortcut = typeof config !== 'undefined' && config.runsInShortcut;

/** Scriptable 文件夾：先試「iCloud 雲碟 › Scriptable」，不行再用「我的 iPhone › Scriptable」 */
function fileManagers() {
  if (typeof FileManager === 'undefined') return [];
  const out = [];
  try { out.push(FileManager.iCloud()); } catch (e) { /* 沒開 iCloud */ }
  try { out.push(FileManager.local()); } catch (e) { /* 略過 */ }
  return out;
}
function saveText(name, body) {
  for (const fm of fileManagers()) {
    try { fm.writeString(fm.joinPath(fm.documentsDirectory(), name), body); return true; } catch (e) { /* 換下一個 */ }
  }
  return false;
}

/**
 * 讀記錄檔（同步；iCloud 檔要先在 run() 裡 ensureDownloaded）。
 * 回傳陣列；檔案存在卻讀不到或壞掉 → null（呼叫端不可覆寫，免得把整份記錄洗掉）。
 */
function loadLog() {
  for (const fm of fileManagers()) {
    let p;
    try {
      p = fm.joinPath(fm.documentsDirectory(), LOG_FILE);
      if (!fm.fileExists(p)) continue;
    } catch (e) { continue; }
    try { return LuckyCore.sanitizeLog(JSON.parse(fm.readString(p))); } catch (e) { return null; }
  }
  return [];
}
async function ensureDownloaded(name) {
  for (const fm of fileManagers()) {
    try {
      const p = fm.joinPath(fm.documentsDirectory(), name);
      if (fm.fileExists(p) && fm.downloadFileFromiCloud) await fm.downloadFileFromiCloud(p);
    } catch (e) { /* 本機檔或沒有檔 */ }
  }
}

/** 記錄這一局；回傳通知尾巴（沒存成功就回空字串，不吵） */
function recordRound(parsed, bRes) {
  if (!fileManagers().length) return '';
  const log = loadLog();
  if (log === null) return '｜記錄檔讀不到，這局未記錄';
  const r = LuckyCore.logRound(log, parsed, bRes, new Date());
  if (r.status === 'skip') return '';
  if (!saveText(LOG_FILE, JSON.stringify(r.log))) return '';
  return '｜已記錄 ' + r.log.length + ' 局';
}

async function readText(name) {
  for (const fm of fileManagers()) {
    try {
      const p = fm.joinPath(fm.documentsDirectory(), name);
      if (!fm.fileExists(p)) continue;
      if (fm.downloadFileFromiCloud) { try { await fm.downloadFileFromiCloud(p); } catch (e) { /* 本機檔 */ } }
      return fm.readString(p);
    } catch (e) { /* 換下一個 */ }
  }
  return null;
}

function inputText() {
  if (typeof args !== 'undefined' && args.shortcutParameter) {
    return Array.isArray(args.shortcutParameter) ? args.shortcutParameter.join('\n') : String(args.shortcutParameter);
  }
  if (typeof args !== 'undefined' && args.plainTexts && args.plainTexts.length) return args.plainTexts.join('\n');
  return null;
}

function analyze(text, opts) {
  const parsed = LuckyCore.parseText(text);
  const bRes = LuckyCore.strategyB(parsed.pct, SETTINGS);
  let hint = LuckyCore.hintText(bRes);
  const failed = hint.indexOf('辨識不全') >= 0;
  const stamp = typeof Date !== 'undefined' ? LuckyCore.formatTs(new Date()) : '';
  const report = '=== LuckyHint v' + LuckyCore.VERSION + ' ' + stamp + ' ===\n' +
    '解析：S=' + parsed.pct.S + ' B=' + parsed.pct.B + ' E=' + parsed.pct.E + ' O=' + parsed.pct.O +
    ' 倒數=' + parsed.countdown + ' 警告=' + parsed.warnings.join('、') + '\n' +
    '提示：' + hint + '\n=== 辨識原文 ===\n' + text + '\n';
  const saved = saveText(LAST_FILE, report);
  if (failed) {
    saveText(FAIL_FILE, report);
    // 剪貼簿在捷徑背景執行時可能寫不進去，所以檔案才是主要管道
    if (text && typeof Pasteboard !== 'undefined') { try { Pasteboard.copyString(text); } catch (e) { /* 略過 */ } }
    hint += saved ? '｜原文存於 Scriptable/' + FAIL_FILE : '｜原文未能存檔';
    hint += '｜v' + LuckyCore.VERSION;
  }
  let tail = '';
  if (!(opts && opts.noLog)) { try { tail = recordRound(parsed, bRes); } catch (e) { tail = ''; } }
  return (parsed.countdown !== null ? hint + '｜倒數 ' + parsed.countdown + 's' : hint) + tail;
}

async function alertOk(title, message) {
  const a = new Alert(); a.title = title; a.message = message || ''; a.addAction('OK'); await a.present();
}

async function showStats() {
  await ensureDownloaded(LOG_FILE);
  const log = loadLog();
  if (log === null) { await alertOk('看統計', LOG_FILE + ' 讀不到（檔案損毀或 iCloud 還沒下載好）'); return; }
  const text = LuckyCore.oddsStatsText(LuckyCore.oddsStats(log));
  const a = new Alert();
  a.title = '冷門勝率檢驗';
  a.message = text;
  a.addAction('拷貝文字');
  a.addCancelAction('關閉');
  if (await a.present() === 0) Pasteboard.copyString(text);
}

async function exportLog() {
  await ensureDownloaded(LOG_FILE);
  const log = loadLog();
  if (!log || !log.length) { await alertOk('匯出記錄', log === null ? LOG_FILE + ' 讀不到' : '還沒有記錄'); return; }
  const csv = '﻿' + LuckyCore.logToCsv(log);
  const name = 'LuckyHint-log-' + LuckyCore.formatTs(new Date()).slice(0, 10) + '.csv';
  const a = new Alert();
  a.title = '匯出 ' + log.length + ' 局（CSV）';
  a.addAction('存成檔案（檔案 App）');
  a.addAction('分享…');
  a.addAction('拷貝');
  a.addCancelAction('取消');
  const act = await a.present();
  if (act === 0) await DocumentPicker.exportString(csv, name);
  if (act === 1) await ShareSheet.present([csv]);
  if (act === 2) Pasteboard.copyString(csv);
}

async function clearLog() {
  await ensureDownloaded(LOG_FILE);
  const log = loadLog();
  const a = new Alert();
  a.title = '清除記錄？';
  a.message = '會刪掉全部 ' + (log ? log.length : '?') + ' 局記錄，無法復原。建議先「匯出記錄」。';
  a.addDestructiveAction('清除');
  a.addCancelAction('取消');
  if (await a.present() !== 0) return;
  await alertOk(saveText(LOG_FILE, '[]') ? '已清除' : '清除失敗');
}

/** 在 Scriptable App 裡直接按 ▶：看統計／匯出／清除記錄，看上次的辨識原文，或分析剪貼簿 */
async function appMenu() {
  const menu = new Alert();
  menu.title = 'LuckyHint v' + LuckyCore.VERSION;
  menu.message = '從捷徑執行時每局自動記錄到 ' + LOG_FILE + '；辨識不全時原文存在 ' + FAIL_FILE;
  menu.addAction('看統計');
  menu.addAction('匯出記錄');
  menu.addAction('清除記錄');
  menu.addAction('看上次失敗的辨識原文');
  menu.addAction('看最近一次的辨識原文');
  menu.addAction('分析剪貼簿的文字（不記錄）');
  menu.addCancelAction('關閉');
  let pick = await menu.present();
  if (pick === 0) { await showStats(); return null; }
  if (pick === 1) { await exportLog(); return null; }
  if (pick === 2) { await clearLog(); return null; }
  if (pick < 0) return null;
  pick -= 3;
  if (pick === 0 || pick === 1) {
    const name = pick === 0 ? FAIL_FILE : LAST_FILE;
    const body = await readText(name);
    const a = new Alert();
    a.title = name;
    a.message = body ? body.slice(0, 1500) + (body.length > 1500 ? '\n…（完整內容請按拷貝或分享）' : '') : '還沒有紀錄';
    if (body) { a.addAction('拷貝全部'); a.addAction('分享…'); }
    a.addCancelAction('關閉');
    const act = await a.present();
    if (body && act === 0) Pasteboard.copyString(body);
    if (body && act === 1) await ShareSheet.present([body]);
    return null;
  }
  if (pick === 2) return analyze(Pasteboard.pasteString() || '', { noLog: true });
  return null;
}

async function run() {
  const text = inputText();
  if (text === null && typeof Alert !== 'undefined' && !inShortcut) {
    const out = await appMenu();
    if (out) { const a = new Alert(); a.title = 'LuckyHint'; a.message = out; a.addAction('OK'); await a.present(); }
    return out || '';
  }
  await ensureDownloaded(LOG_FILE);
  const out = analyze(text || '');
  if (typeof Script !== 'undefined') Script.setShortcutOutput(out);
  return out;
}

if (typeof Script !== 'undefined') {
  run().then(() => Script.complete(), (e) => { Script.setShortcutOutput('⚠️ LuckyHint 錯誤：' + e); Script.complete(); });
} else if (typeof module === 'object') {
  module.exports = { output: analyze(inputText() || '') };
}

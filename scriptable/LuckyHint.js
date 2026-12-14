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
  skewLow: 38,         // 冷門方 ≤ 這個 % 才算傾斜
  skewHigh: 62,        // 熱門方 ≥ 這個 % 才算傾斜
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

  var VERSION = '2.1.0';

  // 三個 0~9 相加的組合數（總和 1000）；標準賠率 = 1000 / 組合數
  var COMBOS = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 63, 69, 73, 75, 75, 73, 69, 63, 55, 45, 36, 28, 21, 15, 10, 6, 3, 1];
  var TOTAL = 1000;
  var STD_ODDS = COMBOS.map(function (c) { return TOTAL / c; });
  var CORE_RANGE = [10, 17];
  var EXT_RANGE = [8, 19];
  var REMINDER = '比例封盤前會變動，EV 為估算';

  var SETTING_SPECS = {
    budget:      { def: 300,    min: 1,    max: 1e9,  label: '單局預算', hint: '策略 B 建議金額總額（兩組都推薦時平分）' },
    unit:        { def: 10,     min: 1,    max: 1e7,  label: '下注單位', hint: '金額取此倍數' },
    skewLow:     { def: 38,     min: 1,    max: 49,   label: '傾斜門檻（冷門 ≤ %）', hint: '策略 B' },
    skewHigh:    { def: 62,     min: 51,   max: 99,   label: '傾斜門檻（熱門 ≥ %）', hint: '策略 B' },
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
      if (!r.tilted) { r.status = 'skip'; r.reason = low >= 40 ? '無套利空間' : '接近但未達門檻'; return r; }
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
    findSpans(seg, /(^|[^A-Za-z])([SB])[ \t]*\n?[ \t]*([EO0])[ \t]*\n?[ \t]*(\d{1,2})(?![\d%.,kK])/g).forEach(function (sp) {
      var first = sp.m[2];
      var second = sp.m[3] === '0' ? 'O' : sp.m[3];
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

  function sums100(a, b) { return a > 0 && b > 0 && a < 100 && b < 100 && Math.abs(a + b - 100) <= 1; }

  /** 依序找兩組相鄰且加總 ≈100 的數字（先 S/B 再 E/O）；找不到回 null */
  function pairUp(vals) {
    for (var i = 0; i + 3 < vals.length; i++) {
      if (!sums100(vals[i], vals[i + 1])) continue;
      for (var j = i + 2; j + 1 < vals.length; j++) {
        if (sums100(vals[j], vals[j + 1])) return [vals[i], vals[i + 1], vals[j], vals[j + 1]];
      }
    }
    return null;
  }

  /**
   * 彩色小徽章上的「47%」常被辨識成「47」（% 不見）：找到 S B E O 標籤，
   * 取其後的裸數字，用 S+B=100、E+O=100 配對（號碼格的 0 不會誤中）。
   */
  function panelNumbers(text, excluded) {
    var toks = findSpans(text, /[^\s]+/g).filter(function (s) { return !overlaps(excluded, s.start, s.end); }).map(function (s) { return s.m[0]; });
    for (var i = 0; i < toks.length; i++) {
      var labelAt = [];
      if (/^SBE[O0]$/.test(toks[i])) labelAt = [i];
      else if (toks[i] === 'S') {
        var want = [/^B$/, /^E$/, /^[O0]$/], k = 0;
        labelAt = [i];
        for (var j = i + 1; j < toks.length && j <= i + 12 && k < 3; j++) {
          if (want[k].test(toks[j])) { labelAt.push(j); k++; }
        }
        if (k < 3) continue;
      } else continue;
      var vals = [];
      for (var t = i + 1; t < toks.length && t <= labelAt[labelAt.length - 1] + 12; t++) {
        if (labelAt.indexOf(t) >= 0) continue;
        var m = /^(\d{1,2}(?:\.\d+)?)%?$/.exec(toks[t]);
        if (m) vals.push(parseFloat(m[1]));
      }
      var got = pairUp(vals);
      if (got) return got;
    }
    return null;
  }

  // LuckyHint 自己的通知橫幅若還停在畫面上，會被一起截圖辨識（「比例 46%」「估 EV +9%」「倒數 6s」）→ 整行丟掉
  var OWN_HINT_LINE = /LuckyHint|[⚠✅⛔]|押\s*[SBEO]\s*\d|辨識不全|比例封盤|封盤前|為估算|估\s*EV|倒數\s*\d|未傾斜|≠\s*100|[｜|]\s*比例\s*\d/;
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
    var cd = findSpans(text, /(?:^|[^\dA-Za-z.])(\d{1,2}) ?(?:s|秒)(?![A-Za-z])/g).filter(function (s) { return !overlaps(excluded, s.start + s.m[0].indexOf(s.m[1]), s.end); })[0];
    if (cd) { r.countdown = parseInt(cd.m[1], 10); excluded.push({ start: cd.start, end: cd.end }); }

    // 百分比：有標籤（S 46%）依標籤，否則依出現順序 S B E O
    var preExcluded = excluded.slice(); // 徽章比例可能一半有 %、一半沒有，裸數字配對時要看得到 % 那幾個
    var pcts = findSpans(text, /(\d{1,3}(?:\.\d+)?)\s*%/g).filter(function (s) { return !overlaps(excluded, s.start, s.end); });
    var labeled = {};
    pcts.forEach(function (s) {
      var before = text.slice(Math.max(0, s.start - 6), s.start);
      var lm = before.match(/(?:^|[^A-Za-z])([SBEO])[^A-Za-z0-9%]*$/);
      if (lm && labeled[lm[1]] === undefined) labeled[lm[1]] = parseFloat(s.m[1]);
      excluded.push(s);
    });
    var keys = ['S', 'B', 'E', 'O'];
    var paired = pairUp(pcts.map(function (s) { return parseFloat(s.m[1]); }));
    var bare = paired ? null : panelNumbers(text, preExcluded);
    if (keys.every(function (k) { return labeled[k] !== undefined; })) {
      keys.forEach(function (k) { r.pct[k] = labeled[k]; });
    } else if (paired || bare) {
      // 依「S+B=100、E+O=100」配對：跳過混進來的雜訊 %，或徽章上 % 沒被辨識出來的裸數字
      (paired || bare).forEach(function (v, i) { r.pct[keys[i]] = v; });
    } else {
      pcts.slice(0, 4).forEach(function (s, i) { r.pct[keys[i]] = parseFloat(s.m[1]); });
      if (pcts.length < 4) r.warnings.push('百分比只找到 ' + pcts.length + ' 個');
    }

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

  return {
    VERSION: VERSION, COMBOS: COMBOS, TOTAL: TOTAL, STD_ODDS: STD_ODDS, CORE_RANGE: CORE_RANGE, EXT_RANGE: EXT_RANGE,
    REMINDER: REMINDER, SETTING_SPECS: SETTING_SPECS, ODDS_MODES: ODDS_MODES,
    defaultSettings: defaultSettings, sanitizeSettings: sanitizeSettings, sanitizeSettingsDetailed: sanitizeSettingsDetailed,
    toNum: toNum, effOdds: effOdds, strategyB: strategyB, hintText: hintText,
    emptyState: emptyState, allocate: allocate, strategyA: strategyA,
    normalizeText: normalizeText, parseText: parseText, codeOf: codeOf,
    sanitizeHistory: sanitizeHistory, makeEntry: makeEntry, upsertEntry: upsertEntry, autoSettle: autoSettle,
    sideHit: sideHit, settle: settle, computeStats: computeStats, toCsv: toCsv, formatTs: formatTs
  };
});

  return module.exports;
})();
// ===== CORE:END =====

function main() {
  let text = '';
  if (typeof args !== 'undefined' && args.shortcutParameter) {
    text = Array.isArray(args.shortcutParameter) ? args.shortcutParameter.join('\n') : String(args.shortcutParameter);
  } else if (typeof args !== 'undefined' && args.plainTexts && args.plainTexts.length) {
    text = args.plainTexts.join('\n');
  } else if (typeof Pasteboard !== 'undefined') {
    text = Pasteboard.pasteString() || ''; // 直接在 Scriptable 執行時，讀剪貼簿方便測試
  }
  const parsed = LuckyCore.parseText(text);
  let hint = LuckyCore.hintText(LuckyCore.strategyB(parsed.pct, SETTINGS));
  // 辨識不全時把原始辨識文字放進剪貼簿，方便貼給開發者加進 tests/fixtures/
  if (hint.indexOf('辨識不全') >= 0 && text && typeof Pasteboard !== 'undefined' && typeof config !== 'undefined' && config.runsInShortcut) {
    Pasteboard.copyString(text);
    hint += '｜原文已複製';
  }
  return parsed.countdown !== null ? hint + '｜倒數 ' + parsed.countdown + 's' : hint;
}

const output = main();
if (typeof Script !== 'undefined') {
  Script.setShortcutOutput(output);
  if (typeof config !== 'undefined' && !config.runsInShortcut) {
    const a = new Alert(); a.title = 'LuckyHint'; a.message = output; a.addAction('OK'); a.present().then(() => Script.complete());
  } else {
    Script.complete();
  }
} else if (typeof module === 'object') {
  module.exports = { output };
}

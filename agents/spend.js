"use strict";
/* Spend page. Extracted unchanged from the old fleet app (the chart code is the part that worked);
   everything else that app did is gone. Reads data/usage.json once on load. Reload = refresh. */

const S = { raw: { usage: null }, err: {}, ui: {} };
/* ------------------------------------------------------------------ utils */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const enc = encodeURIComponent;
const nowS = () => Date.now() / 1000;
const NR = "not recorded";
const slug = s => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
function span(s) {
  if (s == null) return NR;
  s = Math.max(0, Math.round(s));
  if (s < 60) return s + " s";
  if (s < 3600) return Math.round(s / 60) + " min";
  if (s < 86400) { const h = s / 3600; return (h < 10 ? h.toFixed(1) : Math.round(h)) + " h"; }
  const d = s / 86400; return (d < 10 ? d.toFixed(1) : Math.round(d)) + " d";
}
const ago = ts => ts == null ? NR : (nowS() - ts < 45 ? "just now" : span(nowS() - ts) + " ago");
const agoEl = ts => `<span class="js-ago" data-ts="${ts ?? ""}">${esc(ago(ts))}</span>`;
const fmtK = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n || 0));
const TZ = "America/Chicago";
const stamp = ts => ts == null ? "\u2014" : new Date(ts * 1000).toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const clock = ts => ts == null ? "\u2014" : new Date(ts * 1000).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });
const dayKey = ts => new Date(ts * 1000).toLocaleDateString("en-US", { timeZone: TZ, month: "short", day: "numeric" });
const unavail = n => !S.raw[n] || !!S.err[n];
const card = (title, body, o = {}) => `<section class="card${o.cls ? " " + o.cls : ""}"${o.id ? ` id="${o.id}"` : ""}><div class="card-h"><h2>${title}</h2>${o.aside || ""}</div>${body}</section>`;
const empty = m => `<p class="empty">${esc(m)}</p>`;
const noData = () => `<p class="empty">Data unavailable</p>`;
function bar(parts, cls = "") {   // [{n, cls, label}]
  const tot = parts.reduce((s, p) => s + p.n, 0);
  return `<div class="bar ${cls}" role="img" aria-label="${esc(parts.map(p => p.n + " " + p.label).join(", "))}">${tot ? parts.filter(p => p.n > 0).map(p => `<span class="seg seg-${p.cls}" style="flex:${p.n}" title="${p.n} ${esc(p.label)}"></span>`).join("") : '<span class="seg seg-idle" style="flex:1"></span>'}</div>`;
}


/* one list row: pill + name + one line + time. (Session rows used to open a drawer; they are plain rows now.) */
function row(o) {
  return `<li class="row">${o.pill || ""}<span class="nmwrap"><span class="nm">${esc(o.name)}</span>${o.sub ? `<span class="sub ln">${esc(o.sub)}</span>` : ""}</span>${o.line ? `<span class="ln line">${o.line}</span>` : ""}<span class="tm">${o.time || ""}</span></li>`;
}



/* ---------------------------------------------------------------- spend page */
/* Interactive cost/token analytics over usage.json's series block: hourly (any
 * day with detail) / daily / weekly / monthly stacked bars by project, click a
 * day to drill to its hours, click a legend chip to isolate a project, hover
 * for exact numbers. All client-side over S.raw.usage.series — no libs. */
const SPEND_RANGES = [["today", "Today", 1], ["7d", "Week", 7], ["30d", "Month", 30], ["90d", "3 mo", 90], ["180d", "6 mo", 180], ["365d", "Year", 365]];
const SPEND_COLORS = ["#1f4fd8", "#0e7490", "#17743f", "#b45309", "#9333ea", "#be123c", "#0f766e", "#a16207", "#4b5563"];
const spUI = () => (S.ui.spend ??= { range: "7d", metric: "cost", proj: null, day: null, sel: null });
const money = v => v >= 100 ? "$" + Math.round(v) : v >= 1 ? "$" + v.toFixed(2) : "$" + v.toFixed(3);
const spTok = v => v >= 1e9 ? (v / 1e9).toFixed(1) + "B" : v >= 1e6 ? (v / 1e6).toFixed(1) + "M" : v >= 1e3 ? Math.round(v / 1e3) + "k" : String(Math.round(v));
const spVal = (v, m) => m === "cost" ? money(v) : spTok(v);
const spDate = ds => { const [y, mo, d] = ds.split("-").map(Number); return new Date(y, mo - 1, d).toLocaleDateString(undefined, { month: "short", day: "numeric" }); };
const spDateFull = ds => { const [y, mo, d] = ds.split("-").map(Number); return new Date(y, mo - 1, d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }); };
const spDayBack = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const spMonday = ds => { const [y, mo, d] = ds.split("-").map(Number); const t = new Date(y, mo - 1, d); t.setDate(t.getDate() - ((t.getDay() + 6) % 7)); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };

function spMerge(store, key, b) {
  let g = store.get(key);
  if (!g) { g = { key, runs: 0, ms: 0, tc: 0, api: 0, cost: {}, ce: {}, tok: {}, inp: {}, out: {}, rsn: {}, cr: {}, cc: {} }; store.set(key, g); }
  for (const m of ["runs", "ms", "tc", "api"]) g[m] += b[m] || 0;
  for (const m of ["cost", "ce", "tok", "inp", "out", "rsn", "cr", "cc"]) for (const [p, v] of Object.entries(b[m] || {})) g[m][p] = (g[m][p] || 0) + v;
  return g;
}
/* cost seen by the eye = real billed + estimated-for-unpriced endpoints */
const spBVal = (b, metric, k) => metric === "cost"
  ? ((b.cost || {})[k] || 0) + ((b.ce || {})[k] || 0)
  : (b[metric] || {})[k] || 0;
const spMetricTot = (b, metric, keys) => metric === "act"
  ? (b.ms || 0) + (b.tc || 0)
  : keys.reduce((s, k) => s + spBVal(b, metric, k), 0);
function spSeriesTot(bk, keys) { const t = {}; for (const m of ["cost", "tok", "cr"]) { t[m] = {}; for (const k of keys) t[m][k] = bk.reduce((s, b) => s + spBVal(b, m, k), 0); } return t; }
const spSplitSum = (d, proj) => proj ? (d || {})[proj] || 0 : Object.values(d || {}).reduce((s, v) => s + v, 0);

/* Buckets: [{key,label,sub,runs,cost,tok,...}] — day objects carry sub=ISO date
 * so click-through to hourly works for any day with detail. */
function spPrepare(u, su) {
  const s = u.series, win = SPEND_RANGES.find(r => r[0] === su.range) || SPEND_RANGES[1], days = s.day || [];
  if (su.day || su.range === "today") {
    const dkey = su.day || spDayBack(0), hrs = (s.hour || {})[dkey] || [];
    const bk = hrs.map(h => ({ ...h, key: "h" + h.h, bKey: dkey, label: (h.h % 12 || 12) + (h.h < 12 ? "a" : "p"), hour: true }));
    if (bk.length) return { unit: "hour", rangeLabel: win[1], dayLabel: su.day ? spDateFull(su.day) : "Today", bKey: dkey, bk, hourly: true };
    if (su.day) return { unit: "hour", rangeLabel: win[1], dayLabel: spDateFull(su.day), bKey: dkey, bk: [], hourly: true };
  }
  const store = new Map();
  const cut = spDayBack(win[2] - 1), recent = days.filter(b => b.d >= cut);
  const unit = win[2] >= 365 ? "month" : win[2] >= 90 ? "week" : "day";
  recent.forEach(b => spMerge(store, unit === "month" ? b.d.slice(0, 7) : unit === "week" ? spMonday(b.d) : b.d, { ...b, key: b.d }));
  const bk = [...store.values()].map(g => ({
    ...g, sub: g.key, bKey: g.key,
    label: unit === "month" ? new Date(+g.key.slice(0, 4), +g.key.slice(5, 7) - 1, 1).toLocaleDateString(undefined, { month: "short" }) : spDate(g.key),
  }));
  return { unit, rangeLabel: win[1], bk, lastLabel: unit === "day" ? "Today" : unit === "week" ? "This week" : "This month", lastRuns: recent.length ? recent[recent.length - 1].runs : 0 };
}

function niceScale(mx) {
  if (!(mx > 0)) return { max: 1, ticks: [0.5, 1] };
  const p = Math.pow(10, Math.floor(Math.log10(mx))), n = mx / p;
  const top = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  return { max: top, ticks: [top / 2, top] };
}

function spChart(prep, keys, color, metric, sel, proj) {
  const bk = prep.bk, n = bk.length;
  if (!n || !bk.reduce((s, b) => s + (b.runs || 0), 0)) return `<div class="sp-empty">Nothing recorded in this window yet.</div>`;
  const HOUR = (S.raw.usage.series.hour || {});
  const ACT = metric === "act";
  const partsOf = b => ACT
    ? [["messages", b.ms || 0, "#17743f"], ["tool calls", b.tc || 0, "#b45309"]]
    : keys.map(k => [k, spBVal(b, metric, k), color[k]]).filter(x => x[1]);
  const W = 760, H = 250, L = 54, R = 6, T = 12, B = 26, iw = W - L - R, ih = H - T - B;
  const totals = bk.map(b => partsOf(b).reduce((s, [, v]) => s + v, 0));
  const { max, ticks } = niceScale(Math.max(...totals));
  const bw = iw / n, pad = Math.min(5, bw * 0.18);
  let g = "";
  const axv = (v) => ACT ? spTok(v) : spVal(v, metric);
  for (const tv of [0, ...ticks]) {
    const y = T + ih - tv / max * ih;
    g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text class="ax" x="${L - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${axv(tv)}</text>`;
  }
  const step = Math.max(1, Math.ceil(n / 13));
  let cols = "";
  bk.forEach((b, i) => {
    const x = L + i * bw, w = Math.max(2, bw - pad * 2), x0 = x + pad;
    const selCls = sel === i ? " is-sel" : "";
    const drill = !prep.hourly && b.sub && HOUR[b.sub];
    let acc = 0, segs = "";
    for (const [k, v, c] of partsOf(b)) {
      if (!v) continue;
      const h = Math.max(1, v / max * ih);
      const y = T + ih - acc - h; acc += v / max * ih;
      const share = totals[i] ? Math.round(v / totals[i] * 100) : 0;
      segs += `<rect class="cs" x="${x0.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${c}" data-tip="${esc((b.sub && !prep.hourly ? spDateFull(b.sub) : b.label) + (prep.hourly ? " · " + String(b.h).padStart(2, "0") + ":00" : "") + " — " + k + ": " + (ACT ? spTok(v) : spVal(v, metric)) + " · " + share + "% of " + axv(totals[i]) + (b.runs ? " · " + Math.round(b.runs) + " sessions" : ""))}"/>`;
    }
    if (!acc) segs = `<rect class="cs0" x="${x0.toFixed(1)}" y="${(T + ih - 1).toFixed(1)}" width="${w.toFixed(1)}" height="1"/>`;
    const top = T + ih - acc;
    const lab = (i % step === 0 || i === n - 1) ? `<text class="ax xl${i === n - 1 ? " xl-last" : ""}" x="${(x0 + w / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle">${esc(b.label)}</text>` : "";
    cols += `<g class="col${selCls}${drill ? " can-drill" : ""}" data-sp="col" data-i="${i}"${b.sub ? ` data-day="${esc(b.sub)}"` : ""}>`
      + `<rect class="hit" x="${x.toFixed(1)}" y="${T}" width="${bw.toFixed(1)}" height="${ih}"/>`
      + `<g class="segs">${segs}</g><line class="cap" x1="${x0.toFixed(1)}" x2="${(x0 + w).toFixed(1)}" y1="${(top - 3).toFixed(1)}" y2="${(top - 3).toFixed(1)}"/>${lab}</g>`;
  });
  const mLabel = ACT ? "messages + tool calls" : metric === "cost" ? "spend (billed + estimated)" : "gross tokens";
  return `<svg class="sp-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${metric} per ${prep.unit}${proj && !ACT ? " for " + proj : ""}">${g}${cols}</svg><p class="sp-hint">${esc("Bars are " + mLabel + " per " + prep.unit + (prep.hourly ? "" : " · click a day with detail to see its hours"))}</p>`;
}

function spLegend(keys, sumOf, color, metric) {
  return `<div class="legend sp-legend"><button class="leg${!keys.length ? " is-on" : ""}" data-sp="proj" data-v="">all</button>`
    + sumOf.map(({ k, v }) => `<button class="leg${keys.length === 1 && keys[0] === k ? " is-on" : ""}" data-sp="proj" data-v="${esc(k)}"><i class="sw" style="background:${color[k]}"></i>${esc(k === "other" ? "other projects" : k)} <b>${spVal(v, metric)}</b></button>`).join("") + "</div>";
}

function spComposePanel(prep, proj) {
  const sum = m => prep.bk.reduce((s, b) => s + spSplitSum(b[m], proj), 0);
  const runs = Math.round(prep.bk.reduce((s, b) => s + (b.runs || 0), 0));
  const inp = sum("inp"), out = sum("out"), rsn = sum("rsn"), cr = sum("cr"), cc = sum("cc");
  const tot = inp + out + rsn + cr + cc;
  const parts = [{ n: cr, cls: "spcr", label: "cache reads" }, { n: cc, cls: "spcc", label: "cache writes" },
                 { n: inp, cls: "spin", label: "fresh input" }, { n: rsn, cls: "sprs", label: "reasoning" },
                 { n: out, cls: "spout", label: "output" }].filter(p => p.n > 0);
  const fresh = inp + Math.max(0, out + rsn);
  const insight = tot === 0 ? "" : (cr > fresh * 10
    ? "Cache is doing the heavy lifting — reads dwarf fresh work (" + (fresh ? (cr / fresh).toFixed(0) : "∞") + "× fresh), the cheap path."
    : cr > 0
      ? "Cache reads ≈ " + (cr / fresh).toFixed(1) + "× fresh tokens across " + runs + " sessions — if this drops, prompts are missing their cache."
      : inp > 20 * Math.max(1, out + rsn)
        ? "Almost all volume is re-sent context: " + (inp / Math.max(1, out + rsn)).toFixed(0) + " input tokens per token generated, uncached — the signature of long agent loops on self-hosted endpoints."
        : "");
  return `<h3 class="d-s sp-c-h">Token composition · ${proj ? esc(proj) : "all projects"}</h3>`
    + (parts.length ? bar(parts, "sp-cache") : `<p class="meta">No tokens in this window.</p>`)
    + `<p class="meta">fresh in ${spTok(inp)} · out ${spTok(out)} · reasoning ${spTok(rsn)} · cache reads ${spTok(cr)} · writes ${spTok(cc)}</p>`
    + (insight ? `<p class="meta">${esc(insight)}</p>` : "");
}

function spModelsPanel(u) {
  const ms = (u.series || {}).models || [];
  if (!ms.length) return "";
  const mx = Math.max(...ms.map(m => m.real + m.est), 0.01);
  const rows = ms.filter(m => m.tok > 0).slice(0, 8).map(m => {
    const v = m.real + m.est, lbl = m.est > 0 && m.real <= 0 ? "~$" + (v >= 100 ? Math.round(v) : v.toFixed(2)) + " est." : money(v);
    return `<div class="sp-mod"><span class="sp-mod-n" title="${esc(m.m)}">${esc(m.m)}</span>`
      + `<span class="sp-mod-t"><i style="width:${Math.max(1, v / mx * 100).toFixed(1)}%;background:${m.est > 0 && m.real <= 0 ? "repeating-linear-gradient(135deg,#0e7490,#0e7490 6px,#1294b6 6px,#1294b6 12px)" : "#1f4fd8"}"></i></span>`
      + `<span class="sp-mod-v num">${lbl} <em>${spTok(m.tok)} tok · ${m.s} sess</em></span></div>`;
  }).join("");
  return `<h3 class="d-s">Models · last 12 months</h3>${rows}`
    + `<p class="meta"><span class="sp-estkey"></span> dashed = estimated at public list-price equivalents — these endpoints report no pricing.</p>`;
}

/* year-scale calendar heatmap: 7 rows (Mon–Sun) × one column per week */
function spHeat(days, metric, proj) {
  const val = b => metric === "act" ? (b.ms || 0) + (b.tc || 0)
    : metric === "tok" ? spSplitSum(b.tok, proj)
    : spSplitSum(b.cost, proj) + spSplitSum(b.ce, proj);
  const fmt = v => metric === "cost" ? money(v) : spTok(v);
  const byDay = new Map(days.map(b => [b.d, b]));
  const mx = Math.max(...days.map(val), 1e-9);
  const last = new Date(); const start = new Date(last); start.setDate(start.getDate() - 364);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));      // back to Monday
  const CELL = 12, GAP = 3;
  let cols = 0, maxDay = 0;
  const d0 = new Date(start);
  maxDay = Math.round((new Date(last.getFullYear(), last.getMonth(), last.getDate()) - d0) / 864e5);
  cols = Math.floor(maxDay / 7) + 1;
  const W = cols * (CELL + GAP) + 24, H = 7 * (CELL + GAP) + 24, L = 20;
  let html = "", months = "";
  for (let i = 0; i <= maxDay; i++) {
    const d = new Date(d0); d.setDate(d0.getDate() + i);
    if (d > last) continue;
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const col = Math.floor(i / 7), row = (d.getDay() + 6) % 7;
    const x = L + col * (CELL + GAP), y = 14 + row * (CELL + GAP);
    const b = byDay.get(key), v = b ? val(b) : 0;
    const a = v > 0 ? 0.10 + 0.90 * Math.pow(v / mx, 0.65) : 0;
    const drill = b && (S.raw.usage.series.hour || {})[key];
    const tip = key + (v ? " — " + fmt(v) + (metric === "cost" ? "" : metric === "act" ? " msgs+tools" : " tokens") + " · " + Math.round(b.runs || 0) + " sessions" : " — quiet");
    if (!col && row === 0) html += "";
    if (d.getDate() <= 7 && row === 0 && col > 0) months += `<text class="ax" x="${x}" y="9">${d.toLocaleDateString(undefined, { month: "short" })}</text>`;
    html += `<g${drill ? ` class="col can-drill" data-sp="col" data-i="-1" data-day="${key}"` : ""}>`
      + `<rect class="sp-hc${v ? "" : " off"}" x="${x}" y="${y}" width="${CELL}" height="${CELL}" rx="2.5"${v ? ` fill="rgba(31,79,216,${a.toFixed(3)})"` : ""}${v || drill ? ` data-tip="${esc(tip)}"` : ""}/>`
      + (v && !drill ? `<title>${esc(tip)}</title>` : "") + `</g>`;
  }
  const wd = ["", "Wed", "", "Fri", "", "Sun", ""];
  const wlab = wd.map((w, r) => w ? `<text class="ax" x="0" y="${23 + r * (CELL + GAP)}">${w}</text>` : "").join("");
  return `<svg class="sp-svg sp-heat" viewBox="0 0 ${W} ${H}" role="img" aria-label="daily ${metric} calendar">${months}${wlab}${html}</svg>`
    + `<p class="sp-hint">Each square is one day (brighter = more ${metric === "cost" ? "spend" : metric === "act" ? "activity" : "tokens"}); click a day with hourly detail.</p>`;
}

function spSessionRows(u, prep, proj) {
  const win = SPEND_RANGES.find(r => r[1] === prep.rangeLabel);
  let lo = 0, hi = Infinity;
  if (prep.hourly) { lo = new Date(prep.bKey + "T00:00:00").getTime(); hi = lo + 864e5; }
  else if (win && win[0] !== "today") lo = new Date(spDayBack(win[2] - 1) + "T00:00:00").getTime();
  else if (win) lo = new Date(spDayBack(0) + "T00:00:00").getTime();
  const capped = win && (win[2] >= 90);
  const ss = (u.sessions || []).filter(s => s.started_at >= lo && s.started_at < hi && (!proj || (proj === "other" ? !(u.series.projects || []).includes(s.label) : s.label === proj))).slice(0, 12);
  if (!ss.length) return "";
  return `<h3 class="d-s">Sessions in view${capped ? " (latest 40 published)" : ""}</h3><ul class="rows">`
    + ss.map(s => {
      const c = (s.cost_real || 0) + (s.cost_est || 0);
      return row({
        name: s.label, sub: `${s.src === "hermes" ? "hermes" : "claude"} · ${(s.models || []).join(", ") || "model n/r"} · ${clock(s.started_at / 1000)}${s.msgs ? " · " + s.msgs + " msgs / " + s.tools + " tools" : ""}${s.dur_s ? " · " + Math.round(s.dur_s / 60) + " min" : ""}`,
        line: `out ${fmtK(s.tokens?.output)} · think ${fmtK(s.tokens?.thinking)} · cache ${fmtK(s.tokens?.cache_read)}`,
        time: (s.cost_est > 0 && !(s.cost_real > 0) ? "~" : "") + money(c), href: "#/spend/sess/" + s.started_at, fk: "sp:" + s.started_at,
      });
    }).join("") + "</ul>";
}

function spendPage() {
  const u = S.raw.usage, su = spUI();
  if (!u) return card("Spend", unavail("usage"));
  if (!u.series) return card("Spend", empty("Time series not published yet — the next daemon sample will include it."));
  const prep = spPrepare(u, su);
  const allKeys = [...(u.series.projects || []), "other"];
  const color = Object.fromEntries(allKeys.map((k, i) => [k, SPEND_COLORS[i % SPEND_COLORS.length]]));
  const keys = su.proj ? allKeys.filter(k => k === su.proj) : allKeys;
  const win = SPEND_RANGES.find(r => r[0] === su.range) || SPEND_RANGES[1];
  const ACT = su.metric === "act";

  /* hero totals over the window vs previous window of equal length (day-grain) */
  const csum = arr => arr.reduce((s, b) => s + spSplitSum(b.cost, su.proj) + spSplitSum(b.ce, su.proj), 0);
  const esum = arr => arr.reduce((s, b) => s + spSplitSum(b.ce, su.proj), 0);
  const tsum = arr => arr.reduce((s, b) => s + spSplitSum(b.tok, su.proj), 0);
  const ksum = (arr, m) => Math.round(arr.reduce((s, b) => s + (b[m] || 0), 0));
  const curD = u.series.day.filter(b => b.d >= spDayBack(win[2] - 1));
  const prevD = u.series.day.filter(b => b.d >= spDayBack(win[2] * 2 - 1) && b.d < spDayBack(win[2] - 1));
  const cost = csum(curD), pCost = csum(prevD), tok = tsum(curD), pTok = tsum(prevD), est = esum(curD);
  const runs = ksum(curD, "runs"), msgs = ksum(curD, "ms"), tools = ksum(curD, "tc"), apis = ksum(curD, "api");
  const delta = (c, p, lbl) => p > 0.005 ? (c >= p ? "▲ " : "▼ ") + Math.abs(Math.round((c / p - 1) * 100)) + "% vs prev " + lbl : "";
  const dLbl = win[0] === "today" ? "day" : win[1].toLowerCase();

  const rangeChips = `<div class="seg-t">${SPEND_RANGES.map(([k, l]) => `<button class="chip${!su.day && su.range === k ? " is-on" : ""}" data-sp="range" data-v="${k}">${l}</button>`).join("")}</div>`;
  const metricChips = `<div class="seg-t">${[["cost", "Cost"], ["tok", "Tokens"], ["act", "Activity"]].map(([k, l]) => `<button class="chip${su.metric === k ? " is-on" : ""}" data-sp="metric" data-v="${k}">${l}</button>`).join("")}</div>`;

  const tTot = spSeriesTot(prep.bk, keys);
  const sumOf = keys.map(k => ({ k, v: tTot[su.metric === "act" ? "cost" : su.metric][k] })).filter(x => x.v > 0).sort((a, b) => b.v - a.v);
  const actTot = Math.round(prep.bk.reduce((s, b) => s + (b.ms || 0) + (b.tc || 0), 0));
  const heroVal = ACT ? spTok(msgs + tools) : su.metric === "cost" ? money(cost) : spTok(tok);
  const estNote = !ACT && su.metric === "cost" && est > 0.005 ? ` <span class="sp-esttag">~${money(est)} est.</span>` : "";
  const head = `<p class="bignum num">${heroVal}${estNote} <span>${esc(su.proj || "all projects")}${ACT ? "" : " · " + esc(su.metric === "cost" ? "tokens " + spTok(tok) : "spend " + money(cost))} · ${esc(win[1])}</span></p>`
    + `<p class="meta">${runs} sessions · ${msgs.toLocaleString()} messages · ${tools.toLocaleString()} tool calls · ${apis.toLocaleString()} API calls${ACT ? " · " + money(cost) + " spend" : " · " + delta(ACT ? 0 : su.metric === "cost" ? cost : tok, su.metric === "cost" ? pCost : pTok, dLbl)}</p>`
    + `<h3 class="d-s">Per ${prep.hourly ? "hour" : prep.unit}${prep.dayLabel ? " · " + esc(prep.dayLabel) : ""}</h3>`
    + (prep.dayLabel && su.day ? `<p class="sp-drill"><button class="btn-q" data-sp="back" data-v="${esc(su._from || su.range)}">‹ ${esc(prep.rangeLabel)}</button><span>${esc(prep.dayLabel)} · hourly detail</span></p>` : "")
    + rangeChips + metricChips
    + `<div class="sp-chartwrap">${spChart(prep, keys, color, su.metric, su.sel, su.proj)}<div class="ctip" hidden></div></div>`
    + (ACT ? `<p class="meta"><span class="leg-sw" style="background:#17743f"></span>messages&nbsp;&nbsp;<span class="leg-sw" style="background:#b45309"></span>tool calls — project filter does not apply to activity.</p>`
           : spLegend(keys.length === allKeys.length ? [] : keys, sumOf, color, su.metric))
    + (su.proj ? `<p class="meta"><button class="btn-q" data-sp="proj" data-v="">show all projects</button></p>` : "")
    + (prep.lastRuns ? `<p class="meta">${esc(prep.lastLabel)} so far: ${prep.lastRuns} sessions.</p>` : "");

  const cal = `<div class="sp-chartwrap">${spHeat(u.series.day, su.metric, su.proj)}<div class="ctip" hidden></div></div>`;
  const sessHtml = spSessionRows(u, prep, su.proj);
  const modelRows = ((u.series.models) || []).map(m => ({
    label: m.m, cost_usd: (m.real || 0) + (m.est || 0), sessions: m.s, _tok: m.tok,
    _estOnly: m.est > 0 && !(m.real > 0),
  }));
  return kpiRow(u)
    + card("Spend & tokens", head)
    + card("Calendar · last 12 months", cal)
    + insCard("Spend by kind", "Last 7 days · sub-agent / discord channel / cron / oneshot / claude-cli.", u.by_kind)
    + insCard("Spend by agent profile", "Last 7 days · every Hermes profile database on the box plus Claude CLI logs.", u.by_profile)
    + insCard("Spend by project", "Last 7 days.", u.by_project)
    + insCard("Spend by model", "Last 12 months · dashed bars are estimated at list-price equivalents (endpoint reports no price).", modelRows)
    + card("Models", spModelsPanel(u) || empty("No model breakdown published yet."))
    + card("Token composition", spComposePanel(prep, su.proj))
    + (sessHtml ? card("Sessions in view", sessHtml) : "")
    + topSessionsCard(u);
}


/* ------------------------------------------------------------------ insights (usage-v4 rollups) */
const KIND_CLR = { subagent: "#9333ea", discord: "#1f4fd8", cron: "#17743f", oneshot: "#0f766e", local: "#6f6b63", desktop: "#6f6b63", "claude-cli": "#b45309" };
const insCost = r => r.cost_usd != null ? +r.cost_usd : (r.real || 0) + (r.est || 0);
const insTok = r => r._tok != null ? spTok(r._tok)
  : spTok((r.input || 0) + (r.output || 0) + (r.thinking || 0) + (r.cache_read || 0) + (r.cache_creation || 0));
function insCard(title, note, rows) {
  const body = (!rows || !rows.length) ? `<p class="meta">No data in window.</p>`
    : ((list) => {
        const mx = Math.max(...list.map(insCost), 1e-9);
        return list.map(r => {
          const v = insCost(r);
          const fill = r._estOnly ? "repeating-linear-gradient(135deg,#0e7490,#0e7490 6px,#1294b6 6px,#1294b6 12px)" : (KIND_CLR[r.label] || "#1f4fd8");
          return `<div class="sp-mod"><span class="sp-mod-n" title="${esc(r.label)}">${esc(r.label)}</span>`
            + `<span class="sp-mod-t"><i style="width:${Math.max(1, v / mx * 100).toFixed(1)}%;background:${fill}"></i></span>`
            + `<span class="sp-mod-v num">${money(v)} <em>${(r.sessions || 0).toLocaleString()} sess · ${insTok(r)} tok</em></span></div>`;
        }).join("");
      })(rows.slice().sort((a, b) => insCost(b) - insCost(a)));
  return `<section class="card"><div class="card-h"><h2>${esc(title)}</h2></div>${note ? `<p class="sec-note">${esc(note)}</p>` : ""}${body}</section>`;
}
function kpiRow(u) {
  const T = u.today || {}, W = u.week || {};
  const tk = r => (r.input || 0) + (r.output || 0) + (r.thinking || 0) + (r.cache_read || 0) + (r.cache_creation || 0);
  const cell = (label, val, sub) => `<div class="stat"><b class="num">${val}</b><span>${esc(label)}${sub ? " · " + esc(sub) : ""}</span></div>`;
  return `<div class="stats">`
    + cell("Spend today", money(T.cost_usd || 0), (T.sessions || 0).toLocaleString() + " sessions")
    + cell("Spend this week", money(W.cost_usd || 0), (W.sessions || 0).toLocaleString() + " sessions")
    + cell("Tokens today", spTok(tk(T)), (T.tools || 0).toLocaleString() + " tool calls")
    + cell("Tokens this week", spTok(tk(W)), (W.tools || 0).toLocaleString() + " tool calls")
    + cell("API calls today", (T.api_s || 0).toLocaleString(), (T.msgs || 0).toLocaleString() + " msgs")
    + cell("API calls this week", (W.api_s || 0).toLocaleString(), (W.msgs || 0).toLocaleString() + " msgs")
    + `</div>`;
}

/* sortable top-60 sessions table (usage-v4 sessions pool) */
const TS_COLS = [
  ["started", s => stamp(s.started_at / 1000), false],
  ["label", s => esc(s.label), false],
  ["kind", s => `<span class="tag">${esc(s.chan || s.src)}</span>`, false],
  ["profile", s => esc(s.profile || s.src), false],
  ["models", s => esc((s.models || []).join(", ") || "—"), false],
  ["tokens", s => spTok(tsTok(s)), true],
  ["msgs", s => (s.msgs || 0).toLocaleString(), true],
  ["tools", s => (s.tools || 0).toLocaleString(), true],
  ["dur", s => span(s.dur_s), true],
  ["spend", s => (s.cost_est > 0 && !(s.cost_real > 0) ? "~" : "") + money((s.cost_real || 0) + (s.cost_est || 0)), true],
];
const tsTok = s => { const t = s.tokens || {}; return t.tot != null ? t.tot : (t.input || 0) + (t.output || 0) + (t.thinking || 0) + (t.cache_read || 0) + (t.cache_creation || 0); };
const TS_VALS = {
  started: s => s.started_at, label: s => String(s.label).toLowerCase(), kind: s => s.chan || s.src,
  profile: s => s.profile || s.src, models: s => (s.models || []).join(","), tokens: tsTok,
  msgs: s => s.msgs || 0, tools: s => s.tools || 0, dur: s => s.dur_s || 0, spend: s => (s.cost_real || 0) + (s.cost_est || 0),
};
const TS = { key: "spend", dir: -1 };
function topSessionsCard(u) {
  const rows = (u.sessions || []).slice();
  if (!rows.length) return "";
  const val = TS_VALS[TS.key];
  rows.sort((a, b) => { const va = val(a), vb = val(b); const c = typeof va === "string" ? va.localeCompare(vb) : (va || 0) - (vb || 0); return TS.dir === -1 ? -c : c; });
  const head = TS_COLS.map(([k, , n]) => `<th data-tsort="${k}" class="${n ? "num" : ""}">${k}${TS.key === k ? (TS.dir === -1 ? " ↓" : " ↑") : ""}</th>`).join("");
  const body = rows.slice(0, 60).map(s => `<tr>${TS_COLS.map(([, f, n]) => `<td class="${n ? "num" : ""}">${f(s)}</td>`).join("")}</tr>`).join("");
  return card("Top sessions by spend", `<p class="sec-note">Top 60 by spend across every Hermes profile DB and Claude CLI log · click a column to sort.</p><div class="tbl-wrap"><table class="tbl ts-tbl"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`);
}

/* ------------------------------------------------------------------ shell */
const rerender = () => { $("#view").innerHTML = spendPage(); };
function stampLine() {
  const u = S.raw.usage, g = u && u._generated ? Date.parse(u._generated) / 1000 : null;
  const el = $("#asof"); if (!el) return;
  el.textContent = g ? "Usage as of " + stamp(g) + " (" + ago(g) + ") · reload for newer data" : "Usage data not published";
}
async function boot() {
  try {
    const r = await fetch("data/usage.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("usage HTTP " + r.status);
    S.raw.usage = await r.json();
  } catch (e) { S.err.usage = String(e.message || e); }
  rerender(); stampLine();
}
document.addEventListener("click", e => {
  const t = e.target;
  if (t.closest("[data-act=reload]")) return location.reload();
  const tso = t.closest("[data-tsort]");
  if (tso) { const k = tso.dataset.tsort; if (TS.key === k) TS.dir = -TS.dir; else { TS.key = k; TS.dir = -1; } rerender(); return; }
  const sp = t.closest("[data-sp]");
  if (!sp) return;
  const kind = sp.dataset.sp, v = sp.dataset.v, su = spUI();
  if (kind === "range") { su.range = v; su.day = null; su.sel = null; }
  else if (kind === "metric") { su.metric = v; }
  else if (kind === "proj") { su.proj = (!v || su.proj === v) ? null : v; su.sel = null; }
  else if (kind === "back") { su.day = null; su.sel = null; su.range = v || su.range; }
  else if (kind === "col") {
    const node = sp.closest("[data-i]"); if (!node) return;
    const i = +node.dataset.i, day = node.dataset.day;
    if (su.day) su.sel = su.sel === i ? null : i;
    else if (day && (S.raw.usage?.series?.hour || {})[day]) { su._from = su.range; su.day = day; su.sel = null; }
    else return;
  } else return;
  e.preventDefault(); rerender();
  const f = t.closest("button"); if (f && document.contains(f)) f.focus();
});
/* chart hover tooltip: one floating node beside the cursor */
document.addEventListener("mousemove", e => {
  const wrap = e.target.closest && e.target.closest(".sp-chartwrap"); if (!wrap) return;
  const seg = e.target.closest("[data-tip]"), tip = wrap.querySelector(".ctip");
  if (!seg || !tip) { if (tip) tip.hidden = true; return; }
  tip.textContent = seg.getAttribute("data-tip"); tip.hidden = false;
  const r = wrap.getBoundingClientRect();
  let x = e.clientX - r.left + 14, y = e.clientY - r.top - 34;
  x = Math.max(4, Math.min(x, r.width - tip.offsetWidth - 4)); y = Math.max(2, y);
  tip.style.left = x + "px"; tip.style.top = y + "px";
});
document.addEventListener("mouseout", e => {
  const wrap = e.target.closest && e.target.closest(".sp-chartwrap"); if (!wrap) return;
  if (!wrap.contains(e.relatedTarget)) { const tip = wrap.querySelector(".ctip"); if (tip) tip.hidden = true; }
});
document.addEventListener("DOMContentLoaded", boot);

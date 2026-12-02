/* Hermes Fleet — Control Room, static frontend (v9).
   Vanilla JS, zero external assets. Fetches ./data/{fleet,court,worklog}.json
   every 60 s; all rendering is from those three files and nothing else. */
"use strict";
(() => {

const $  = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

const CHIP = { RUNNING:["run","Running"], WAITING:["wait","Waiting"], IDLE:["idle","Idle"],
               STALLED:["stall","Stalled"], FAILED:["fail","Failed"], DONE:["done","Done"] };
const VSTATE = { cast:["done","Sealed"], abstain:["idle","Abstained"], failed:["stall","Ballot failed"],
                 pending:["wait","Pending"], recused:["idle","Recused"], away:["idle","Not seated"] };
const GLOSSARY = [
  ["PI","Principal investigator — the human who owns the projects. Some decisions need them; they are made in a private channel, never on this page."],
  ["HEP","Hermes Ear Precedent — a docketed Court ruling, cited HEP-YYYY-NNN, that binds future work."],
  ["Court / bench","Ten named jurist seats that vote PASS or REWORK on a case packet."],
  ["quorum","Minimum counted ballots for a ruling (see the rule box on the Court tab)."],
  ["confidence","A jurist's self-reported certainty in its own ballot, 0–100%."],
  ["recast","A seat whose first ballot failed was re-run once; the new ballot carries the vote."],
  ["dissent","A ballot on the losing side of the majority."],
  ["tick","One pass of the driver's supervision loop (every few minutes)."],
  ["gist","A short public-safe summary of what an agent is doing. Secrets, paths and private decision content are scrubbed before publishing, so some gists read \u201c[withheld]\u201d."],
  ["stale","No recorded activity for 30+ minutes."],
  ["waiting on PI","The agent is blocked on a human decision. That is all this page shows about it, by design."],
  ["calls","Tool calls made by the agent's current session."],
  ["one-shot run","A delegated run the default agent spawned and which exits when done."],
  ["standby","A project agent with no tasks assigned right now."],
];

const state = {
  tab: "overview",
  data: { fleet: null, court: null, worklog: null },
  auto: true, streamPaused: false,
  sub: { states: new Set(), q: "" },
  disp: { target: "", q: "" },
  drawer: null,               // {type, id}
  seen: new Set(),            // dispatch event keys already shown (for entry animation)
  first: true,
};

/* ---------------- formatting (one time system: viewer-local + relative) ---------------- */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const tzName = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return "local time"; } };
const fmtClock = (ts, sec) => ts == null ? "\u2014"
  : new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(sec ? { second: "2-digit" } : {}) });
const fmtDate = ts => ts == null ? "\u2014" : new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
function fmtAge(s) {
  if (s == null) return "\u2014";
  s = Math.max(0, Math.round(s));
  if (s < 90) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 172800) return (s / 3600).toFixed(1) + "h ago";
  return Math.floor(s / 86400) + "d ago";
}
const ageNow = ts => ts == null ? null : Math.max(0, Math.round(Date.now() / 1000 - ts));
function fmtDur(s) {
  if (s == null) return "\u2014";
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  return h ? `${h}:${String(m).padStart(2,"0")}:${String(s % 60).padStart(2,"0")}`
           : (m ? `${m}m ${String(s % 60).padStart(2,"0")}s` : `${s}s`);
}
function pill(status, { stale, wpi, label, sub } = {}) {
  const [cls, word] = CHIP[String(status).toUpperCase()] || ["idle", esc(status || "?")];
  const text = wpi ? "waiting on PI" : (label || word);
  return `<span class="pill pill-${cls}"><span class="dot" aria-hidden="true"></span>${esc(text)}</span>`
       + (stale ? `<span class="stale-badge" title="No recorded activity for 30+ minutes">STALE</span>` : "")
       + (sub ? ` <span class="cell-meta">\u00b7 ${esc(sub)}</span>` : "");
}
const ageHtml = ts => { const a = ageNow(ts); return `<span class="js-age" data-age-at="${ts ?? ""}">${esc(fmtAge(a))}</span>`; };
const clampAge = a => a != null && a > 1800;

/* ---------------- data ---------------- */
async function getJSON(name) {
  try {
    const r = await fetch(`./data/${name}?t=${Date.now()}`, { cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
async function load() {
  const [f, c, w] = await Promise.all([getJSON("fleet.json"), getJSON("court.json"), getJSON("worklog.json")]);
  if (f) state.data.fleet = f;
  if (c) state.data.court = c;
  if (w) state.data.worklog = w;
  render();
}

/* ---------------- helpers over payload ---------------- */
const fleet = () => state.data.fleet;
const agents = () => (fleet() && fleet().agents) || [];
const findAgent = id => agents().find(a => a.id === id);
const dispatch = () => (fleet() && fleet().dispatch) || [];
const court = () => state.data.court;
const worklog = () => state.data.worklog;
function counts() {
  const c = (fleet() && fleet().counts) || {};
  if (Object.keys(c).length) return c;
  const out = {};
  agents().forEach(a => { out[a.status] = (out[a.status] || 0) + 1; });
  return out;
}

/* ---------------- render: chrome ---------------- */
function renderSampled() {
  const el = $("#sampled-line");
  const s = (fleet() && fleet().sampled_at) || (court() && court().sampled_at) || null;
  if (!s) { el.innerHTML = "awaiting first sample\u2026"; return; }
  const a = ageNow(s);
  const warn = a > 600;
  el.innerHTML = `sampled <span class="mono">${esc(fmtClock(s, true))}</span> \u00b7 updated ${esc(fmtAge(a))}`
    + (warn ? ` <span class="warn">\u2014 data stale, the daemon may not have pushed recently</span>` : "")
    + ` \u00b7 your time: ${esc(tzName())}`;
}
function renderGlossary() {
  $("#glossary-list").innerHTML = GLOSSARY.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join("");
}

/* ---------------- render: overview ---------------- */
function renderOverview() {
  const el = $("#tab-overview");
  if (!fleet()) { el.innerHTML = emptyPanel(); return; }
  const C = counts();
  const stuck = agents().filter(a => a.status === "STALLED" || a.waiting_on_pi);
  const cards = ["RUNNING","WAITING","IDLE","STALLED","FAILED","DONE"]
    .filter(k => C[k] != null)
    .map(k => `<button class="count-card" data-jump="${k}" aria-label="Show ${CHIP[k][1]} agents">
        ${pill(k)}<span class="n">${C[k]}</span></button>`).join("");
  const alert = stuck.length
    ? `<div class="alert"><b>Needs attention:</b>
       ${stuck.map(a => `<span>${esc(a.display)} ${a.waiting_on_pi ? "(waiting on PI)" : `(stalled \u00b7 ${esc(fmtAge(a.last_activity_age_s))})`}</span>`).join(" \u00b7 ")}</div>`
    : "";
  const ct = court();
  const cb = fleet().court_branch || {};
  const courtMini = ct ? `<div class="card"><h2>The Court <button class="filter-reset" data-open="court" aria-label="Open the Court section">open \u2192</button></h2>
      <p>${pill(cb.status === "RUNNING" ? "RUNNING" : (cb.status || "IDLE"), { label: esc(ct.status_chip || "") })}
      ${ct.live ? "" : `<span class="cell-meta">hearing idle \u2014 showing the most recent case on disk</span>`}</p>
      ${ct.case ? `<p><button class="filter-reset" data-open="seat:case" aria-label="Open case details"><b>${esc(ct.case.title || ct.case.id)}</b></button></p>` : ""}
      ${ct.last_verdict ? `<p class="cell-meta">latest ruling on disk: <b>${esc(ct.last_verdict.value)}</b> \u00b7 ${esc(fmtDate(ct.last_verdict.at))}</p>` : ""}
      </div>` : `<div class="card"><h2>The Court</h2><p class="cell-meta">awaiting first sample\u2026</p></div>`;
  const feed = dispatch().slice(0, 6).map(evRow).join("");
  el.innerHTML = `
    <div class="counts">${cards}</div>
    ${alert}
    <div class="card"><h2>Spawn tree</h2>
      <p class="sub-note">default agent \u2192 driver \u2192 active children; the Court is a branch of the default agent. Node color is live status \u2014 click any node for details.</p>
      <div class="tree-wrap" id="tree-wrap">${treeSvg()}</div></div>
    <div class="grid-2">
      ${courtMini}
      <div class="card"><h2>Latest dispatch events <button class="filter-reset" data-open="dispatch" aria-label="Open the Dispatch section">open \u2192</button></h2>
        <div class="stream">${feed || '<p class="cell-meta">no events in the current sample.</p>'}</div></div>
    </div>`;
}
function evRow(ev, i) {
  const key = `${ev.at}:${ev.target}:${ev.task || ""}:${ev.state}`;
  const fresh = !state.seen.has(key);
  if (fresh && !state.first) state.seen.add(key);
  return `<div class="ev${fresh && !state.first ? " new" : ""}" data-open="dispatch:${i}" role="button" tabindex="0" aria-label="Dispatch event">
    <span class="t">${esc(fmtClock(ev.at))}</span><span class="who">${esc(ev.target)}</span>
    <span>${pill(ev.state)}</span><span class="g">${esc(ev.gist || "")}${ev.task ? ` <span class="cell-meta mono">(${esc(ev.task)})</span>` : ""}</span></div>`;
}
function emptyPanel(msg) {
  return `<div class="empty">Awaiting first sample \u2014 ${esc(msg || "the data files are not published yet.")}</div>`;
}

/* ---- spawn tree SVG ---- */
function treeSvg() {
  const ag = agents();
  const def = ag.find(a => a.kind === "default") || { id: "default", display: "Default Agent", status: "IDLE" };
  const drv = ag.find(a => a.kind === "driver")   || { id: "driver", display: "Fleet Driver", status: "IDLE" };
  const kids = ag.filter(a => a.kind === "child");
  const stands = ag.filter(a => a.kind === "standby");
  const cb = (fleet() && fleet().court_branch) || { status: "IDLE" };
  const NW = 196, NH = 58;
  const col = x => x;
  const rows = Math.max(kids.length, stands.length, 1);
  const H = Math.max(2 * 170, rows * 76 + 60, 300);
  const node = (x, y, a, sub) => {
    const cls = (CHIP[String(a.status).toUpperCase()] || ["idle"])[0];
    return `<g class="tree-node ring-${cls}" data-open="agent:${esc(a.id)}" tabindex="0" role="button"
       aria-label="${esc(a.display)}: ${esc(a.waiting_on_pi ? "waiting on PI" : a.status)}${a.stale ? ", stale" : ""}">
      <rect x="${x}" y="${y}" width="${NW}" height="${NH}" rx="9" class="ring-${cls}" style="stroke:var(--hairline-2)"/>
      <circle cx="${x + 16}" cy="${y + 20}" r="5" class="dot-${cls}"/>
      <text x="${x + 30}" y="${y + 24}">${esc(a.display)}</text>
      <text x="${x + 30}" y="${y + 42}" class="t-sub">${esc(sub || a.status)}${a.stale ? " \u00b7 stale" : ""}</text></g>`;
  };
  const edge = (x1, y1, x2, y2, live) =>
    `<path class="tree-edge${live ? " live" : ""}" d="M${x1},${y1} C${x1 + 60},${y1} ${x2 - 60},${y2} ${x2},${y2}"/>`;
  let svg = `<svg class="tree" viewBox="0 0 ${3 * NW + 160} ${H + 20}" role="img" aria-label="Fleet spawn tree">`;
  const dx = 30, dyy = 24, drx = 30, dry = H / 2 - NH / 2;
  svg += node(drx, dyy, def, def.gist ? "active session" : "no session");
  svg += node(drx, dry, drv, drv.children_supervised != null ? `supervising ${drv.children_supervised} children` : "no driver state");
  svg += edge(drx + NW, dyy + NH / 2, drx, dry + NH / 2, drv.status === "RUNNING");
  kids.forEach((k, i) => {
    const y = H / 2 - (kids.length * 76) / 2 + i * 76;
    svg += edge(drx + NW, dry + NH / 2, NW + 110, y + NH / 2, k.status === "RUNNING");
    svg += node(NW + 110, y, k, k.project ? `project ${k.project}` : k.role);
  });
  const courtNode = { id: "court", display: "The Court", status: cb.status === "RUNNING" ? "RUNNING" : "IDLE" };
  svg += edge(drx + NW, dyy + NH / 2, 2 * NW + 130, H - NH - 10 + NH / 2, cb.status === "RUNNING");
  svg += node(2 * NW + 130, H - NH - 10, courtNode, cb.case_id ? `case ${cb.case_id}` : "no case on disk");
  svg += `</svg>`;
  return svg;
}

/* ---------------- render: subagents ---------------- */
function filteredAgents() {
  return agents().filter(a =>
    (!state.sub.states.size || state.sub.states.has(a.status)) &&
    (!state.sub.q || (a.display + " " + (a.project || "") + " " + (a.gist || "") + " " + a.role).toLowerCase().includes(state.sub.q)));
}
function renderSubFilterbar() {
  const el = $("#sub-filterbar");
  const chips = ["RUNNING","WAITING","IDLE","STALLED","DONE"].map(k =>
    `<button class="chip" aria-pressed="${state.sub.states.has(k)}" data-fstate="${k}">${CHIP[k][1]}</button>`).join("");
  el.innerHTML = `${chips}
    <input class="search" id="sub-search" type="search" placeholder="Search by name, project or task\u2026"
           aria-label="Search subagents" value="${esc(state.sub.q)}">
    <button class="filter-reset" id="sub-reset">Reset</button>
    <span class="cell-meta">${filteredAgents().length} of ${agents().length} shown \u00b7 click a row for details</span>`;
}
function hourlyBars() {
  const evs = dispatch().filter(e => e.at > Date.now() / 1000 - 12 * 3600);
  const buckets = new Array(12).fill(0);
  evs.forEach(e => { const h = 11 - Math.min(11, Math.floor((Date.now() / 1000 - e.at) / 3600)); buckets[h]++; });
  const mx = Math.max(1, ...buckets);
  return `<div class="tl" style="height:44px">${buckets.map((b, i) =>
    `<span class="bar" style="left:${4 + i * 8}%;width:5%;top:${34 - Math.round(b / mx * 26)}px;height:${Math.max(2, Math.round(b / mx * 26))}px;background:var(--st-run)"
      title="${b} event${b === 1 ? "" : "s"} in that hour"></span>`).join("")}</div>
    <div class="tl-legend"><span>-12h</span><span>events per hour (last 12h)</span><span>now</span></div>`;
}
function renderSubagents() {
  const el = $("#sub-body");
  renderSubFilterbar();
  if (!fleet()) { el.innerHTML = emptyPanel(); return; }
  const list = filteredAgents();
  const rows = list.map(a => `<tr class="row" data-open="agent:${esc(a.id)}" tabindex="0">
      <td class="cell-name">${esc(a.display)}${a.project ? ` <span class="cell-meta mono">${esc(a.project)}</span>` : ""}</td>
      <td>${pill(a.status, { stale: a.stale, wpi: a.waiting_on_pi, sub: a.substate })}</td>
      <td class="cell-meta">${esc(a.kind === "child" ? "active project" : a.kind === "driver" ? "supervisor" : a.kind === "default" ? "fleet root" : "standby")}</td>
      <td class="cell-gist ellip" title="open row for the full text">${esc(a.gist || "\u2014")}</td>
      <td class="cell-meta mono">${a.last_activity_at ? esc(fmtClock(a.last_activity_at)) : "\u2014"}
          <span class="${clampAge(a.last_activity_age_s) ? "age-warn" : ""}">${ageHtml(a.last_activity_at)}</span></td></tr>`).join("");
  el.innerHTML = `<div class="card"><h2>Fleet activity, last 12 hours</h2>${hourlyBars()}</div>
    <div class="card"><table><thead><tr><th>Agent</th><th>State</th><th>Kind</th><th>Current task</th><th>Last activity</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="5" class="cell-meta">no agents match the filter.</td></tr>`}</tbody></table></div>`;
}

/* ---------------- render: court ---------------- */
function renderCourt() {
  const el = $("#tab-court");
  const ct = court();
  if (!ct) { el.innerHTML = emptyPanel(); return; }
  const t = (ct.case && ct.case.tally) || { pass: 0, rework: 0, abstain: 0, failed: 0, counted: 0, agreement: "no votes yet" };
  const tot = Math.max(1, (t.pass || 0) + (t.rework || 0) + (t.abstain || 0) + (t.failed || 0));
  const seg = (n, cls, lab) => n ? `<i class="${cls}" style="width:${n / tot * 100}%" title="${lab}: ${n}"></i>` : "";
  const stages = ((ct.case && ct.case.stages) || []).map((s, i, arr) =>
    `<span class="stage ${esc(s.state)}"><span class="dot" aria-hidden="true"></span>${esc(s.name)}` +
    (s.at ? ` <span class="at">${esc(fmtClock(s.at))}</span>` : "") + `</span>` +
    (i < arr.length - 1 ? '<span class="arrow">\u2192</span>' : "")).join("");
  const bench = (ct.bench || []).map((b, i) => {
    const [cls, word] = VSTATE[b.state] || ["idle", esc(b.state)];
    return `<button class="seat${b.dissent ? " is-dissent" : ""}" data-open="seat:${esc(b.seat)}"
        aria-label="${esc(b.role)}: ${word}${b.dissent ? ", dissent" : ""}">
      <span class="s-role">${esc(b.role)}</span>
      <span class="pisplit"><span class="pill pill-${cls}"><span class="dot" aria-hidden="true"></span>${word}</span>
        ${b.vote ? `<span class="num mono">${esc(b.vote)}</span>` : ""}
        ${b.dissent ? `<span class="pill pill-fail"><span class="dot" aria-hidden="true"></span>dissent</span>` : ""}
        ${b.recast ? `<span class="cell-meta">recast</span>` : ""}</span>
      <span class="s-meta mono">${esc(b.model)} \u00b7 ${b.duration_ms != null ? fmtDur(b.duration_ms / 1000) : (b.elapsed_s != null ? fmtDur(b.elapsed_s) + "\u2026" : "\u2014")}</span>
      <span class="s-meta">${b.confidence != null ? `${Math.round(b.confidence * 100)}% confident` : (b.note ? esc(b.note) : "\u00a0")}</span>
    </button>`;
  }).join("");
  const precs = (ct.precedents || []).map(p => `<tr class="row" data-open="prec:${esc(p.cite)}" tabindex="0">
      <td class="mono cell-name">${esc(p.cite)}</td><td class="cell-meta">${esc(p.date)}</td>
      <td>${esc(p.title || "")}</td>
      <td>${pill(p.ruling === "PASS" ? "DONE" : (p.ruling === "REWORK" ? "FAILED" : "IDLE"), { label: esc(p.ruling || "\u2014") })}</td>
      <td class="cell-gist">${esc(p.dissent || "\u2014")}</td></tr>`).join("");
  el.innerHTML = `
    <div class="card"><h2>Court status
        ${pill(ct.live ? "RUNNING" : (ct.status_chip === "VOID" ? "FAILED" : "IDLE"), { label: esc(ct.status_chip || "IDLE") })}</h2>
      <div class="rule-box" role="note"><b>Decision rule.</b> ${esc(ct.decision_rule || "")}</div>
      ${ct.last_verdict ? `<p class="cell-meta" style="margin:10px 0 0">Latest ruling on disk: <b>${esc(ct.last_verdict.value)}</b>
        \u00b7 <span class="mono">${esc(fmtDate(ct.last_verdict.at))}</span> \u00b7 ${esc(fmtAge(ageNow(ct.last_verdict.at)))}</p>` : ""}</div>
    ${ct.case ? `<div class="card"><h2>${ct.live ? "Case in session" : "Most recent case"}
        \u00b7 <button class="filter-reset" data-open="seat:case" aria-label="Open case details">details \u2192</button></h2>
      <p><b>${esc(ct.case.title || "(untitled)")}</b></p>
      <p class="cell-meta mono">${esc(ct.case.id)} \u00b7 started ${esc(fmtDate(ct.case.started_at))}
        ${ct.case.duration_s != null ? `\u00b7 ran ${esc(fmtDur(ct.case.duration_s))}` : ""}
        ${ct.case.eta_at ? `\u00b7 projected finish ${esc(fmtClock(ct.case.eta_at))}` : ""}</p>
      <div class="tally-bar" role="img" aria-label="Votes: ${t.pass} pass, ${t.rework} rework, ${t.abstain} abstained, ${t.failed} failed">
        ${seg(t.pass, "tally-pass", "PASS")}${seg(t.rework, "tally-rework", "REWORK")}${seg(t.abstain, "tally-abstain", "abstain")}${seg(t.failed, "tally-failed", "failed")}</div>
      <p class="cell-meta">PASS ${t.pass} \u00b7 REWORK ${t.rework} \u00b7 abstained ${t.abstain} \u00b7 failed ${t.failed}
        \u00b7 ${esc(t.agreement)} \u00b7 ${t.counted} counted of ${ct.bench_size} seats, quorum ${ct.quorum}
        \u00b7 failed seats are shown in orange and recast once (crash \u2260 dissent)</p>
      <div class="stages">${stages}</div></div>` : ""}
    <div class="card"><h2>The bench \u2014 ${esc(ct.bench_size || "?")} seats</h2><div class="bench">${bench}</div></div>
    <div class="card"><h2>Precedent library (${esc(ct.precedents_total || 0)} docketed)</h2>
      <table><thead><tr><th>Citation</th><th>Date</th><th>Title</th><th>Ruling</th><th>Dissent</th></tr></thead>
      <tbody>${precs || `<tr><td colspan="5" class="cell-meta">no precedents on disk yet.</td></tr>`}</tbody></table></div>`;
}

/* ---------------- render: dispatch ---------------- */
function dispEvents() {
  let evs = dispatch();
  if (state.disp.target) evs = evs.filter(e => e.target === state.disp.target);
  if (state.disp.q) evs = evs.filter(e => (e.gist + " " + (e.task || "") + " " + e.target).toLowerCase().includes(state.disp.q));
  return evs;
}
function renderDispatch() {
  const el = $("#disp-body"); renderDispFilterbar();
  if (!fleet()) { el.innerHTML = emptyPanel(); return; }
  const evs = dispEvents().slice(0, 40);
  el.innerHTML = `<div class="card"><h2>Live event stream ${state.streamPaused ? '<span class="pill pill-wait"><span class="dot" aria-hidden="true"></span>stream paused</span>' : ""}</h2>
    <div class="stream">${evs.map((e) => evRow(e, dispatch().indexOf(e))).join("") ||
      '<p class="cell-meta">no events match the filter.</p>'}</div></div>`;
}
function renderDispFilterbar() {
  const targets = [...new Set(dispatch().map(e => e.target))];
  $("#disp-filterbar").innerHTML = `
    <button class="chip" id="stream-toggle" aria-pressed="${state.streamPaused}">${state.streamPaused ? "Resume stream" : "Pause stream"}</button>
    <select class="search" id="disp-target" aria-label="Filter by agent">
      <option value="">all agents</option>
      ${targets.map(t => `<option ${state.disp.target === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select>
    <input class="search" id="disp-search" type="search" placeholder="Search events\u2026" aria-label="Search events" value="${esc(state.disp.q)}">
    <button class="filter-reset" id="disp-reset">Reset</button>
    <span class="cell-meta">newest first \u00b7 this only pauses the view \u2014 the fleet keeps running</span>`;
}

/* ---------------- render: work log ---------------- */
function renderWorklog() {
  const el = $("#tab-worklog");
  const wl = worklog();
  if (!wl) { el.innerHTML = emptyPanel(); return; }
  const runs = wl.delegated_runs || [];
  const now = Date.now() / 1000;
  const t0 = runs.length ? Math.min(...runs.map(r => r.start || now)) : now;
  const span = Math.max(3600, now - t0);
  const bars = runs.map(r => {
    const l = (r.start - t0) / span * 100, w = Math.max(0.4, (r.duration_s || 0) / span * 100);
    const cls = r.state === "FINISHED" ? "done" : r.state === "STALLED" ? "stall" : "";
    return `<span class="bar ${cls}" style="left:${l.toFixed(2)}%;width:${w.toFixed(2)}%"
      title="${esc(r.name)} \u00b7 ${esc(r.state)} \u00b7 ${esc(fmtDur(r.duration_s))}"></span>`;
  }).join("");
  const rows = runs.map((r, i) => `<tr class="row" data-open="run:${i}" tabindex="0">
      <td class="cell-name">${esc(r.name)} <span class="cell-meta mono">${esc(r.model_chip || "")}</span></td>
      <td>${pill(r.state === "ACTIVE" ? "RUNNING" : r.state === "FINISHED" ? "DONE" : "STALLED",
                 { stale: r.stale, label: r.state === "STALLED" ? "stalled mid-run" : null })}</td>
      <td class="cell-meta mono">${esc(fmtDate(r.start))}</td>
      <td class="r num">${esc(fmtDur(r.duration_s))}</td>
      <td class="cell-meta">${r.last_activity_age_s === 0 ? "live" : ageHtml((r.start || 0) + (r.duration_s || 0))}</td>
      <td class="cell-meta mono">${esc(r.usage || "\u2014")}</td>
      <td class="cell-gist">${esc(r.gist || "\u2014")}</td></tr>`).join("");
  const reps = (wl.child_reports || []).map((rp, i) => `<tr class="row" data-open="report:${i}" tabindex="0">
      <td class="cell-name">${esc(rp.child)}</td>
      <td>${pill(rp.outcome === "missing_report" ? "STALLED" : "DONE",
                 { label: rp.outcome === "missing_report" ? "no report received" : "reported" })}</td>
      <td class="cell-meta mono">${esc(fmtDate(rp.at))} <span class="js-age">${esc(fmtAge(ageNow(rp.at)))}</span></td>
      <td class="cell-gist">${esc(rp.gist || "\u2014")}</td></tr>`).join("");
  el.innerHTML = `
    <div class="card"><h2>Delegated one-shot runs (last 48 h)</h2>
      ${runs.length ? `<div class="tl" aria-hidden="true">${bars}</div>
        <div class="tl-legend"><span>${esc(fmtClock(t0))}</span><span>each bar = one run's span; orange = stalled mid-run</span><span>now</span></div>` : ""}
      <table><thead><tr><th>Run</th><th>State</th><th>Start</th><th class="r">Duration</th><th>Last record</th><th>Tokens</th><th>Last activity</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="7" class="cell-meta">no one-shot runs in the window.</td></tr>`}</tbody></table></div>
    <div class="card"><h2>Last report filed by each active child</h2>
      <table><thead><tr><th>Child</th><th>State</th><th>Filed</th><th>Result</th></tr></thead>
      <tbody>${reps || `<tr><td colspan="4" class="cell-meta">no child reports on disk.</td></tr>`}</tbody></table></div>`;
}

/* ---------------- drawer ---------------- */
function drawerEntity(ref) {
  const [type, ...rest] = ref.split(":");
  const id = rest.join(":");
  if (type === "agent") return { kind: "agent", d: findAgent(id) };
  if (type === "dispatch") { const i = +id; return { kind: "dispatch", d: (dispatch()[i] && { ...dispatch()[i], __i: i }) || null }; }
  if (type === "seat") {
    if (id === "case") return { kind: "case", d: court() && court().case };
    return { kind: "seat", d: ((court() && court().bench) || []).find(b => b.seat === id) };
  }
  if (type === "prec") return { kind: "prec", d: ((court() && court().precedents) || []).find(p => p.cite === id) };
  if (type === "run") return { kind: "run", d: ((worklog() && worklog().delegated_runs) || [])[+id] };
  if (type === "report") return { kind: "report", d: ((worklog() && worklog().child_reports) || [])[+id] };
  if (type === "court") return { kind: "case", d: court() && court().case };
  return { kind: "?", d: null };
}
function timelineHtml(events, until, running) {
  events = events.filter(e => e && e.at);
  if (!events.length && !until) return `<div class="block"><h3>Activity timeline</h3><p class="prose">No timestamped events for this entity in the current sample \u2014 the timeline only draws times that actually exist.</p></div>`;
  const ats = events.map(e => e.at).concat(until ? [until] : []);
  const t0 = Math.min(...ats), t1 = running ? Date.now() / 1000 : Math.max(...ats);
  const span = Math.max(600, t1 - t0);
  return `<div class="block"><h3>Activity timeline (${events.length} event${events.length === 1 ? "" : "s"})</h3>
    <div class="tl">${events.map(e => `<span class="tick" style="left:${((e.at - t0) / span * 100).toFixed(2)}%" title="${esc(fmtDate(e.at))}: ${esc(e.gist || e.state)}"></span>`).join("")}
    <span class="bar${running ? "" : " done"}" style="left:0;width:${until ? Math.min(100, (until - t0) / span * 100).toFixed(2) : 0}%"></span></div>
    <div class="tl-legend"><span>${esc(fmtClock(t0))}</span><span>${running ? "live \u2192" : esc(fmtClock(t1))}</span></div></div>`;
}
function kv(pairs) {
  return `<dl class="kv">${pairs.filter(p => p[1] != null && p[1] !== "").map(([k, v]) =>
    `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
}
function drawerHtml(ref) {
  const { kind, d } = drawerEntity(ref);
  if (!d) return `<p class="prose">This record is no longer in the latest sample.</p>`;
  if (kind === "agent") {
    const evs = dispatch().filter(e => e.target === d.display);
    return pill(d.status, { stale: d.stale, wpi: d.waiting_on_pi, sub: d.substate })
      + kv([["Kind", esc(d.kind)], ["Role", esc(d.role)], ["Project", d.project ? `<span class="mono">${esc(d.project)}</span>` : null],
            ["Open tasks", d.open_tasks != null ? `<span class="num">${d.open_tasks}</span>` : null],
            ["Session calls", d.calls != null ? `<span class="num">${d.calls}</span>` : null],
            ["Last tick", d.last_tick_at ? `<span class="mono">${esc(fmtDate(d.last_tick_at))}</span>` : null],
            ["Last activity", d.last_activity_at ? `<span class="mono">${esc(fmtDate(d.last_activity_at))}</span> \u00b7 ${ageHtml(d.last_activity_at)}` : "none recorded in window"],
            ["Waiting on PI", d.waiting_on_pi ? "yes \u2014 decisions are made in the private channel, not on this page" : "no"]])
      + (d.gist ? `<div class="block"><h3>Current task</h3><p class="prose">${esc(d.gist)}</p></div>` : "")
      + timelineHtml(evs, d.last_activity_at, d.status === "RUNNING");
  }
  if (kind === "seat") {
    const [cls, word] = VSTATE[d.state] || ["idle", esc(d.state)];
    return `<span class="pill pill-${cls}"><span class="dot" aria-hidden="true"></span>${word}</span>`
      + kv([["Seat", `<span class="mono">${esc(d.seat)}</span>`], ["Role", esc(d.role)], ["School", esc(d.philosophy)],
            ["Model", `<span class="mono">${esc(d.model)}</span>`], ["Vote", d.vote ? esc(d.vote) : null],
            ["Confidence", d.confidence != null ? `<span class="num">${Math.round(d.confidence * 100)}%</span> \u2014 the seat's self-reported certainty (tooltip: not a rubric score)` : null],
            ["Ballot time", d.duration_ms != null ? `<span class="num">${esc(fmtDur(d.duration_ms / 1000))}</span>` : null],
            ["Pending for", d.elapsed_s != null ? esc(fmtDur(d.elapsed_s)) : null],
            ["Recast", d.recast ? "yes \u2014 first ballot failed and was re-run" : null],
            ["Dissent", d.dissent ? "yes \u2014 voted against the majority" : null],
            ["Note", d.note ? esc(d.note) : null]])
      + (d.rationale ? `<div class="block"><h3>Ballot rationale (sealed)</h3><p class="prose">${esc(d.rationale)}</p></div>`
                     : (d.rationale_note ? `<div class="block"><h3>Ballot rationale</h3><p class="prose">${esc(d.rationale_note)}</p></div>` : ""));
  }
  if (kind === "case") {
    const t = d.tally || {};
    return pill(d.live ? "RUNNING" : (d.verdict === "REWORK" ? "FAILED" : d.verdict ? "DONE" : "IDLE"), { label: esc(d.chip || "") })
      + kv([["Case id", `<span class="mono">${esc(d.id)}</span>`], ["Verdict", d.verdict ? esc(d.verdict) : "not yet ruled"],
            ["Started", `<span class="mono">${esc(fmtDate(d.started_at))}</span>`],
            ["Ended", d.ended_at ? `<span class="mono">${esc(fmtDate(d.ended_at))}</span>` : null],
            ["Duration", d.duration_s != null ? `<span class="num">${esc(fmtDur(d.duration_s))}</span>` : null],
            ["Tally", `PASS ${t.pass} \u00b7 REWORK ${t.rework} \u00b7 abstained ${t.abstain} \u00b7 failed ${t.failed} (${esc(t.agreement || "")})`]])
      + `<div class="block"><h3>Question before the bench</h3><p class="prose">${esc(d.title || "\u2014")}</p></div>`
      + timelineHtml((d.stages || []).filter(s => s.at).map(s => ({ at: s.at, gist: s.name + " complete" })), d.ended_at, d.live);
  }
  if (kind === "prec") {
    return kv([["Citation", `<span class="mono">${esc(d.cite)}</span>`], ["Docketed", esc(d.date)],
               ["Ruling", esc(d.ruling)], ["Dissent", esc(d.dissent || "none recorded")]])
      + `<div class="block"><h3>Title</h3><p class="prose">${esc(d.title || "\u2014")}</p></div>`;
  }
  if (kind === "run") {
    return pill(rStateChip(d.state), { stale: d.stale, label: d.state === "STALLED" ? "stalled mid-run" : null })
      + kv([["Run id", `<span class="mono">${esc(d.name)}</span>`], ["Model", esc(d.model_chip)],
            ["Started", `<span class="mono">${esc(fmtDate(d.start))}</span>`],
            ["Duration", `<span class="num">${esc(fmtDur(d.duration_s))}</span>`],
            ["Usage", `<span class="mono">${esc(d.usage || "\u2014")}</span>`]])
      + `<div class="block"><h3>Last visible action</h3><p class="prose">${esc(d.gist || "\u2014")}</p></div>
         <p class="cell-meta">Prompt text of delegated runs is never published; tool-name level activity only.</p>`;
  }
  if (kind === "report") {
    return pill(d.outcome === "missing_report" ? "STALLED" : "DONE", { label: d.outcome === "missing_report" ? "no report received" : "reported" })
      + kv([["Child", esc(d.child)], ["Filed", `<span class="mono">${esc(fmtDate(d.at))}</span> \u00b7 ${ageHtml(d.at)}`], ["Outcome", esc(d.outcome)]])
      + `<div class="block"><h3>Report summary</h3><p class="prose">${esc(d.gist || "\u2014")}</p></div>`;
  }
  if (kind === "dispatch") {
    return pill(d.state) + kv([["When", `<span class="mono">${esc(fmtDate(d.at))}</span> \u00b7 ${ageHtml(d.at)}`],
      ["Agent", esc(d.target)], ["Task id", d.task ? `<span class="mono">${esc(d.task)}</span>` : null],
      ["Attempts", d.attempts ? esc(d.attempts) : null], ["Detail", esc(d.gist || "\u2014")]]);
  }
  return "";
}
const rStateChip = s => s === "ACTIVE" ? "RUNNING" : s === "FINISHED" ? "DONE" : "STALLED";
function refreshDrawer() {
  const el = $("#drawer");
  if (!state.drawer) { el.hidden = true; return; }
  el.hidden = false;
  const body = $("#drawer-body");
  const keep = body.scrollTop;
  body.innerHTML = drawerHtml(state.drawer);
  const title = { "agent:default": "Default Agent", "agent:driver": "Fleet Driver" }[state.drawer]
    || (drawerEntity(state.drawer).d || {}).display
    || (drawerEntity(state.drawer).d || {}).role
    || (drawerEntity(state.drawer).d || {}).name
    || (drawerEntity(state.drawer).d || {}).cite
    || (drawerEntity(state.drawer).d || {}).child
    || (drawerEntity(state.drawer).d || {}).title
    || "Details";
  $("#drawer-title").textContent = title;
  body.scrollTop = keep;
  wireAges(body);
}
function openDrawer(ref) {
  state.drawer = ref;
  refreshDrawer();
  $("#drawer-close").focus({ preventScroll: true });
}
function closeDrawer() { state.drawer = null; $("#drawer").hidden = true; }

/* ---------------- render root ---------------- */
function render() {
  const sc = $("#main").scrollTop || 0;
  const titles = { overview: "Overview", subagents: "Subagents", court: "Court", dispatch: "Dispatch", worklog: "Work log" };
  $("#page-title").textContent = titles[state.tab];
  try { renderOverview(); } catch (e) { tabError("#tab-overview", e); }
  try { state.tab === "subagents" && (renderSubagents()); } catch (e) { tabError("#sub-body", e); }
  try { state.tab === "court" && renderCourt(); } catch (e) { tabError("#tab-court", e); }
  try { state.tab === "dispatch" && !state.streamPaused && renderDispatch(); if (state.streamPaused && state.tab === "dispatch") renderDispFilterbar(); } catch (e) { tabError("#disp-body", e); }
  try { state.tab === "worklog" && renderWorklog(); } catch (e) { tabError("#tab-worklog", e); }
  renderSampled();
  $$(".tab").forEach(t => { const on = t.id === "tab-" + state.tab; t.hidden = !on; t.classList.toggle("is-active", on); });
  $$(".nav-item").forEach(b => { const on = b.dataset.tab === state.tab; b.classList.toggle("is-active", on); b.setAttribute("aria-selected", on); });
  refreshDrawer();
  wireAges(document);
  $("#main").scrollTop = sc;
  state.first = false;
}
function tabError(sel, e) {
  const el = $(sel);
  if (el && !el.innerHTML) el.innerHTML = `<div class="empty">This panel could not be drawn from the current sample${state.auto ? "" : ""}.</div>`;
}

/* ---------------- gentle age ticker (no re-render) ---------------- */
function wireAges(root) {
  $$(".js-age", root).forEach(sp => {
    const ts = parseFloat(sp.dataset.ageAt);
    if (!isNaN(ts) && ts > 0) sp.textContent = fmtAge(ageNow(ts));
    else if (sp.dataset.ageAt === "") sp.textContent = "\u2014";
  });
}

/* ---------------- palette ---------------- */
function paletteItems() {
  const items = [];
  agents().forEach(a => items.push({ label: a.display, hint: "agent \u00b7 " + a.status, go: () => { go("subagents"); openDrawer("agent:" + a.id); } }));
  if (court()) {
    if (court().case) items.push({ label: (court().case.title || court().case.id) + " \u2014 " + court().case.id, hint: "court case", go: () => { go("court"); openDrawer("seat:case"); } });
    (court().bench || []).forEach(b => items.push({ label: b.role, hint: "court seat", go: () => { go("court"); openDrawer("seat:" + b.seat); } }));
    (court().precedents || []).forEach(p => items.push({ label: p.cite + " \u00b7 " + (p.title || ""), hint: "precedent", go: () => { go("court"); openDrawer("prec:" + p.cite); } }));
  }
  (worklog() && worklog().delegated_runs || []).forEach((r, i) => items.push({ label: r.name, hint: "run \u00b7 " + r.state, go: () => { go("worklog"); openDrawer("run:" + i); } }));
  [["overview", "Overview"], ["subagents", "Subagents"], ["court", "Court"], ["dispatch", "Dispatch"], ["worklog", "Work log"]]
    .forEach(([t, l]) => items.push({ label: "Go: " + l, hint: "section", go: () => go(t) }));
  return items;
}
let paletteOpen = false, palSel = 0, palMatches = [];
function showPalette(on) {
  paletteOpen = on;
  $("#palette").hidden = !on;
  if (on) { palSel = 0; $("#palette-input").value = ""; paletteFilter(""); $("#palette-input").focus(); }
}
function paletteFilter(q) {
  q = q.toLowerCase();
  palMatches = paletteItems().filter(i => i.label.toLowerCase().includes(q)).slice(0, 14);
  palSel = Math.min(palSel, Math.max(0, palMatches.length - 1));
  $("#palette-list").innerHTML = palMatches.map((m, i) =>
    `<li role="option" aria-selected="${i === palSel}" data-pi="${i}"><span>${esc(m.label)}</span><span class="hint">${esc(m.hint)}</span></li>`).join("")
    || `<li><span class="hint">nothing matches \u2014 Esc to close</span></li>`;
}

/* ---------------- wiring ---------------- */
function go(tab) { state.tab = tab; render(); $("#main").scrollTop = 0; }
document.addEventListener("click", e => {
  const nav = e.target.closest(".nav-item");
  if (nav) { go(nav.dataset.tab); return; }
  const open = e.target.closest("[data-open]");
  if (open) { const ref = open.dataset.open; if (ref === "dispatch" || ref === "court") { go(ref); return; } openDrawer(ref); return; }
  const jump = e.target.closest("[data-jump]");
  if (jump) { state.sub.states = new Set([jump.dataset.jump]); go("subagents"); return; }
  const fs = e.target.closest("[data-fstate]");
  if (fs) { const k = fs.dataset.fstate; state.sub.states.has(k) ? state.sub.states.delete(k) : state.sub.states.add(k); render(); return; }
  if (e.target.id === "sub-reset") { state.sub = { states: new Set(), q: "" }; render(); return; }
  if (e.target.id === "disp-reset") { state.disp = { target: "", q: "" }; render(); return; }
  if (e.target.id === "stream-toggle") { state.streamPaused = !state.streamPaused; render(); return; }
  if (e.target.id === "palette-btn") { showPalette(true); return; }
  if (e.target.id === "btn-refresh") { load(); return; }
  if (e.target.id === "btn-auto") {
    state.auto = !state.auto;
    e.target.setAttribute("aria-pressed", String(!state.auto));
    e.target.textContent = state.auto ? "Pause refresh" : "Resume refresh";
    return;
  }
  if (e.target.id === "btn-theme") { setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"); return; }
  const li = e.target.closest("#palette-list li[data-pi]");
  if (li) { palMatches[+li.dataset.pi] && palMatches[+li.dataset.pi].go(); showPalette(false); return; }
  if (e.target.id === "drawer-close") { closeDrawer(); return; }
  if (e.target.classList && e.target.classList.contains("palette")) showPalette(false);
});
document.addEventListener("keydown", e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); showPalette(!paletteOpen); return; }
  if (e.key === "Escape") {
    if (paletteOpen) { showPalette(false); return; }
    if (state.drawer) { closeDrawer(); return; }
  }
  if (paletteOpen) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      palSel = (palSel + (e.key === "ArrowDown" ? 1 : -1) + palMatches.length) % Math.max(1, palMatches.length);
      $$("#palette-list li").forEach((li, i) => li.setAttribute("aria-selected", String(i === palSel)));
    }
    if (e.key === "Enter" && palMatches[palSel]) { palMatches[palSel].go(); showPalette(false); }
  } else if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-open][role=button],tr.row,.tree-node,.seat")) {
    e.preventDefault();
    e.target.matches(".seat") ? openDrawer(e.target.dataset.open) : e.target.closest("[data-open]") && openDrawer(e.target.closest("[data-open]").dataset.open);
  }
});
document.addEventListener("input", e => {
  if (e.target.id === "sub-search") { state.sub.q = e.target.value.trim().toLowerCase(); renderSubagents(); $("#sub-search").focus(); }
  if (e.target.id === "disp-search") { state.disp.q = e.target.value.trim().toLowerCase(); renderDispatch(); $("#disp-search").focus(); }
  if (e.target.id === "palette-input") { palSel = 0; paletteFilter(e.target.value); }
});
document.addEventListener("change", e => {
  if (e.target.id === "disp-target") { state.disp.target = e.target.value; renderDispatch(); }
});
function setTheme(t) {
  document.documentElement.dataset.theme = t === "dark" ? "dark" : "";
  if (t === "dark") document.documentElement.setAttribute("data-theme", "dark"); else document.documentElement.removeAttribute("data-theme");
  const b = $("#btn-theme"); if (b) b.textContent = t === "dark" ? "Light" : "Dark";
  try { localStorage.setItem("dash-theme", t); } catch {}
}

/* boot */
try { setTheme(localStorage.getItem("dash-theme") || "light"); } catch {}
renderGlossary();
render();
load();
setInterval(() => { if (state.auto) load(); }, 60000);
setInterval(() => wireAges(document), 15000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.auto) load(); });

})();

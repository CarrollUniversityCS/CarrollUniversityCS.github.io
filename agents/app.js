"use strict";
/* Hermes fleet - lean control room. Static, read-only, no build step, no external assets. Fetches only relative data/*.json. */

const REFRESH_MS = 60000;
const DATA = { fleet: "data/fleet.json", court: "data/court.json", worklog: "data/worklog.json", judiciary: "data/judiciary.json", usage: "data/usage.json", activity: "data/activity.json" };
const DEFAULT_TH = { current: 12600, stale: 86400, stalled: 1800, not_advanced: 10800 };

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

/* ---------------------------------------------------- vocabulary (one pill language) */
const PILL = (cls, label, title) => `<span class="pill pill-${cls}"${title ? ` title="${esc(title)}"` : ""}><span class="dot" aria-hidden="true"></span>${esc(label)}</span>`;
const STATE = { running: ["run", "Running"], waiting: ["wait", "Waiting"], stalled: ["stall", "Stalled"], idle: ["idle", "Idle"], unknown: ["unk", "Unknown"] };
const DISPO = { pass: ["done", "Pass"], rework: ["fail", "Rework"], void: ["idle", "Void"], none: ["idle", "No ruling"] };
const TASKST = { DONE: ["done", "Finished"], RUNNING: ["run", "Running"], WAITING: ["wait", "Queued"], STALLED: ["stall", "Stalled"], IDLE: ["idle", "Idle"] };
const FRESH = { current: "Live", delayed: "Delayed", stale: "Stale", unknown: "Unknown" };
const GLOSSARY = [
  ["Running", "Executing a step right now."],
  ["Waiting", "Has work queued or is waiting on the PI; nothing is executing."],
  ["Idle", "No active or queued work recorded."],
  ["Stalled", "Open work, no activity for over 30 minutes, not waiting on the PI."],
  ["Live / Stale", "How old the last data sample is, not whether agents are busy."],
];

/* ------------------------------------------------------------------ state */
const S = {
  raw: { fleet: null, court: null, worklog: null, judiciary: null, usage: null }, err: {}, loadedAt: null, M: null, paused: false,
  route: { page: "overview", type: null, id: null }, opener: null,
  ui: { st: "all", q: "", view: "list", expanded: {} },
};

/* ------------------------------------------------------------------ load */
async function getJSON(n) {
  const r = await fetch(DATA[n] + "?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error(n + " HTTP " + r.status);
  return r.json();
}
async function load() {
  await Promise.all(Object.keys(DATA).map(async n => {
    try { S.raw[n] = await getJSON(n); delete S.err[n]; } catch (e) { S.err[n] = String(e.message || e); }
  }));
  S.loadedAt = nowS();
  try { S.M = buildModel(); derive(S.M); } catch (e) { S.M = null; S.err.model = String(e.message || e); }
  renderAll();
}

/* ------------------------------------------------- model + v9 fallbacks.
   Every dimension prefers the emitted v10 field; when it is absent (older emitter) it is
   derived here with the SAME rules documented in schema-v10.md, else "not recorded". */
function parseTokens(u) {
  const mult = { "": 1, k: 1e3, m: 1e6 };
  const one = w => { const m = new RegExp("([\\d.,]+)\\s*([kKmM]?)\\s*" + w + "\\b").exec(u || ""); return m ? Math.round(parseFloat(m[1].replace(/,/g, "")) * mult[m[2].toLowerCase()]) : null; };
  return [one("in"), one("out")];
}
const blankDims = () => ({ evaluation: { state: "not_evaluated" } });

function buildModel() {
  const { fleet, court, worklog } = S.raw;
  const th = Object.assign({}, DEFAULT_TH, (fleet && fleet.meta && fleet.meta.thresholds_s) || {});
  const freshOf = age => age == null ? "unknown" : age <= th.current ? "current" : age <= th.stale ? "delayed" : "stale";
  const M = { th, freshOf, fleetAt: fleet?.sampled_at ?? null };
  const sampled = fleet?.sampled_at ?? worklog?.sampled_at ?? null;

  M.agents = (fleet?.agents || []).map(a => {
    const age = a.last_activity_age_s ?? null, open = (a.open_tasks || 0) > 0;
    const expected = a.status === "RUNNING" || a.status === "STALLED" || a.kind === "driver" || (a.kind === "child" && open);
    return {
      ...a, open_tasks: a.open_tasks || 0,
      agent_state: a.agent_state ?? ({ RUNNING: "running", WAITING: "waiting", IDLE: "idle" }[a.status] || "unknown"),
      freshness: a.freshness ?? freshOf(age),
      stalled: a.stalled ?? !!(expected && age != null && age > th.stalled && !a.waiting_on_pi),
      parent: a.parent !== undefined ? a.parent : ({ driver: "default", child: "driver", standby: "default" }[a.kind] ?? null),
      project_id: a.project_id ?? (a.kind === "child" ? slug(a.project || a.display) : null),
      report: a.report ?? { state: a.kind !== "child" ? "not_required" : a.substate === "no report received" ? "missing" : open ? "expected" : "not_required", at: null, summary_present: null, outcome: null },
    };
  });
  M.agentById = Object.fromEntries(M.agents.map(a => [a.id, a]));
  const byDisp = Object.fromEntries(M.agents.map(a => [a.display, a]));

  M.disp = (fleet?.dispatch || []).map(f => {
    const hb = f.kind ? f.kind === "heartbeat" : (f.task == null && /reported idle/i.test(f.gist || ""));
    return { ...f, kind: hb ? "heartbeat" : "task", meaningful: !hb, project_id: f.project_id ?? byDisp[f.target]?.project_id ?? null,
      run_id: f.run_id ?? (f.task ? "task:" + f.task : null), key: `${f.at}|${f.target}|${f.task || "hb"}` };
  }).sort((a, b) => b.at - a.at);

  M.reports = (worklog?.child_reports || []).map(r => ({ ...r,
    state: r.state ?? (r.outcome === "missing_report" ? "missing" : "received"),
    summary_present: r.summary_present ?? !!(r.gist && r.gist !== "no summary text recorded") }));

  /* ---- runs ledger ---- */
  if (worklog?.runs) {
    M.runs = worklog.runs;
  } else {
    M.runs = [];
    (worklog?.delegated_runs || []).forEach(r => {
      const model = !r.model_chip || /\?/.test(r.model_chip) ? null : r.model_chip;
      const [tin, tout] = parseTokens(r.usage);
      const d = r.duration_s > 0 ? r.duration_s : null;
      const missing = [model == null && "model", ((tin == null && tout == null) || (tin || 0) + (tout || 0) === 0) && "tokens", d == null && "duration"].filter(Boolean);
      M.runs.push({ id: r.id, kind: "one_shot", name: r.name, agent: "Default Agent", parent_id: "default", project_id: null,
        started_at: r.start ?? null, last_event_at: r.last_activity_age_s != null && sampled ? sampled - r.last_activity_age_s : null,
        duration_s: d, in_progress: r.state === "ACTIVE", outcome: r.state === "FINISHED" ? "completed" : "unknown",
        agent_state: r.state === "ACTIVE" ? "running" : null, stalled: r.state === "STALLED",
        freshness: freshOf(r.last_activity_age_s ?? null), report: { state: "unknown", at: null, summary_present: null },
        artifact: { state: "unknown", kind: null }, ...blankDims(),
        telemetry: { complete: !missing.length, missing, model, tokens_in: tin, tokens_out: tout }, summary: r.gist, attempts: null });
    });
    const seen = new Set();
    M.disp.filter(f => f.kind === "task").forEach(f => {
      const latest = !seen.has(f.target); seen.add(f.target);
      const rp = latest ? M.reports.find(r => r.child === f.target) : null;
      const art = rp ? (rp.state === "received" && rp.summary_present ? "produced" : rp.state === "missing" ? "not_produced" : "unknown") : "unknown";
      M.runs.push({ id: f.run_id, kind: "driver_task", name: f.task, agent: f.target, parent_id: "driver", project_id: f.project_id,
        started_at: null, last_event_at: f.at, duration_s: null, in_progress: f.state === "RUNNING" || f.state === "WAITING",
        outcome: f.state === "DONE" ? "completed" : "unknown", agent_state: { RUNNING: "running", WAITING: "waiting" }[f.state] ?? null,
        stalled: f.state === "STALLED", freshness: freshOf(sampled ? sampled - f.at : null),
        report: { state: rp ? rp.state : "unknown", at: rp?.at ?? null, summary_present: rp?.summary_present ?? null },
        artifact: { state: art, kind: art === "produced" ? "report" : null }, ...blankDims(),
        telemetry: { complete: false, missing: ["model", "tokens", "duration"], model: null, tokens_in: null, tokens_out: null },
        summary: f.gist, attempts: f.attempts });
    });
    M.runs.sort((a, b) => (b.last_event_at || 0) - (a.last_event_at || 0));
  }
  M.runById = Object.fromEntries(M.runs.map(r => [r.id, r]));

  /* ---- deliverables ---- */
  M.deliverables = worklog?.deliverables ?? M.reports.filter(r => r.state === "received" && r.summary_present).map(r => ({
    id: `deliv:${slug(r.child)}:${r.at}`, kind: "report", title: r.gist, at: r.at, agent: r.child, project_id: byDisp[r.child]?.project_id ?? null,
    run_id: (M.runs.find(x => x.kind === "driver_task" && x.agent === r.child && (x.last_event_at || 0) <= (r.at || 0)) || {}).id ?? null,
    artifact_state: "produced", evaluation: { state: "not_evaluated" } }));

  /* ---- court (public view) ---- */
  const c = court || {};
  const dmap = { PASS: "pass", REWORK: "rework", VOID: "void" };
  M.court = c.public ?? {
    case: c.case ? { docket: c.case.id, title: c.case.title, work_product: null, disposition: dmap[c.case.verdict] || "none", status: c.case.chip,
      date_at: c.case.ended_at || c.case.started_at || null, required_revisions: null } : null,
    dimensions: ["Institutional fit", "Evidence sufficiency", "Usability", "Rubric compliance", "Failure modes", "First-time readability"],
    dispositions: (c.precedents || []).map(p => ({ docket: p.cite, date: p.date, title: p.title, disposition: dmap[String(p.ruling).toUpperCase()] || "none" })),
    last_disposition: c.last_verdict ? { value: dmap[String(c.last_verdict.value).toUpperCase()] || "none", at: c.last_verdict.at } : null,
  };
  M.courtRaw = c;

  /* ---- projects ---- */
  const caseId = M.court.case?.docket ?? null, caseDisp = M.court.case?.disposition;
  if (fleet?.projects) {
    M.projects = fleet.projects;
  } else {
    M.projects = [];
    for (const a of M.agents) {
      if (a.kind === "standby") {
        M.projects.push({ id: slug(a.display), name: a.display, kind: "standby", workstream: a.display, agent_id: a.id, objective: null, latest_update: null,
          deliverable: null, deliverable_state: "unknown", evaluation: { state: "not_evaluated", court_ref: null }, blockers: [], last_progress_at: null,
          open_tasks: 0, report_state: "not_required", agent_state: a.agent_state, stalled: a.stalled, freshness: a.freshness, last_event_at: a.last_activity_at });
      } else if (a.kind === "child") {
        const ev = M.disp.filter(f => f.target === a.display && f.kind === "task");
        const openEv = ev.find(f => ["RUNNING", "WAITING", "STALLED"].includes(f.state)), objEv = openEv || ev[0];
        const doneAt = ev.find(f => f.state === "DONE")?.at ?? null;
        const rp = M.reports.find(r => r.child === a.display), ok = rp && rp.state === "received" && rp.summary_present;
        const prog = [doneAt, ok ? rp.at : null].filter(Boolean);
        const bl = [];
        if (a.waiting_on_pi) bl.push({ kind: "waiting_on_pi", text: "Waiting on PI" });
        if (a.stalled) bl.push({ kind: "stalled", text: `Stalled: no progress event in over ${Math.round(th.stalled / 60)} min` });
        if (a.report.state === "missing") bl.push({ kind: "report_missing", text: "Expected report not received" });
        M.projects.push({ id: a.project_id, name: a.project ? a.project.replace(/[-_]+/g, " ").replace(/\b\w/g, m => m.toUpperCase()) : a.display, kind: "active",
          workstream: a.display, agent_id: a.id, objective: objEv?.gist ?? null,
          latest_update: ev[0] ? { at: ev[0].at, state: ev[0].state, text: ev[0].gist, run_id: ev[0].run_id } : null,
          deliverable: ok ? { kind: "report", title: rp.gist, at: rp.at, run_id: null } : null,
          deliverable_state: ok ? "produced" : a.report.state === "missing" ? "not_produced" : "unknown",
          evaluation: { state: "not_evaluated", court_ref: caseId && ev.some(f => (f.gist || "").toLowerCase().includes(caseId.toLowerCase())) ? { docket: caseId, disposition: caseDisp === "none" ? null : caseDisp } : null },
          blockers: bl, last_progress_at: prog.length ? Math.max(...prog) : null, open_tasks: a.open_tasks, report_state: a.report.state,
          agent_state: a.agent_state, stalled: a.stalled, freshness: a.freshness, last_event_at: a.last_activity_at });
      }
    }
  }
  M.projects = M.projects.map(p => ({ blockers: [], evaluation: { state: "not_evaluated", court_ref: null }, deliverable_state: "unknown", ...p }))
    .sort((a, b) => (a.kind !== "active") - (b.kind !== "active") || (b.last_progress_at || 0) - (a.last_progress_at || 0));
  M.projById = Object.fromEntries(M.projects.map(p => [p.id, p]));
  return M;
}

/* ---------------------------------------------------------- freshness (client clock) */
function freshNow() {
  const M = S.M; const th = M ? M.th : DEFAULT_TH;
  const f = age => age == null ? "unknown" : age <= th.current ? "current" : age <= th.stale ? "delayed" : "stale";
  const sources = ["fleet", "worklog", "court"].map(n => {
    const at = S.raw[n]?.sampled_at ?? null;
    return { name: n, at, age: at == null ? null : nowS() - at, state: at == null ? "unknown" : f(nowS() - at), failed: !!S.err[n] };
  });
  const rank = { stale: 3, delayed: 2, unknown: 1, current: 0 };
  const loaded = sources.filter(s => s.at != null);
  const overall = loaded.length ? loaded.reduce((w, s) => rank[s.state] > rank[w] ? s.state : w, "current") : "unknown";
  const oldest = loaded.length ? Math.min(...loaded.map(s => s.at)) : null;
  return { sources, overall, oldest, th };
}
/* ------------------------------------------------------------ one state per agent */
function derive(M) {
  /* Interactive (human-in-the-loop) Hermes/Claude sessions count as real work.
     Preferred source: fleet.json's `activity` block + its `kind:"interactive"` dispatch
     events (emitted server-side). Fallback: the activity.json sidecar, written by the
     live usage emitter — merge its session groups as coarse timeline events (one row
     per group, already deduped) so chat work is never mistaken for an idle fleet. */
  const FA = S.raw.fleet?.activity ?? null, SC = unavail("activity") ? null : S.raw.activity;
  M.act = FA ?? (SC?.sessions?.length ? SC : null);
  M.interactiveRunning = (M.act && (M.act.interactive_running ?? M.act.running_sessions)) || 0;
  if (!FA && SC?.sessions?.length && !M.disp.some(f => f.kind === "interactive")) {
    for (const g of SC.sessions) {
      if (!(g.last_activity_at > 0)) continue;
      const src = g.src === "hermes" ? "Hermes" : "Claude";
      M.disp.push({ at: g.last_activity_at, target: `${src} · ${g.label}`, state: g.active ? "RUNNING" : "DONE",
        task: null, gist: `interactive ${src.toLowerCase()} session` + (g.sessions > 1 ? ` · ${g.sessions} in last 24 h` : "")
          + (g.msgs ? ` · ${g.msgs} msgs · ${g.tools} tool calls` : ""),
        attempts: null, kind: "interactive", meaningful: true, project_id: null, run_id: null,
        key: `${g.last_activity_at}|${src} · ${g.label}|hb` });
    }
    M.disp.sort((a, b) => b.at - a.at);
  }
  M.agents.forEach(a => {
    a.state = a.stalled ? "stalled" : a.waiting_on_pi ? "waiting" : ["running", "waiting", "idle"].includes(a.agent_state) ? a.agent_state : "unknown";
  });
  M.counts = { running: 0, waiting: 0, stalled: 0, idle: 0, unknown: 0 };
  M.agents.forEach(a => M.counts[a.state]++);
  const real = M.disp.filter(f => f.meaningful);
  M.lastRealAt = real.length ? Math.max(...real.map(f => f.at)) : null;
  M.hbCount = M.disp.length - real.length;
  M.driverTickAt = M.agentById.driver?.last_activity_at ?? null;
  const cs = (S.raw.judiciary?.cases || []).map(c => ({ ...c, at: Date.parse(c.ruled_at) / 1000 })).sort((a, b) => b.at - a.at);
  M.cases = cs;
  const bench = b => cs.filter(c => c.bench === b).length;
  M.caseStats = { total: cs.length, pass: cs.filter(c => c.vote === "PASS").length, rework: cs.filter(c => c.vote === "REWORK").length,
    byBench: { district: bench("district"), supreme: bench("supreme") }, stats: S.raw.judiciary?.stats || null };
  const cb = M.caseStats;
  cb.otherVote = cb.total - cb.pass - cb.rework; cb.otherBench = cb.total - cb.byBench.district - cb.byBench.supreme;
}

/* ------------------------------------------------------------------ helpers */
const clip = (s, n = 72) => { s = String(s || "").trim(); if (s.length <= n) return s;
  const c = s.slice(0, n), i = c.lastIndexOf(" "); return c.slice(0, i > 40 ? i : n).replace(/[,;:(\s]+$/, "") + "…"; };
function taskTitle(g) {
  if (!g || /\[withheld\]/.test(g)) return "";
  const m = /[“"]([^”"]+)/.exec(g); let t = m ? m[1] : g;
  if (/^(idle|reported idle)/i.test(t)) return "";
  t = t.split(/(?<=[.!?])\s/)[0].replace(/\[file\]/g, "file").replace(/\s+/g, " ");
  return clip(t);
}
const fullText = g => g == null || g === "" ? "Not recorded" : g === "[withheld]" ? "Withheld for privacy" : String(g).replace(/\[file\]/g, "file");
const statePill = a => PILL(STATE[a.state][0], a.state === "waiting" && a.waiting_on_pi ? "Waiting on PI" : STATE[a.state][1]);
const dispoPill = (d, t) => { const m = DISPO[String(d || "none").toLowerCase()] || DISPO.none; return PILL(m[0], m[1], t); };
const unavail = n => !S.raw[n] || !!S.err[n];
const openHref = (type, id) => `#/${S.route.page}/${type}/${enc(id)}`;
const agentOf = id => S.M.agentById[id];
const agentByName = n => S.M.agents.find(a => a.display === n);
const card = (title, body, o = {}) => `<section class="card${o.cls ? " " + o.cls : ""}"${o.id ? ` id="${o.id}"` : ""}><div class="card-h"><h2>${title}</h2>${o.aside || ""}</div>${body}</section>`;
const empty = m => `<p class="empty">${esc(m)}</p>`;
const noData = () => `<p class="empty">Data unavailable</p>`;
const lnk = (href, text, extra = "") => `<a class="lnk" href="${href}"${extra}>${esc(text)}</a>`;
const absAgo = ts => ts == null ? "Not recorded" : `${stamp(ts)} (${ago(ts)})`;
const tagCls = t => `<span class="tag">${esc(t)}</span>`;

function row(o) {   // pill + name + one line + time (+ chevron). Whole row opens o.href.
  const nm = o.href ? `<a class="nm" href="${o.href}">${esc(o.name)}</a>` : `<span class="nm">${esc(o.name)}</span>`;
  return `<li class="row${o.href ? " is-link" : ""}"${o.href ? ` data-href="${o.href}"` : ""}${o.fk ? ` data-fk="${esc(o.fk)}"` : ""}>${o.pill || ""}<span class="nmwrap">${nm}${o.sub ? `<span class="sub ln">${esc(o.sub)}</span>` : ""}</span>${o.line ? `<span class="ln line">${o.line}</span>` : ""}<span class="tm">${o.time || ""}</span>${o.href ? '<span class="chev" aria-hidden="true">›</span>' : ""}</li>`;
}
function expander(key, label, body) {
  const on = !!S.ui.expanded[key];
  return `<div class="exp"><button class="btn-q" data-expand="${esc(key)}" aria-expanded="${on}">${on ? "▾" : "▸"} ${esc(label)}</button>${on ? `<div class="exp-b">${body}</div>` : ""}</div>`;
}
function bar(parts, cls = "") {   // [{n, cls, label}]
  const tot = parts.reduce((s, p) => s + p.n, 0);
  return `<div class="bar ${cls}" role="img" aria-label="${esc(parts.map(p => p.n + " " + p.label).join(", "))}">${tot ? parts.filter(p => p.n > 0).map(p => `<span class="seg seg-${p.cls}" style="flex:${p.n}" title="${p.n} ${esc(p.label)}"></span>`).join("") : '<span class="seg seg-idle" style="flex:1"></span>'}</div>`;
}

/* "Doing now" */
function doing(a) {
  const t = taskTitle(a.gist), n = a.open_tasks;
  if (a.state === "running") return [t || !a.gist ? "Running a task" : "Running · current step not recorded", t];
  if (a.state === "stalled") return ["Silent for " + span(a.last_activity_age_s) + (n ? ` · ${n} open` : ""), t];
  if (a.state === "waiting") return [a.waiting_on_pi ? "Waiting on PI" + (n ? ` · ${n} open` : "") : `${n} open · next dispatch pending`, t];
  if (a.state === "idle") {
    if (a.last_activity_at == null) return ["Idle · no activity recorded", ""];
    const same = dayKey(a.last_activity_at) === dayKey(S.M.fleetAt ?? nowS());
    return ["Idle since " + (same ? clock(a.last_activity_at) : stamp(a.last_activity_at)), ""];
  }
  return ["State not recorded", ""];
}

/* ------------------------------------------------------------- event strip */
function strip(evs, o = {}) {
  const M = S.M, end = M.fleetAt ?? nowS(), start = end - 86400;
  const win = evs.filter(f => f.at >= start && f.at <= end);
  const real = win.filter(f => f.meaningful);
  let head;
  if (!win.length) return `<p class="empty">No activity recorded in the last 24 h.</p>`;
  if (!o.noHead) head = (M.lastRealAt == null || end - M.lastRealAt > 6 * 3600)
    ? `<p class="insight">No real work recorded in the last ${span(M.lastRealAt == null ? 86400 : end - M.lastRealAt)}. Only idle check-ins since.</p>`
    : `<p class="insight">${real.length} real event${real.length === 1 ? "" : "s"} in the last 24 h.</p>`;
  const targets = [...new Set(win.map(f => f.target))];
  const rows = targets.map(t => {
    const marks = win.filter(f => f.target === t).sort((a, b) => a.meaningful - b.meaningful).map(f => {
      const pct = ((f.at - start) / 86400 * 100).toFixed(2), tip = `${clock(f.at)} · ${f.meaningful ? TASKST[f.state]?.[1] || "Event" : "Idle check-in"}`;
      return f.meaningful ? `<a class="mk mk-${f.state}" style="left:${pct}%" href="${openHref("event", f.key)}" title="${esc(tip)}" aria-label="${esc(t + " " + tip)}"></a>`
        : `<span class="mk hb" style="left:${pct}%" title="${esc(tip)}"></span>`;
    }).join("");
    return `<div class="srow"><span class="sl ln">${esc(t)}</span><div class="trk">${marks}</div></div>`;
  }).join("");
  return `${head || ""}<div class="strip">${rows}<div class="srow"><span class="sl"></span><div class="axis"><span>24 h ago</span><span>18 h</span><span>12 h</span><span>6 h</span><span>sample</span></div></div></div>${o.noHead ? "" : '<p class="note">Each mark is an event the daemon recorded. Gaps mean nothing was recorded.</p>'}`;
}

/* ------------------------------------------------------------ needs a look */
function needs() {
  const M = S.M, ref = M.fleetAt ?? nowS(), th = M.th, by = {}, items = [];
  const add = (a, r) => { (by[a.id] ??= { a, r: [] }).r.push(r); };
  M.agents.forEach(a => {
    if (a.stalled) add(a, "Stalled" + (a.last_activity_age_s != null ? " " + span(a.last_activity_age_s) : ""));
    if (a.report.state === "missing") add(a, "Report missing");
  });
  M.projects.filter(p => p.kind === "active" && p.open_tasks > 0 && (p.last_progress_at == null || ref - p.last_progress_at > th.not_advanced)).forEach(p => {
    const a = agentOf(p.agent_id); if (a) add(a, p.last_progress_at == null ? "No progress recorded" : "No progress in " + span(ref - p.last_progress_at));
  });
  M.projects.filter(p => p.evaluation?.court_ref?.disposition === "rework").forEach(p => { const a = agentOf(p.agent_id); if (a) add(a, "Rework needed"); });
  Object.values(by).forEach(x => items.push({ a: x.a, name: x.a.display, reasons: x.r, at: x.a.last_activity_at, stalled: x.a.state === "stalled", href: openHref("agent", x.a.id), pill: statePill(x.a) }));
  const cd = M.court.case;
  if (cd && cd.disposition === "rework") {
    const known = M.cases.some(c => c.id === cd.docket);
    items.push({ name: clip(String(cd.title || cd.docket).split(/:\s/)[0], 40), reasons: ["Rework needed"], at: cd.date_at, href: known ? openHref("case", cd.docket) : null, pill: dispoPill("rework") });
  }
  return items.sort((x, y) => (y.stalled - x.stalled) || (y.reasons.length - x.reasons.length) || ((x.at ?? 0) - (y.at ?? 0)));
}
function needsCard() {
  const items = needs(), fr = freshNow(), cap = 6;
  const rows = items.slice(0, cap).map(i => row({ pill: i.pill, name: i.name, line: esc(i.reasons.join(" · ")), time: i.at ? agoEl(i.at) : "", href: i.href, fk: "n:" + i.name }));
  if (fr.overall === "stale") rows.push(row({ pill: PILL("stall", "Stale"), name: "Data is stale", line: "", time: `sampled ${agoEl(S.M.fleetAt ?? fr.oldest)}` }));
  const n = items.length;
  const body = rows.length ? `<ul class="rows">${rows.join("")}</ul>${n > cap ? `<p class="more"><a class="lnk" href="#/agents" data-agent-filter="stalled">+ ${n - cap} more</a></p>` : ""}`
    : `<p class="ok">Nothing is stuck.</p>`;
  return card(`Needs a look · ${n}`, body);
}

/* ------------------------------------------------------------------ overview */
function heroCard() {
  const M = S.M, c = M.counts, ir = M.interactiveRunning || 0, n = c.running + ir, tot = M.agents.length;
  const order = [["running", "Running"], ["waiting", "Waiting"], ["stalled", "Stalled"], ["idle", "Idle"], ["unknown", "Unknown"]].filter(([k]) => k === "running" ? false : c[k] > 0 || k !== "unknown");
  const sentence = n === 0 ? "Nothing is executing right now." : n === 1 ? "1 agent is executing right now." : `${n} agents are executing right now.`;
  const legend = order.map(([k, w]) => `<button class="leg" data-filter-state="${k}"><span class="dot dot-${STATE[k][0]}" aria-hidden="true"></span>${w} <b>${c[k]}</b></button>`).join("");
  const stack = bar(["running", "waiting", "stalled", "idle", "unknown"].map(k => ({ n: k === "running" ? n : c[k], cls: STATE[k][0], label: k })), "bar-lg");
  return `<section class="card hero"><div class="hero-n"><div class="big num">${n}</div><div class="big-l">running now</div></div>
    <div class="hero-r"><p class="hero-s">${sentence}${ir ? ` Including ${ir} interactive session${ir === 1 ? "" : "s"} in the last ${Math.max(1, Math.round((M.act?.active_s ?? 300) / 60))} min.` : ""}</p>${stack}<div class="legend">${legend}</div>
    <p class="meta">${M.lastRealAt ? `Last real work ${agoEl(M.lastRealAt)}` : "No real work recorded"} · ${M.driverTickAt ? `Driver last tick ${agoEl(M.driverTickAt)}` : "Driver tick not recorded"}</p></div></section>`;
}
function agentsCard() {
  const M = S.M, ord = { running: 0, stalled: 1, waiting: 2 };
  const act = M.agents.filter(a => a.state !== "idle").sort((a, b) => (ord[a.state] ?? 3) - (ord[b.state] ?? 3));
  const idle = M.agents.filter(a => a.state === "idle");
  const rows = act.map(a => { const [m, t] = doing(a); return row({ pill: statePill(a), name: a.display, sub: t, line: esc(m), time: a.last_activity_at ? agoEl(a.last_activity_at) : "", href: openHref("agent", a.id), fk: "a:" + a.id }); });
  let names = "", k = 0; const list = idle.map(a => a.display);
  for (const x of list) { if ((names + ", " + x).length > 60 && k) break; names += (k ? ", " : "") + x; k++; }
  const foot = idle.length ? `<p class="more"><a class="lnk" href="#/agents" data-agent-filter="idle">${idle.length} idle · ${esc(names)}${k < list.length ? ` +${list.length - k}` : ""}</a></p>` : "";
  return card("Agents", (rows.length ? `<ul class="rows">${rows.join("")}</ul>` : empty("All agents idle.")) + foot);
}
function projectsCard() {
  const act = S.M.projects.filter(p => p.kind === "active");
  const rows = act.map(p => {
    const a = agentOf(p.agent_id);
    const res = p.deliverable_state === "produced" ? PILL("done", "Report in") : p.deliverable_state === "not_produced" ? PILL("stall", "No report") : "";
    const ct = p.evaluation?.court_ref ? dispoPill(p.evaluation.court_ref.disposition, p.evaluation.court_ref.docket) : "";
    return row({ pill: a ? statePill(a) : "", name: p.name, line: `${p.open_tasks} open · ${p.last_progress_at ? "progress " + ago(p.last_progress_at) : "no progress recorded"}`, time: res + ct, href: openHref("project", p.id), fk: "p:" + p.id });
  });
  return card(`Projects · ${act.length}`, rows.length ? `<ul class="rows">${rows.join("")}</ul>` : empty("No active projects."));
}
function courtMini() {
  if (unavail("judiciary")) return card("Court", noData());
  const cs = S.M.caseStats;
  return card("Court", `<p class="bignum num">${cs.total} <span>cases ruled</span></p>${verdictBar(cs)}<p class="more"><a class="lnk" href="#/court">Open Court ›</a></p>`);
}
function verdictBar(cs) {
  return bar([{ n: cs.pass, cls: "done", label: "pass" }, { n: cs.rework, cls: "fail", label: "rework" }, { n: cs.otherVote, cls: "idle", label: "other" }]) +
    `<p class="meta">${cs.pass} pass · ${cs.rework} rework${cs.otherVote ? ` · ${cs.otherVote} other` : ""}</p>`;
}
function overview() {
  if (unavail("fleet")) return card("Fleet", noData()) + courtMini();
  const M = S.M;
  return `${heroCard()}${needsCard()}
  <div class="grid2">${agentsCard()}${card("Last 24 hours", strip(M.disp))}</div>
  <div class="grid2">${projectsCard()}${courtMini()}</div>
  <p class="foot">Not yet recorded by the daemon: per-run tokens and cost, per-seat court votes.</p>`;
}

/* -------------------------------------------------------------------- agents */
function agentsPage() {
  if (unavail("fleet")) return card("Agents", noData());
  const M = S.M, c = M.counts, q = S.ui.q.trim().toLowerCase(), st = S.ui.st;
  const chips = [["all", "All", M.agents.length], ["running", "Running", c.running], ["waiting", "Waiting", c.waiting], ["stalled", "Stalled", c.stalled], ["idle", "Idle", c.idle]]
    .map(([k, w, n]) => `<button class="chip${st === k ? " is-on" : ""}" data-agent-filter="${k}" aria-pressed="${st === k}">${w} <b>${n}</b></button>`).join("");
  const list = M.agents.filter(a => (st === "all" || a.state === st) && (!q || (a.display + " " + a.kind + " " + (taskTitle(a.gist) || "")).toLowerCase().includes(q)));
  const toggle = `<span class="seg-t"><button class="chip${S.ui.view === "list" ? " is-on" : ""}" data-view="list">List</button><button class="chip${S.ui.view === "tree" ? " is-on" : ""}" data-view="tree">Hierarchy</button></span>`;
  const ctl = `<div class="ctl"><div class="chips">${chips}</div><input id="q-agents" type="search" placeholder="Search agents" value="${esc(S.ui.q)}" aria-label="Search agents">${toggle}</div>`;
  let body;
  if (S.ui.view === "tree") {
    const kids = p => M.agents.filter(a => a.parent === p);
    const node = a => { const k = kids(a.id); return `<li><ul class="rows">${row({ pill: statePill(a), name: a.display, sub: KIND_LABEL[a.kind] || a.kind, time: a.last_activity_at ? agoEl(a.last_activity_at) : "", href: openHref("agent", a.id), fk: "a:" + a.id })}</ul>${k.length ? `<ul class="tree">${k.map(node).join("")}</ul>` : ""}</li>`; };
    const roots = M.agents.filter(a => a.parent == null || !M.agentById[a.parent]);
    body = `<ul class="tree root">${roots.map(node).join("")}</ul>`;
  } else {
    body = list.length ? `<table class="tbl"><thead><tr><th>Agent</th><th>State</th><th>Doing now</th><th>Last active</th></tr></thead><tbody>${list.map(a => {
      const [m, t] = doing(a), h = openHref("agent", a.id);
      return `<tr class="is-link" data-href="${h}" data-fk="a:${esc(a.id)}"><td><a class="nm" href="${h}">${esc(a.display)}</a><span class="sub">${esc(KIND_LABEL[a.kind] || a.kind)}</span></td><td>${statePill(a)}</td><td>${esc(m)}${t ? `<span class="sub ln">${esc(t)}</span>` : ""}</td><td title="${esc(stamp(a.last_activity_at))}">${a.last_activity_at ? agoEl(a.last_activity_at) : '<span class="muted">—</span>'}</td></tr>`; }).join("")}</tbody></table>` : empty("No agents match.");
  }
  return card(`Agents · ${M.agents.length}`, ctl + body);
}
const KIND_LABEL = { default: "Root agent", driver: "Driver", child: "Project workstream", standby: "Standby project agent" };

/* --------------------------------------------------------------------- court */
function caseRow(c) {
  const t = c.tally && Number.isFinite(c.tally.pass) && Number.isFinite(c.tally.rework) ? `${c.tally.pass}–${c.tally.rework}` : "";
  return row({ pill: dispoPill(c.vote), name: c.id, line: `${tagCls(c.bench)}${t ? ` <span class="num">${t}</span>` : ""}`, time: agoEl(c.at), href: openHref("case", c.id), fk: "c:" + c.id });
}
function courtPage() {
  if (unavail("judiciary")) return liveBenchCard() + card("Court", noData());
  const M = S.M, cs = M.caseStats, st = cs.stats || {}, ps = M.court.dispositions || [], all = !!S.ui.expanded.allcases;
  const hero = `<section class="card"><p class="bignum num">${cs.total} <span>cases ruled</span></p>${verdictBar(cs)}<p class="meta">Contested or appeal ${st.contested_or_appeal ?? "not recorded"} · cert pending ${st.cert_pending ?? "not recorded"} · supreme queue ${st.supreme_queue_waiting ?? "not recorded"}${st.cert_granted_unqueued ? ` · <b>${st.cert_granted_unqueued} granted but not queued</b>` : ""}. Seat state and, after the tally, each seat's PASS/REWORK are public; ballot rationale and confidence are not.</p></section>`;
  const tiers = S.raw.judiciary.tiers || [], seats = i => tiers[i]?.seats?.length ? tiers[i].seats.length + " seats" : "";
  const ladder = `<section class="card"><div class="ladder"><div class="lbox"><b>District</b><span>${cs.byBench.district} ruling${cs.byBench.district === 1 ? "" : "s"} filed</span><small>${seats(0)}</small></div><span class="arr" aria-hidden="true">→</span><div class="lbox"><b>Cert</b><span>${st.cert_pending == null ? "not recorded" : st.cert_pending + " waiting"}</span><small>human gate</small></div><span class="arr" aria-hidden="true">→</span><div class="lbox"><b>Supreme</b><span>${cs.byBench.supreme} ruling${cs.byBench.supreme === 1 ? "" : "s"} filed</span><small>${seats(2)}</small></div>${cs.otherBench ? `<div class="lbox"><b>Other</b><span>${cs.otherBench} cases</span></div>` : ""}</div></section>`;
  const lc = M.court.case;
  const latest = lc ? card("Latest ruling", `<ul class="rows">${row({ pill: dispoPill(lc.disposition), name: clip(String(lc.title || lc.docket).split(/:\s/)[0], 90), time: lc.date_at ? agoEl(lc.date_at) : "" })}</ul>`) : "";
  const shown = all ? M.cases : M.cases.slice(0, 8);
  const recent = card(`Recent rulings · ${M.cases.length}`, M.cases.length ? `<ul class="rows">${shown.map(caseRow).join("")}</ul>${M.cases.length > 8 ? `<button class="btn-q more" data-expand="allcases">${all ? "Show fewer" : `Show all ${M.cases.length}`}</button>` : ""}` : empty("No rulings recorded."));
  const precs = card(`Precedents on file · ${ps.length}`, `<p class="meta">Rulings filed to the HEP library.</p>` + expander("precs", "Show precedents", `<ul class="rows">${ps.map(p => row({ pill: dispoPill(p.disposition), name: p.docket, sub: p.title, time: esc(p.date || ""), href: openHref("prec", p.docket), fk: "r:" + p.docket })).join("")}</ul>`));
  const pendCard = pendingCard();
  return liveBenchCard() + hero + ladder + pendCard + latest + recent + precs;
}

/* ------------------------------------------------------- court · live bench v2 */
/* Curved-hemicycle hero for the Court page. Live state comes from the court.v2
   feed (S.raw.court.session: public per-seat process state — see lbFramesReal;
   older feeds: `live`, `case`, `bench[]`); bench rosters from the judiciary tiers
   (tiers[District|Supreme].seats; tier-2 seats — claude/copilot lanes — get the
   "paid window" chip. The seats config has no removed/unseated flag today; if one
   appears, lbRoster filters it). The docket track is derived in lbTrack: District
   pending = judiciary pending rows, Cert gate = stats.cert_pending, Supreme queue
   = judiciary.supreme_queue (queue file ∩ granted ∩ unruled). "Bench" is an
   attribute of the hearing in session; with none in session the last hearing on
   disk is drawn as a dated record, labelled not-in-session. Bench selector:
   District (7) / Supreme (11) — an in-session bench claims the view by default;
   both in session stacks both benches; neither in session falls back to the
   remembered pick (localStorage) or District. DOM updates in place, diffed by
   seat id — only changed seats animate.
   Demo: ?demo=1 District loop (PASS 4-1) · ?demo=supreme 11-seat loop with 2
   recused, 1 failed, 1 abstained + double-reject veto banner · ?demo=both two
   stacked live hearings · &votes=0 hides published votes (neutral wax seals,
   like the real feed, which carries no vote values). The card eases to a dimmed
   "house lights" stage while any bench is in session (not because of demo
   mode); page dark theme stays opt-in via [data-theme="dark"] on <html>.
   SVG + CSS only, no libraries. */
const LB = {
  root: null, head: null, benchesBox: null, announce: null, track: null, banner: null,
  t0: Date.now() / 1000, fired: new Set(), interval: null, errLogged: 0,
  pick: null, pickTouched: false, expanded: {}, blocks: {}, visibleSig: "",
  sigHead: "", sigTrack: "", sigAnnounce: "", bound: false,
};
const LB_STATE_WORD = { wait: "waiting", del: "deliberating", sealed: "sealed", fail: "failed", rec: "recused", abst: "abstained", off: "",
  ns: "not seated", nob: "no ballot", nc: "not counted", unk: "no data" };
/* states without their own CSS reuse the nearest existing look; the label above stays exact */
const LB_CLS = { ns: "off", unk: "off", nob: "fail", nc: "abst" };
const LB_FALLBACK_IDS = {
  district: ["chief", "evidentiary", "functionalist", "textualist", "nemo-ultra", "ernie", "glm5"],
  supreme: ["chief", "evidentiary", "functionalist", "textualist", "risk", "sonnet", "haiku", "copilot", "nemo-ultra", "ernie", "glm5"],
};
const LB_PICK_KEY = "nagen.livebench.pick";
function lbParams() {
  const q = new URLSearchParams(location.search), hq = location.hash.includes("?") ? new URLSearchParams(location.hash.slice(location.hash.indexOf("?") + 1)) : null;
  const get = k => q.get(k) ?? (hq ? hq.get(k) : null);
  const d = (get("demo") || "").toLowerCase();
  return { demo: d === "1" ? "district" : d === "supreme" || d === "both" ? d : null, votes: get("votes") !== "0" };
}
const lbDemo = () => lbParams().demo;
const lbPad = n => String(n).padStart(2, "0");
function lbClockText(s) { s = Math.max(0, Math.floor(s)); const m = Math.floor(s / 60), h = Math.floor(m / 60); return h ? h + ":" + lbPad(m % 60) + ":" + lbPad(s % 60) : m + ":" + lbPad(s % 60); }
function lbSpanText(s) { s = Math.max(0, Math.round(s)); if (s < 60) return s + "s"; const m = Math.floor(s / 60); return m < 60 ? m + "m " + lbPad(s % 60) + "s" : Math.floor(m / 60) + "h " + lbPad(m % 60) + "m"; }
function lbPersona(s) { if (/chief/i.test(String(s.id) + " " + String(s.title || ""))) return "Chief"; const m = /\(([^)]+)\)/.exec(s.title || ""); return (m && m[1]) || String(s.id || "").replace(/[-_]+/g, " "); }
function lbMono(id) { const w = String(id).split(/[^a-z0-9]+/i).filter(Boolean); return (w.length > 1 ? w.map(x => x[0]).join("") : String(id).slice(0, 2)).toUpperCase(); }
function lbFamily(s) {
  const id = String(s.id || ""), m0 = String(s.model || "").toLowerCase();
  if (/copilot/i.test(id) || /^(mai|microsoft)/.test(m0)) return "copilot";
  const t = (m0.split(/[^a-z]+/)[0] || m0.slice(0, 8)).replace(/(ai|os|pro|b)$/, "") || lbMono(id).toLowerCase();
  return t.length > 10 ? t.slice(0, 10) : t;
}
const lbChipId = id => String(id).replace(/^(oslit|hep|patch[-_]?watch|pw)[-_]/i, "").slice(0, 18);
const lbReduced = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
const LB_STATE = { wait: "wait", waiting: "wait", pending: "wait", idle: "wait", convened: "wait", queued: "wait", seated: "wait",
  del: "del", deliberating: "del", deliberation: "del", thinking: "del", running: "del", active: "del", in_session: "del", voting: "del",
  sealed: "sealed", submitted: "sealed", voted: "sealed", filed: "sealed", done: "sealed", complete: "sealed", completed: "sealed",
  fail: "fail", failed: "fail", error: "fail", timeout: "fail", timed_out: "fail",
  rec: "rec", recused: "rec", recuse: "rec", abst: "abst", abstained: "abst", abstain: "abst",
  /* court.json session vocabulary (dash_emit PUBLIC_SEAT_STATE) + the collector's raw words */
  cast: "sealed", not_seated: "ns", away: "ns", no_ballot: "nob", not_counted: "nc" };
function lbNormState(b) {
  const k = String(b.state ?? b.status ?? "").toLowerCase().trim().replace(/[^a-z_]/g, "_");
  if (LB_STATE[k]) return LB_STATE[k];
  if (b.failed || b.error) return "fail";
  if (b.recused) return "rec";
  if (b.abstained) return "abst";
  if (b.sealed_at != null || b.sealed === true) return "sealed";
  if (b.deliberating === true) return "del";
  return "unk";   // never invent "waiting": an unrecognised state is shown as no data
}
const lbNum = v => v == null || v === "" || !Number.isFinite(+v) ? null : +v;
function lbSeatElapsed(b) {
  if (!b) return null;
  const e = b.elapsed_s ?? b.duration_s ?? b.took_s ?? null;
  if (e != null && Number.isFinite(+e)) return +e;
  const st = +b.started_at || null, en = +b.sealed_at || null;
  if (st && en && en > 1e8 && en >= st) return Math.max(0, en - st);
  return null;
}
/* Roster comes from data (judiciary tiers), never a hardcoded list. If the
   seats config ever flags s.removed / s.unseated, drop it here — engine keeps
   departed seats in the roster file for ballot history only. */
function lbRoster(bench) {
  const J = S.raw.judiciary || {}, seats = J.seats || [];
  const tier = (J.tiers || []).find(t => String(t.name || "").toLowerCase().startsWith(bench));
  let roster = (tier && tier.seats && tier.seats.length)
    ? tier.seats.map(id => seats.find(s => s.id === id) || { id })
    : seats.filter(s => String(s.bench || "").includes(bench));
  roster = roster.filter(s => s && !s.removed && !s.unseated);
  if (!roster.length) roster = LB_FALLBACK_IDS[bench].map(id => seats.find(s => s.id === id) || { id });
  return roster;
}
const lbPaid = r => +r.tier >= 2 || /metered|premium|paid/i.test(String(r.lane || r.cost || ""));
/* live: true = hearing in session · "record" = last hearing on disk (not live) · false = idle.
   missing: state for a roster seat absent from the feed — "ns" when the feed lists seats (so this
   seat is not on this bench), "unk" when the feed carries no per-seat state at all. Never "wait". */
function lbSeat(r, b, live, now, votesShown, missing) {
  const state = live ? (b ? lbNormState(b) : (missing || (live === "record" ? "ns" : "wait"))) : "off";
  const voteRaw = votesShown && b ? String(b.vote ?? b.disposition ?? b.ruling ?? "").toUpperCase() : "";
  const vote = state !== "sealed" ? "" : votesShown && (voteRaw === "PASS" || voteRaw === "REWORK") ? voteRaw : "SEALED";
  let final = lbSeatElapsed(b);
  if ((state === "sealed" || state === "fail" || state === "abst") && final == null) final = 0;
  const start = state === "del" && b && +b.started_at > 1e8 ? +b.started_at : null;
  return { id: String(r.id), persona: lbPersona(r), model: r.model || "", provider: r.provider || "", title: r.title || "",
    family: lbFamily(r), paid: lbPaid(r), mono: lbMono(r.id), state, vote, final, start, dissent: false,
    x: 50, y: 0, ph: 0, stag: 0 };
}
function lbFinishSeats(seats, vetoPair) {
  const pass = seats.filter(s => s.vote === "PASS").length, rework = seats.filter(s => s.vote === "REWORK").length;
  if (pass + rework > 0 && pass !== rework) { const minor = pass < rework ? "PASS" : "REWORK"; seats.forEach(s => { if (s.vote === minor) s.dissent = true; }); }
  let veto = null;
  if (vetoPair) {
    const a = seats.find(s => s.id === vetoPair[0]), b2 = seats.find(s => s.id === vetoPair[1]);
    if (a && b2 && a.vote === "REWORK" && b2.vote === "REWORK")
      veto = `Veto: ${lbPersona(a)} + ${lbPersona(b2)} both REWORK \u2192 ruling void`;
  }
  seats.forEach(s => {
    s.pop = [s.title || s.persona, [s.model, s.provider].filter(Boolean).join(" \u00b7 "),
      (LB_STATE_WORD[s.state] || "not seated") + (s.final != null && s.state !== "del" && s.state !== "off" ? " \u00b7 " + lbSpanText(s.final) : "")].filter(Boolean).join(" \u2014 ");
  });
  return veto;
}
/* Hemicycle geometry — 1 or 2 concentric arcs around the docket medallion
   (which nests inside the curve, Chief raised at center-top). x is % of box
   width, y px from box top, so the composition scales with the container.
   5..11 seats: single polar arc. 12..15: outer 7-seat arc (Chief + 3 per side)
   + inner arc (pairs flanking the medallion). Adapts to any seat count. */
function lbHemicycle(seats) {
  const n = seats.length;
  const ci = seats.findIndex(s => /chief/i.test(s.id + " " + s.title));
  const chief = ci >= 0 ? seats.splice(ci, 1)[0] : null;
  const two = n >= 12;
  let k = 0;
  const put = (s, x, y) => { s.x = x; s.y = y; s.ph = ((++k * 7) % 11) / 11; };
  if (chief) put(chief, 50, two ? 4 : 6);
  if (two) {
    /* outer 7-seat arc (chief + 3/side, bowl rising to the edges) + inner tier
       below it; inner x offsets sit 2-10% from outer ones, so inner starts
       only after the outer seat blocks end (clearance math in the CSS notes). */
    const OUT = [[10, 70], [20, 62], [30, 52]];
    const INN = [[12, 186], [22, 178], [31, 168], [40, 158]];
    seats.slice(0, 6).forEach((s, i) => { const g = OUT[Math.floor(i / 2)], sgn = i % 2 ? -1 : 1; put(s, 50 + g[0] * sgn, g[1]); });
    seats.slice(6).forEach((s, i) => {
      const r = Math.floor(i / 2), sgn = i % 2 ? -1 : 1, g = INN[Math.min(3, r)];
      put(s, 50 + g[0] * sgn, r > 3 ? g[1] + 14 * (r - 3) : g[1]);
    });
    return finish(300, true);
  }
  const m = Math.ceil(seats.length / 2);           // seats per side
  const s0 = m <= 3 ? 13 : m === 4 ? 11 : 9;       // uniform column pitch ≥ content width + gap
  seats.forEach((s, i) => {
    const sgn = i % 2 ? -1 : 1, t = Math.floor(i / 2) + 1;
    put(s, 50 + s0 * t * sgn, 58 + 70 * (t / m) * (t / m));
  });
  return finish(300, false);
  function finish(h, tw) {
    const all = (chief ? [chief] : []).concat(seats);
    all.forEach((s, i) => { s.stag = i % 2; });
    return { h, two: tw };
  }
}
function lbRuling(c, now) {
  const cs = c.case || {};
  if (c.live || cs.live) return null;
  const lv = c.last_verdict || (c.public && c.public.last_disposition);
  const at = lv ? +lv.at || Date.parse(lv.at) / 1000 : null;
  if (!at || !(now - at < 75)) return null;
  const raw = Array.isArray(c.bench) ? c.bench : Object.values(c.bench || {});
  let pass = 0, rework = 0;
  raw.forEach(b => { if (!b || typeof b !== "object") return; const v = String(b.vote ?? b.disposition ?? "").toUpperCase(); if (v === "PASS") pass++; else if (v === "REWORK") rework++; });
  let verdict = String(lv.value || cs.verdict || "").toUpperCase();
  if (!verdict && lv.v) verdict = String(lv.v).toUpperCase();
  const contested = verdict === "REWORK" || (cs.chip && /cert|contest/i.test(String(cs.chip))) || cs.contested === true;
  const tally = (pass || rework) ? ` ${pass}\u2013${rework}` : "";
  return { at, verdict, text: contested ? "Contested \u2192 Cert pending" : `Ruled: ${verdict || "\u2014"}${tally}` };
}
/* Docket track. Every number is read from judiciary.json, which derives it from disk:
   District pending = unruled case dirs (supreme-lane dirs excluded) \u00b7 Cert gate = rulings with
   cert_status "pending" \u00b7 Supreme queue = judiciary.supreme_queue (court_supreme_queue.json \u2229
   cert-granted \u2229 no supreme ruling; a missing file is 0). A feed without supreme_queue shows
   "not recorded" \u2014 the old cert_status heuristic is gone. A grant that never reached the queue
   file is shown as its own warning, not counted as queued. */
function lbTrack() {
  const J = S.raw.judiciary || {}, st = J.stats || {}, ps = J.pending || [];
  const dist = ps.filter(p => p.state !== "cert-granted");   // older feeds mixed heuristic supreme rows in here
  const cert = lbNum(st.cert_pending);
  const sq = J.supreme_queue && J.supreme_queue.known ? J.supreme_queue : null;
  const sup = sq ? (sq.items || []).filter(i => i.state === "waiting" || i.state === "started") : null;
  if (!ps.length && cert == null && !sq) return null;
  const genAt = lbNum(J.generated_at) ?? (J._generated ? Date.parse(J._generated) / 1000 : null);
  return { dist, cert, supreme: sup, sq, unqueued: sq ? (sq.granted_unqueued || []) : [], genAt: Number.isFinite(genAt) ? genAt : null };
}
function lbBenchFrame(bench, o) {
  const votesShown = o.votesShown !== false, seats = o.seats;
  const veto = lbFinishSeats(seats, bench === "supreme" ? ["risk", "sonnet"] : null);
  const shown = o.live || o.record;     // a record frame is the last hearing on disk, drawn as filed
  const expected = shown ? Math.max(1, seats.filter(s => !["rec", "ns", "off"].includes(s.state)).length) : Math.max(1, seats.length);
  const sealed = seats.filter(s => s.state === "sealed").length;
  const resolved = seats.filter(s => ["sealed", "fail", "abst"].includes(s.state)).length;
  const failN = seats.filter(s => s.state === "fail").length;
  const waiting = seats.filter(s => s.state === "wait" || s.state === "del").map(s => s.persona);
  const hemi = lbHemicycle(seats.slice());
  let ruling = o.ruling || null;
  if (veto && ruling) ruling = Object.assign({}, ruling, { veto: true, text: veto });
  let ticker;
  if (o.live && o.noSeatData) {
    ticker = "In session \u00b7 this feed carries no per-seat state (seats shown as no data, not as waiting)";
  } else if (o.live) {
    ticker = `${sealed} of ${expected} sealed`;
    const extra = [];
    if (waiting.length) extra.push("waiting on " + waiting.slice(0, 3).join(", ") + (waiting.length > 3 ? ` +${waiting.length - 3}` : ""));
    if (failN) extra.push(`${failN} failed`);
    if (o.quorum != null) extra.push(sealed >= o.quorum ? "quorum met" : `quorum ${o.quorum} not yet met`);
    if (extra.length) ticker += " \u00b7 " + extra.join(" \u00b7 ");
  } else ticker = o.idleNote || "No hearing in session";
  return { live: !!o.live, record: !!o.record, demo: !!o.demo, stalled: !!o.stalled, bench, votesShown,
    benchName: bench === "supreme" ? "Supreme bench" : "District bench",
    caseId: shown ? (o.caseId || (o.live ? "hearing in session" : "\u2014")) : "\u2014",
    quorum: shown ? o.quorum : null, seats, hemi,
    ring: shown && !o.noSeatData ? { n: expected, filled: resolved, expected, sealed } : null,
    ticker, clockAt: o.live ? o.clockAt : null, clockText: o.live ? null : (o.record ? o.recordClock || "not in session" : "hearing idle"), ruling };
}
/* Real feed. court.json `session` (dash_emit, 2026-12-02 audit) is the public process state of
   the displayed hearing: per-seat state from a closed vocabulary, seal times, quorum, stage and \u2014
   only after the tally \u2014 the PASS/REWORK family. session.live says whether it is in session; a
   non-live session is the LAST hearing on disk and is drawn as a dated record ("ruled 2h ago"),
   never as a live bench. Older feeds (no `session`, bench: []) render honestly: idle, or "in
   session \u00b7 no per-seat state" \u2014 never an all-"waiting" arc. */
function lbFramesReal() {
  const c = S.raw.court || {}, cs = c.case || {}, now = nowS();
  const ses = c.session && typeof c.session === "object" && Array.isArray(c.session.seats) ? c.session : null;
  const live = !!(ses ? ses.live : (c.live ?? cs.live));
  const rawBench = ses ? ses.seats : Array.isArray(c.bench) ? c.bench
    : Object.entries((c.bench && typeof c.bench === "object") ? c.bench : {}).map(([id, v]) => ({ seat: id, ...(v && typeof v === "object" ? v : { state: v }) }));
  const byId = {};
  rawBench.forEach(b => { if (!b || typeof b !== "object") return; const id = String(b.seat ?? b.id ?? b.seat_id ?? "").toLowerCase().replace(/^seat[-_]?/, ""); if (id) byId[id] = b; });
  const hasSeats = Object.keys(byId).length > 0;
  let benchName = String((ses && ses.bench) ?? c.bench_in_session ?? c.bench_name ?? cs.bench ?? "").toLowerCase();
  if (benchName !== "district" && benchName !== "supreme") {
    const supOnly = ["risk", "sonnet", "haiku", "copilot"];
    benchName = (lbNum(c.bench_size) === 11 || Object.keys(byId).some(id => supOnly.includes(id))) ? "supreme" : "district";
  }
  const active = live ? benchName : null;                       // the feed records at most one hearing
  const record = !live && ses && hasSeats ? benchName : null;   // last hearing on disk, drawn as filed
  const sessions = active ? new Set([active]) : new Set();
  const quorum = lbNum(ses ? ses.quorum : c.quorum);            // was `+c.quorum ?? \u2026`: null became 0
  const sampledAt = lbNum(c.sampled_at);
  const stalled = live && sampledAt != null && now - sampledAt > ((S.M && S.M.th && S.M.th.stalled) || 1800);
  const votesShown = ses ? !!ses.votes_published : rawBench.some(b => b && (b.vote ?? b.disposition ?? b.ruling) != null);
  const ruling = active ? lbRuling(c, now) : null;   // ruling banner rides the active bench only
  const caseId = (ses && ses.case_id) || cs.id || null;
  const endedAt = lbNum(ses ? ses.ended_at : cs.ended_at);
  const tl = ses && ses.tally ? ` ${ses.tally.pass}\u2013${ses.tally.rework}` : "";
  const verdict = String((ses && ses.verdict) || cs.verdict || "").toUpperCase();
  const lastNote = record
    ? `No hearing in session \u00b7 last hearing ${caseId || "\u2014"} \u00b7 ${verdict || "no ruling"}${tl}`
      + (endedAt ? ` \u00b7 ruled ${ago(endedAt)}` : " \u00b7 ruling time not recorded")
      + (ses.stage && ses.stage !== "docket" ? ` \u00b7 ${ses.stage === "opinion" ? "opinion filed, not yet docketed" : "stage " + ses.stage}` : "")
    : c.last_verdict && lbNum(c.last_verdict.at)
      ? "No hearing in session \u00b7 last ruling " + (String(c.last_verdict.value || "").toUpperCase() || "\u2014") + " " + ago(+c.last_verdict.at)
      : "No hearing in session";
  const mk = b => {
    const on = active === b, rec = record === b;
    return lbBenchFrame(b, {
      live: on, record: rec, demo: false, stalled: on && stalled, votesShown, noSeatData: on && !hasSeats,
      seats: lbRoster(b).map(r => lbSeat(r, (on || rec) ? byId[String(r.id).toLowerCase()] : null,
        on ? true : rec ? "record" : false, now, votesShown, hasSeats ? "ns" : "unk")),
      caseId: on || rec ? caseId : null,
      quorum: on || rec ? quorum : null,
      clockAt: on && lbNum((ses && ses.started_at) ?? cs.started_at) > 1e8 ? +((ses && ses.started_at) ?? cs.started_at) : null,
      recordClock: rec ? (endedAt ? "ruled " + ago(endedAt) : "not in session") : null,
      ruling: on ? ruling : null,
      idleNote: lastNote + (b === "supreme" && benchName !== "supreme" ? " \u00b7 no supreme hearing on record in this feed" : ""),
    });
  };
  return { district: mk("district"), supreme: mk("supreme"), sessions, record, sampledAt };
}
/* Scripted demo loops (~78 s cycle), rosters still from data:
   ?demo=1 District 7 seats (1 recused, 1 failed) -> PASS 4-1 · ?demo=supreme 11 seats (2 recused,
   1 failed, 1 abstained, Risk+Pragmatist double-REWORK veto) · ?demo=both = two
   live hearings stacked, phase-offset. &votes=0 -> neutral "sealed" stamps. */
function lbFrameDemoBench(bench, mode) {
  const { votes: votesShown } = lbParams(), sup = bench === "supreme";
  const active = mode === "both" || mode === (sup ? "supreme" : "district");
  const roster = lbRoster(bench);
  if (!active) {
    return lbBenchFrame(bench, { live: false, demo: true,
      seats: roster.map(r => lbSeat(r, null, false, nowS(), true)),
      idleNote: "No hearing in session \u00b7 last ruling " + (sup ? "AFFIRM (demo)" : "PASS 4\u20131 (demo)") });
  }
  const CYCLE = 78, off = mode === "both" && bench === "district" ? 30 : 0;
  const t = (((nowS() - LB.t0) + off) % CYCLE + CYCLE) % CYCLE, cStart = nowS() - t;
  const rate = sup ? 2.2 : 4.5, delStep = sup ? 0.9 : 1.15;
  /* indices into the live roster order (district 7 / supreme 11); -1 = none */
  const recs = sup ? [0, 9] : [0], faili = sup ? 8 : 5, absti = sup ? 10 : -1, diss = sup ? -1 : 3;
  const vetoIds = sup ? ["risk", "sonnet"] : [];
  const doneAt = 20 + (sup ? 10 : 6) * rate + 1.5;
  const live = t >= 5 && t < (mode === "both" ? 71 : 66);
  const sealAt = i => 20 + i * rate, delAt = i => 6.5 + i * delStep;
  const seats = roster.map((r, i) => {
    let state = "wait", final = null, vote = "", start = null;
    if (recs.includes(i)) state = t >= 6 ? "rec" : "wait";
    else if (t < delAt(i)) state = "wait";
    else if (i === faili && t >= sealAt(i)) state = "fail";
    else if (i === absti && t >= sealAt(i)) state = "abst";
    else if (t >= sealAt(i)) state = "sealed";
    else state = "del";
    if (state === "del") start = cStart + delAt(i);
    if (state === "sealed" || state === "fail" || state === "abst") final = Math.round(sealAt(i) - delAt(i));
    if (state === "sealed") vote = votesShown ? ((i === diss || vetoIds.includes(String(r.id))) ? "REWORK" : "PASS") : "SEALED";
    const s = lbSeat(r, { state, elapsed_s: final, started_at: start ? Math.round(start) : null }, true, nowS(), votesShown);
    s.state = state; s.final = final; s.start = start; s.vote = state === "sealed" ? vote : "";
    return s;
  });
  let ruling = null;
  if ((live && t >= doneAt) || (t >= 66 && t < 71))
    ruling = { at: cStart + Math.min(Math.max(doneAt, 0), 66), key: "demo-" + bench + "-" + Math.round(cStart), text: sup ? "Ruled: 5\u20132" : "Ruled: PASS 4\u20131" };
  return lbBenchFrame(bench, { live, demo: true, votesShown, seats,
    caseId: sup ? "demo-cert-appeal-12" : "demo-hep-2026-099", quorum: 4,
    clockAt: live ? cStart + 5 : null, ruling,
    idleNote: "No hearing in session \u00b7 last ruling " + (sup ? "5\u20132 (demo)" : "PASS 4\u20131 (demo)") });
}
function lbFramesDemo() {
  const district = lbFrameDemoBench("district", lbDemo()), supreme = lbFrameDemoBench("supreme", lbDemo());
  district.benchName += " \u00b7 demo"; supreme.benchName += " \u00b7 demo";
  const sessions = new Set();
  if (district.live) sessions.add("district");
  if (supreme.live) sessions.add("supreme");
  return { district, supreme, sessions };
}
function lbFrames() { return lbDemo() ? lbFramesDemo() : lbFramesReal(); }
/* Which benches to show: both stacked if both in session; else the selected
   bench — an in-session bench claims the view until the user picks; with no
   session, the remembered pick (or District) wins. */
function lbVisible(sessions, record) {
  if (sessions.size >= 2) return ["district", "supreme"];
  let b = LB.pick;
  if (b !== "district" && b !== "supreme") { try { b = localStorage.getItem(LB_PICK_KEY); } catch (e) { b = null; } }
  if (sessions.size === 1 && !LB.pickTouched) b = [...sessions][0];
  else if (!sessions.size && record && !LB.pickTouched) b = record;   // the last hearing's bench claims the idle view
  if (b !== "district" && b !== "supreme") b = "district";
  return [b];
}
function lbFireOnce(key, fn) {
  if (LB.fired.has(key)) return;
  LB.fired.add(key);
  if (LB.fired.size > 64) { const it = LB.fired.values(); for (let i = 0; i < 24; i++) { const v = it.next().value; if (v === undefined) break; LB.fired.delete(v); } }
  fn();
}
function liveBenchCard() {
  return `<section class="card lb-card" id="lb-root" aria-label="Live bench">
  <div class="card-h"><h2>Live bench</h2><span class="lb-head-r" id="lb-head-r"></span></div>
  <div class="lb-benches" id="lb-benches"></div>
  <p class="lb-sr" role="status" id="lb-announcer"></p>
  <div class="lb-track" id="lb-track"></div>
  <div class="lb-banner" id="lb-banner" aria-hidden="true"></div>
</section>`;
}
const lbTabHtml = (b, n, on) => `<button class="lb-tab${b === on ? " is-on" : ""}" role="tab" aria-selected="${b === on}" data-go="${b}">${b === "supreme" ? "Supreme" : "District"} bench (${n})</button>`;
function lbBlockHtml(bench, tabs) {
  return `<div class="lb-block" data-bench="${bench}">`
    + (tabs ? `<div class="lb-tabs" role="tablist" aria-label="Bench">${lbTabHtml("district", tabs.district, bench)}${lbTabHtml("supreme", tabs.supreme, bench)}</div>` : "")
    + `<div class="lb-stage"><div class="lb-benchbox" data-box>`
    +   `<svg class="lb-desk" viewBox="0 0 100 300" preserveAspectRatio="none" aria-hidden="true"><path d="M2 185 Q 50 275 98 185"/><path class="lb-desk2" d="M4 210 Q 50 296 96 210"/></svg>`
    +   `<div class="lb-docket" data-docket><svg class="lb-ring" viewBox="0 0 184 184" aria-hidden="true" data-ring></svg><div class="lb-docket-in">`
    +     `<span class="lb-gavel" data-gavel aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><g class="lb-gavel-head"><rect x="4.6" y="4.8" width="8.4" height="4.6" rx="1.6"/><line x1="11.4" y1="8.6" x2="17.8" y2="15"/></g><line x1="5.5" y1="20" x2="13.5" y2="20"/></svg></span>`
    +     `<div class="lb-benchname" data-benchname>${bench === "supreme" ? "SUPREME" : "DISTRICT"}</div>`
    +     `<div class="lb-docket-id mono ln" data-caseid title="\u2014">\u2014</div>`
    +     `<div class="lb-clock" data-clock>\u2014</div>`
    +     `<div class="lb-quorum mono" data-quorum></div>`
    +   `</div></div>`
    +   `<div class="lb-seats" data-seats role="list" aria-label="${bench === "supreme" ? "Supreme" : "District"} bench seats"></div>`
    + `</div></div>`
    + `<p class="lb-ticker" data-ticker></p></div>`;
}
function lbMount(card) {
  LB.root = card; LB.blocks = {}; LB.expanded = {};
  LB.head = $("#lb-head-r", card); LB.benchesBox = $("#lb-benches", card);
  LB.announce = $("#lb-announcer", card); LB.track = $("#lb-track", card); LB.banner = $("#lb-banner", card);
  LB.visibleSig = ""; LB.sigHead = LB.sigTrack = LB.sigAnnounce = "";
  if (!LB.bound) {
    LB.bound = true;
    card.addEventListener("click", e => {
      const more = e.target.closest("[data-more]");
      if (more) { LB.expanded[more.dataset.more] = !LB.expanded[more.dataset.more]; LB.sigTrack = ""; return; }
      const go = e.target.closest("[data-go]");
      if (go && LB.root) { LB.pick = go.dataset.go; LB.pickTouched = true; try { localStorage.setItem(LB_PICK_KEY, LB.pick); } catch (err) { } }
    });
  }
  try { LB.pick = localStorage.getItem(LB_PICK_KEY); } catch (e) { }
  lbStep();
}
function lbEnsureBlocks(vis, tabs) {
  const sig = vis.join(",") + "|" + (tabs ? "t" : "");
  if (sig === LB.visibleSig) return;
  LB.visibleSig = sig;
  LB.benchesBox.innerHTML = vis.map(b => lbBlockHtml(b, tabs)).join("");
  LB.blocks = {};
  vis.forEach(b => {
    const root = LB.benchesBox.querySelector(`[data-bench="${b}"]`);
    LB.blocks[b] = { root, box: $("[data-box]", root), docket: $("[data-docket]", root), ring: $("[data-ring]", root),
      caseid: $("[data-caseid]", root), clock: $("[data-clock]", root), quorum: $("[data-quorum]", root),
      gavel: $("[data-gavel]", root), seats: $("[data-seats]", root), ticker: $("[data-ticker]", root),
      seatEls: {}, sigs: {}, sigDocket: "", sigRing: "", sigTicker: "", bh: 0 };
  });
}
function lbRenderBlockSeats(blk, frame) {
  const sig = frame.seats.map(s => s.id).join(",");
  const rebuilt = blk.seats.dataset.sig !== sig;
  if (rebuilt) {
    blk.seats.dataset.sig = sig; blk.seatEls = {}; blk.seats.innerHTML = "";
    frame.seats.forEach(s => {
      const el = document.createElement("div");
      el.className = "lb-seat st-off"; el.tabIndex = 0; el.dataset.seat = s.id; el.setAttribute("role", "listitem");
      el.innerHTML = `<span class="lb-orbit" aria-hidden="true"><i></i></span><span class="lb-token"><b class="lb-mono">${esc(s.mono)}</b><span class="lb-vote mono"></span><span class="lb-paid" title="metered lane \u2014 paid window">pay</span></span><span class="lb-pname"></span><span class="lb-pfam mono"></span><span class="lb-pstate mono"></span><span class="lb-pop"></span>`;
      blk.seats.appendChild(el); blk.seatEls[s.id] = el;
    });
  }
  frame.seats.forEach(s => {
    const el = blk.seatEls[s.id]; if (!el) return;
    const chief = /chief/i.test(s.id + " " + s.title);
    const sg = [s.state, s.vote, s.dissent ? 1 : 0, s.final == null ? "" : Math.round(s.final)].join("|");
    if (!rebuilt && blk.sigs[s.id] === sg) return;
    const prevState = blk.sigs[s.id] ? String(blk.sigs[s.id]).split("|")[0] : null;
    el.style.setProperty("--x", s.x.toFixed(2) + "%"); el.style.setProperty("--y", s.y.toFixed(1) + "px");
    el.style.setProperty("--ph", s.ph); el.style.setProperty("--stag", s.stag);
    el.className = "lb-seat st-" + (LB_CLS[s.state] || s.state) + (s.dissent ? " lb-dissent" : "") + (chief ? " lb-chief" : "") +
      (s.x < 30 ? " lb-pop-l" : s.x > 70 ? " lb-pop-r" : "");
    $(".lb-vote", el).textContent = s.vote;
    el.classList.toggle("has-vote", !!s.vote);
    $(".lb-paid", el).classList.toggle("show", !!s.paid && frame.live);
    $(".lb-pname", el).textContent = s.persona;
    $(".lb-pfam", el).textContent = s.family;
    const st = $(".lb-pstate", el);
    st.textContent = (LB_STATE_WORD[s.state] || "") + (s.final != null && s.state !== "del" && s.state !== "off" ? " " + lbSpanText(s.final) : "");
    if (s.state === "del" && s.start) { st.dataset.lbAt = s.start; st.dataset.lbFmt = "long"; st.textContent = "deliberating " + lbClockText(nowS() - s.start); }
    else delete st.dataset.lbAt;
    $(".lb-pop", el).textContent = s.pop;
    el.setAttribute("aria-label", `${s.persona}${s.model ? " (" + s.model + ")" : ""}: ${LB_STATE_WORD[s.state] || "not seated"}${s.final != null && s.state !== "off" ? ", " + lbSpanText(s.final) : ""}. ${s.pop}`);
    if (s.state === "sealed" && prevState && prevState !== "sealed" && !lbReduced()) {
      el.classList.add("lb-stamp"); setTimeout(() => el.classList.remove("lb-stamp"), 750);
    }
    blk.sigs[s.id] = sg;
  });
}
function lbRenderBlockDocket(blk, frame) {
  if (blk.bh !== frame.hemi.h) { blk.bh = frame.hemi.h; blk.box.style.setProperty("--bh", frame.hemi.h + "px"); blk.root.classList.toggle("lb-two", frame.hemi.two); }
  const sg = [frame.caseId, frame.clockAt ? Math.round(frame.clockAt) : "", frame.clockText || "", frame.ring ? frame.ring.filled + "/" + frame.ring.n : "", frame.quorum ?? ""].join("|");
  if (sg === blk.sigDocket) return; blk.sigDocket = sg;
  blk.caseid.textContent = frame.caseId; blk.caseid.title = frame.caseId;
  blk.clock.classList.toggle("muted", frame.clockAt == null);
  if (frame.clockAt != null) {
    blk.clock.dataset.lbAt = frame.clockAt; blk.clock.dataset.lbFmt = "long";
    blk.clock.textContent = lbClockText(nowS() - frame.clockAt);
  } else { delete blk.clock.dataset.lbAt; blk.clock.textContent = frame.clockText || "\u2014"; }
  const rsig = frame.ring ? frame.ring.filled + "/" + frame.ring.n + "/" + (frame.quorum ?? "") : "off";
  if (rsig === blk.sigRing) return; blk.sigRing = rsig;
  if (!frame.ring) { blk.ring.innerHTML = ""; blk.quorum.textContent = ""; blk.quorum.classList.remove("lit"); return; }
  const n = Math.max(1, frame.ring.n), r = 82, cx = 92, seg = 360 / n, gap = Math.min(4, seg * 0.3);
  const pt = (deg, rr) => { const a = (deg - 90) * Math.PI / 180; return [cx + rr * Math.cos(a), cx + rr * Math.sin(a)]; };
  const arc = (a0, a1) => { const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r); return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`; };
  let h = "";
  for (let i = 0; i < n; i++) h += `<path d="${arc(i * seg + gap / 2, (i + 1) * seg - gap / 2)}" class="lb-seg${i < frame.ring.filled ? " on" : ""}"/>`;
  if (frame.quorum != null && frame.quorum <= n) {
    const qa = (frame.quorum / n) * 360, [x0, y0] = pt(qa, r - 8), [x1, y1] = pt(qa, r + 8);
    h += `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" class="lb-qtick${frame.ring.filled >= frame.quorum ? " lit" : ""}"/>`;
  }
  blk.ring.innerHTML = h;
  blk.quorum.textContent = frame.quorum != null ? `quorum ${frame.quorum}` : "";
  blk.quorum.classList.toggle("lit", frame.quorum != null && frame.ring.filled >= frame.quorum);
}
function lbRenderBlockTicker(blk, frame) {
  const sg = frame.ticker + "|" + (frame.clockAt ? Math.round(frame.clockAt) : "");
  if (sg === blk.sigTicker) return; blk.sigTicker = sg;
  blk.ticker.innerHTML = esc(frame.ticker) + (frame.clockAt != null ? ` \u00b7 <span class="mono" data-lb-at="${frame.clockAt}" data-lb-fmt="span" aria-hidden="true"></span>` : "");
}
function lbRenderBlock(frame) {
  const blk = LB.blocks[frame.bench]; if (!blk) return;
  blk.root.classList.toggle("lb-live", !!frame.live);
  blk.root.classList.toggle("lb-stalled", !!frame.stalled);
  blk.root.classList.toggle("lb-votes-hidden", !frame.votesShown);
  lbRenderBlockSeats(blk, frame); lbRenderBlockDocket(blk, frame); lbRenderBlockTicker(blk, frame);
  if (frame.ruling) {
    lbFireOnce(frame.ruling.key || "r" + frame.ruling.at, () => {
      LB.banner.textContent = frame.ruling.text;
      LB.banner.classList.toggle("lb-veto", !!frame.ruling.veto);
      LB.banner.classList.add("show"); LB.banner.setAttribute("aria-hidden", "false");
      if (frame.ring && frame.ring.filled >= frame.ring.expected) blk.docket.classList.add("lb-flash");
      blk.gavel.classList.add("lb-tap");
      setTimeout(() => blk.gavel.classList.remove("lb-tap"), 700);
      setTimeout(() => blk.docket.classList.remove("lb-flash"), 1700);
    });
  } else if (LB.banner.classList.contains("show")) {
    LB.banner.classList.remove("show"); LB.banner.setAttribute("aria-hidden", "true");
  }
}
/* Owner rule: every disk-bound state card shows its age. The age chip is the court feed's own
   sampled_at; past 1 h it turns into a warning so a stale feed can never read as live. */
const LB_STALE_FEED_S = 12600;
function lbRenderHead(sessions, demo, sampledAt) {
  const age = !demo && sampledAt != null ? nowS() - sampledAt : null;
  const ageTxt = age == null ? "" : age < 45 ? "just now" : ago(sampledAt);
  const stale = age != null && age > LB_STALE_FEED_S;
  const sg = (sessions.size ? "1" + [...sessions].join(",") : "0") + (demo || "") + "|" + ageTxt + (stale ? "!" : "");
  if (sg === LB.sigHead) return; LB.sigHead = sg;
  LB.head.innerHTML = (demo ? `<span class="lb-demo-badge" title="Scripted loop \u2014 not the real court feed.">DEMO DATA</span>` : "")
    + (sessions.size >= 2 ? `<span class="lb-pill run">${sessions.size} hearings in session</span>`
      : sessions.size === 1 ? `<span class="lb-pill run"><i></i>In session \u00b7 ${[...sessions][0]}</span>`
      : `<span class="lb-pill idle">No hearing in session</span>`)
    + (demo ? "" : sampledAt == null
      ? `<span class="lb-pill lb-age lb-age-stale" title="court feed carries no sample time">feed age not recorded</span>`
      : `<span class="lb-pill lb-age${stale ? " lb-age-stale" : ""}" title="court feed sampled ${esc(new Date(sampledAt * 1000).toLocaleString())}">${stale ? "STALE \u00b7 " : ""}feed ${esc(ageTxt)}</span>`);
}
function lbRenderTrack(frames) {
  const tk = lbTrack();
  const supSub = !tk ? "" : !tk.sq ? "queue not recorded in this feed"
    : tk.sq.error ? "queue file unreadable \u2014 treated as empty"
    : (tk.sq.file_present ? "granted by PI \u00b7 heard serially after district" : "no queue file \u00b7 nothing granted into it")
      + (frames.supreme.live ? " \u00b7 1 in session" : "");
  const ageTxt = tk && tk.genAt ? ago(tk.genAt) : null;
  const sg = tk ? [tk.dist.length, tk.supreme ? tk.supreme.length : "nr", tk.cert, supSub, tk.unqueued.join(","), ageTxt, JSON.stringify(LB.expanded)].join("|") : "none";
  if (sg === LB.sigTrack) return; LB.sigTrack = sg;
  if (!tk) { LB.track.innerHTML = `<p class="lb-lane-note">Docket queue not recorded.</p>`; return; }
  const chips = (k, items) => {
    const exp = LB.expanded[k], show = exp ? items : items.slice(0, 3);
    return show.map(it => `<span class="lb-chip mono" title="${esc(it.id)}">${esc(lbChipId(it.id))}</span>`).join("")
      + (!exp && items.length > 3 ? `<button class="lb-chip lb-more mono" data-more="${k}" title="Expand ${k} queue">+${items.length - 3}</button>` : "");
  };
  const lane = (k, label, items, o) => {
    const n = items == null ? "\u2014" : items.length;
    return `<div class="lb-lane lb-clickable${o.dot ? " lb-in-session" : ""}" data-go="${k}" tabindex="0" role="button" title="Show the ${k} bench" aria-label="${label}: ${items == null ? "not recorded" : n + " pending"}, show bench"><span class="lb-lane-top"><span class="lb-lane-lbl">${label}</span><b class="lb-lane-n num">${n}</b>${o.dot ? '<span class="lb-session-dot" title="bench in session"></span>' : ""}</span>${o.sub ? `<span class="lb-lane-sub mono">${esc(o.sub)}</span>` : ""}<span class="lb-chips">${chips(k, items || [])}</span>${o.warn || ""}</div>`;
  };
  const warn = tk.unqueued.length
    ? `<span class="lb-lane-sub lb-lane-warn mono" title="cert granted on disk but the case is not in the supreme queue file \u2014 it will not be heard until the PI queues it">\u26a0 ${tk.unqueued.length} granted, not queued: ${tk.unqueued.map(x => esc(lbChipId(x))).join(", ")}</span>` : "";
  LB.track.innerHTML =
    lane("district", "District pending", tk.dist, { dot: frames.district.live, sub: "free bench \u00b7 runs unattended" })
    + '<span class="lb-arr" aria-hidden="true">\u2192</span>'
    + `<div class="lb-lane lb-cert"><span class="lb-lane-top"><span class="lb-lane-lbl">Cert gate</span><b class="lb-lane-n num">${tk.cert == null ? "\u2014" : tk.cert}</b></span><span class="lb-lane-sub mono">${tk.cert == null ? "not recorded" : "contested \u00b7 awaiting PI"}</span></div>`
    + '<span class="lb-arr" aria-hidden="true">\u2192</span>'
    + lane("supreme", "Supreme queue", tk.supreme, { dot: frames.supreme.live, sub: supSub, warn })
    + `<p class="lb-lane-note lb-track-age">${ageTxt ? "docket counts as of " + esc(ageTxt) : "docket age not recorded"}</p>`;
}
function lbStep() {
  if (!LB.root || !document.contains(LB.root)) return;
  const fr = lbFrames(), sessions = fr.sessions, demo = lbDemo();
  LB.root.classList.toggle("lb-session", sessions.size > 0);
  const vis = lbVisible(sessions, fr.record);
  lbEnsureBlocks(vis, vis.length === 1 ? { district: lbRoster("district").length, supreme: lbRoster("supreme").length } : null);
  lbRenderHead(sessions, demo, fr.sampledAt ?? null);
  vis.forEach(b => lbRenderBlock(fr[b]));
  lbRenderTrack(fr);
  const annSig = vis.map(b => { const f = fr[b]; return f.live && f.ring ? `${b}:${f.ring.sealed}/${f.ring.expected}` : b + ":idle:" + (f.record ? f.caseId : ""); }).join("|");   // no clock text: avoid re-announcing every minute
  if (annSig !== LB.sigAnnounce) {
    LB.sigAnnounce = annSig;
    LB.announce.textContent = vis.map(b => { const f = fr[b]; return f.live && f.ring ? `${b === "supreme" ? "Supreme" : "District"} bench: ${f.ring.sealed} of ${f.ring.expected} ballots sealed` : null; }).filter(Boolean).join(" \u00b7 ")
      || (vis.map(b => fr[b]).find(f => f.record) || {}).ticker || "No hearing in session";
  }
  lbTickClocks();
}
function lbTickClocks() {
  if (!LB.root) return;
  const now = nowS();
  $$("[data-lb-at]", LB.root).forEach(el => {
    const txt = el.dataset.lbFmt === "span" ? lbSpanText(now - +el.dataset.lbAt) : lbClockText(now - +el.dataset.lbAt);
    if (el.textContent !== txt) el.textContent = txt;
  });
}
function lbStart() {
  if (LB.interval) return;
  document.addEventListener("visibilitychange", () => { if (LB.root) LB.root.classList.toggle("lb-paused", document.hidden); });
  let wasDemo = lbDemo();
  LB.interval = setInterval(() => {
    try {
      const card = document.getElementById("lb-root");
      if (card && card !== LB.root) lbMount(card);
      else if (!card) LB.root = null;
      if (!LB.root || !document.contains(LB.root) || document.hidden) return;
      const demo = lbDemo();
      if (demo !== wasDemo) { wasDemo = demo; LB.visibleSig = ""; LB.blocks = {}; LB.sigHead = LB.sigTrack = LB.sigAnnounce = ""; }
      lbStep();
    } catch (e) { if (window.console && !LB.errLogged) { LB.errLogged = 1; console.error("court live-bench:", e); } }
  }, 1000);
}
document.addEventListener("DOMContentLoaded", lbStart);

/* ------------------------------------------------------------------ activity */
const PENDST = { drafted: ["wait", "Drafted"], staged: ["idle", "Staged"], ready: ["run", "Ready"], queued: ["wait", "Queued"], held: ["stall", "Held"], blocked: ["stall", "Blocked"], "cert-granted": ["run", "Cert granted"] };
function pendingCard() {
  const ps = (S.raw.judiciary || {}).pending || [];
  if (!ps.length) return "";
  const shown = S.ui.expanded.allpend ? ps : ps.slice(0, 8);
  const body = `<ul class="rows">${shown.map(p => {
    const m = PENDST[p.state] || ["idle", p.state];
    return row({ pill: PILL(m[0], m[1]), name: p.id, sub: p.evidence ? "evidence on file" : "packet pending", time: p.updated ? agoEl(Date.parse(p.updated) / 1000) : "" });
  }).join("")}</ul>` + (ps.length > 8 ? `<button class="btn-q more" data-expand="allpend">${S.ui.expanded.allpend ? "Show fewer" : `Show all ${ps.length}`}</button>` : "");
  return card(`Pending · ${ps.length}`, body);
}
function usageCard() {
  const u = S.raw.usage;
  if (!u) return card("Tokens & cost", noData());
  const t = u.today || {}, c = u.court || {};
  const dayCost = b => Object.values(b.cost || {}).reduce((s, v) => s + v, 0) + Object.values(b.ce || {}).reduce((s, v) => s + v, 0);
  const spark = ((u.series || {}).day || []).slice(-14);
  const mx = Math.max(...spark.map(dayCost), 0.01);
  const pts = spark.map((b, i) => `${(i / Math.max(1, spark.length - 1) * 100).toFixed(1)},${(29 - dayCost(b) / mx * 27).toFixed(1)}`).join(" ");
  const tok = w => fmtK((w.input || 0) + (w.output || 0) + (w.thinking || 0));
  return card("Tokens & cost", `<p class="bignum num">$${(t.cost_usd || 0).toFixed(2)} <span>today${(t.cost_usd || 0) > 0 && (u.week || {}).cost_usd != null ? " · ~$/" + (((u.week || {}).cost_usd || 0) / 7).toFixed(2) + "d est.</span>" : "</span>"}</p>`
    + (spark.length > 1 ? `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" role="img" aria-label="daily spend, last ${spark.length} days"><polyline points="${pts}"/></svg>` : "")
    + `<p class="meta">${t.sessions || 0} sessions · ${tok(t)} tokens · ${(t.msgs || 0).toLocaleString()} msgs · ${(t.tools || 0).toLocaleString()} tool calls · +${t.lines_added || 0}/−${t.lines_removed || 0} lines</p>`
    + `<p class="meta">Court ballots ${c.ballots ?? "n/r"} · ${c.errors ?? 0} seat errors · median ${c.median_s ?? "—"}s · p95 ${c.p95_s ?? "—"}s</p>`
    + `<p class="note">Hermes/NRP spend is estimated (no endpoint pricing). Click-through charts (today → year, cost / tokens / activity) on the <a class="lnk" href="#/spend">Spend</a> page.</p>`);
}
function activityPage() {
  if (unavail("fleet")) return usageCard() + card("Activity", noData());
  const M = S.M, real = M.disp.filter(f => f.meaningful);
  const head = `<p class="insight">${real.length} real event${real.length === 1 ? "" : "s"} · ${M.hbCount} idle check-in${M.hbCount === 1 ? "" : "s"} hidden</p>`;
  if (!real.length) return usageCard() + card("Activity", head + empty("No real work recorded in the last 24 h"));
  let day = null, html = "";
  real.forEach(f => {
    const d = dayKey(f.at);
    if (d !== day) { html += `${day ? "</ul>" : ""}<h3 class="day">${esc(d)}</h3><ul class="rows">`; day = d; }
    const m = TASKST[f.state] || TASKST.IDLE;
    html += row({ pill: PILL(m[0], m[1]), name: f.target, sub: taskTitle(f.gist), time: esc(clock(f.at)), href: openHref("event", f.key), fk: "e:" + f.key });
  });
  return usageCard() + card("Activity", head + html + "</ul>");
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
  const heat = su.range === "365d" && !su.day;

  const rangeChips = `<div class="seg-t">${SPEND_RANGES.map(([k, l]) => `<button class="chip${!su.day && su.range === k ? " is-on" : ""}" data-sp="range" data-v="${k}">${l}</button>`).join("")}</div>`;
  const metricChips = `<div class="seg-t">${[["cost", "Cost"], ["tok", "Tokens"], ["act", "Activity"]].map(([k, l]) => `<button class="chip${su.metric === k ? " is-on" : ""}" data-sp="metric" data-v="${k}">${l}</button>`).join("")}</div>`;

  const tTot = spSeriesTot(prep.bk, keys);
  const sumOf = keys.map(k => ({ k, v: tTot[su.metric === "act" ? "cost" : su.metric][k] })).filter(x => x.v > 0).sort((a, b) => b.v - a.v);
  const actTot = Math.round(prep.bk.reduce((s, b) => s + (b.ms || 0) + (b.tc || 0), 0));
  const heroVal = ACT ? spTok(msgs + tools) : su.metric === "cost" ? money(cost) : spTok(tok);
  const estNote = !ACT && su.metric === "cost" && est > 0.005 ? ` <span class="sp-esttag">~${money(est)} est.</span>` : "";
  const head = `<p class="bignum num">${heroVal}${estNote} <span>${esc(su.proj || "all projects")}${ACT ? "" : " · " + esc(su.metric === "cost" ? "tokens " + spTok(tok) : "spend " + money(cost))} · ${esc(win[1])}</span></p>`
    + `<p class="meta">${runs} sessions · ${msgs.toLocaleString()} messages · ${tools.toLocaleString()} tool calls · ${apis.toLocaleString()} API calls${ACT ? " · " + money(cost) + " spend" : " · " + delta(ACT ? 0 : su.metric === "cost" ? cost : tok, su.metric === "cost" ? pCost : pTok, dLbl)}</p>`
    + `<h3 class="d-s">Per ${prep.hourly ? "hour" : heat ? "day (calendar)" : prep.unit}${prep.dayLabel ? " · " + esc(prep.dayLabel) : ""}</h3>`
    + (prep.dayLabel && su.day ? `<p class="sp-drill"><button class="btn-q" data-sp="back" data-v="${esc(su._from || su.range)}">‹ ${esc(prep.rangeLabel)}</button><span>${esc(prep.dayLabel)} · hourly detail</span></p>` : "")
    + rangeChips + metricChips
    + `<div class="sp-chartwrap">${heat ? spHeat(curD, su.metric, su.proj) : spChart(prep, keys, color, su.metric, su.sel, su.proj)}<div class="ctip" hidden></div></div>`
    + (ACT ? `<p class="meta"><span class="leg-sw" style="background:#17743f"></span>messages&nbsp;&nbsp;<span class="leg-sw" style="background:#b45309"></span>tool calls — project filter does not apply to activity.</p>`
           : spLegend(keys.length === allKeys.length ? [] : keys, sumOf, color, su.metric))
    + (su.proj ? `<p class="meta"><button class="btn-q" data-sp="proj" data-v="">show all projects</button></p>` : "")
    + (prep.lastRuns ? `<p class="meta">${esc(prep.lastLabel)} so far: ${prep.lastRuns} sessions.</p>` : "");

  const sessHtml = spSessionRows(u, prep, su.proj);
  return card("Spend & tokens", head)
    + card("Models", spModelsPanel(u) || empty("No model breakdown published yet."))
    + card("Token composition", spComposePanel(prep, su.proj))
    + (sessHtml ? card("Sessions", sessHtml) : "");
}

/* -------------------------------------------------------------------- drawer */
const fact = (k, v) => `<div class="fact"><dt>${esc(k)}</dt><dd>${v}</dd></div>`;
function drawerHtml() {
  const { type, id } = S.route, M = S.M;
  if (!type) return null;
  if (!M) return Object.keys(S.err).length ? null : "";
  const ag = x => x ? lnk(openHref("agent", x.id), x.display) : '<span class="muted">None</span>';
  if (type === "agent") {
    const a = agentOf(id); if (!a) return null;
    const kids = M.agents.filter(k => k.parent === a.id), RS = { missing: "Missing", received: "Received", expected: "Expected", not_required: "Not required" };
    const evs = M.disp.filter(f => f.target === a.display);
    return `<h3 class="d-h" id="d-title">${esc(a.display)}</h3><p>${statePill(a)} <span class="muted">${esc(doing(a)[0])}</span></p>
      <dl class="facts">${fact("Kind", esc(KIND_LABEL[a.kind] || a.kind))}${fact("Last active", esc(absAgo(a.last_activity_at)))}${fact("Open tasks", a.open_tasks)}${fact("Report", esc(RS[a.report.state] || "Not recorded"))}${fact("Parent", ag(agentOf(a.parent)))}${fact("Children", kids.length ? kids.map(ag).join(", ") : '<span class="muted">None</span>')}</dl>
      ${expander("d:task:" + a.id, "Full task text", `<p class="prose">${esc(fullText(a.gist))}</p>`)}
      ${evs.length ? `<h4 class="d-s">Last 24 hours</h4>${strip(evs, { noHead: true })}` : ""}`;
  }
  if (type === "project") {
    const p = M.projById[id]; if (!p) return null; const a = agentOf(p.agent_id), PS = { produced: "Report in", not_produced: "No report" };
    return `<h3 class="d-h" id="d-title">${esc(p.name)}</h3><p>${a ? statePill(a) : ""}</p>
      <dl class="facts">${fact("Agent", ag(a))}${fact("Open tasks", p.open_tasks)}${fact("Last progress", esc(p.last_progress_at ? absAgo(p.last_progress_at) : "No progress recorded"))}${fact("Report", esc(PS[p.deliverable_state] || "Not recorded"))}${p.evaluation?.court_ref ? fact("Court", dispoPill(p.evaluation.court_ref.disposition, p.evaluation.court_ref.docket)) : ""}</dl>
      ${p.deliverable ? expander("d:rep:" + p.id, "Latest report", `<p class="prose">${esc(fullText(p.deliverable.title))}</p>`) : ""}`;
  }
  if (type === "sess") {
    const s0 = ((S.raw.usage || {}).sessions || []).find(x => String(x.started_at) === id); if (!s0) return null;
    const tk = s0.tokens || {}, est = s0.cost_est > 0 && !(s0.cost_real > 0);
    const c = (s0.cost_real || 0) + (s0.cost_est || 0);
    return `<h3 class="d-h" id="d-title">${esc(s0.label)}</h3><p>${PILL("done", (est ? "~" : "") + money(c))}</p>
      <dl class="facts">${fact("Runtime", esc(s0.src === "hermes" ? "Hermes session" : "Claude Code session"))}${fact("Started", esc(absAgo(s0.started_at / 1000)))}${s0.msgs ? fact("Messages", s0.msgs + " · " + s0.tools + " tool calls") : ""}${fact("Wall time", s0.dur_s != null ? esc(span(s0.dur_s)) : "Not recorded")}${fact("API time", s0.api_s != null ? esc(span(s0.api_s)) : "Not recorded")}${fact("Models", esc((s0.models || []).join(", ") || "Not recorded"))}${fact("Input", fmtK(tk.input))}${fact("Output", fmtK(tk.output))}${fact("Thinking", fmtK(tk.thinking))}${fact("Cache reads", fmtK(tk.cache_read))}${fact("Cache writes", fmtK(tk.cache_creation))}${fact("Lines", `+${s0.lines_added || 0}/−${s0.lines_removed || 0}`)}</dl>
      <p class="note">${est ? "Cost is estimated at public list-price equivalents (the endpoint reports no pricing). " : ""}Cost is attributed to the session's start day.</p>`;
  }
  if (type === "event") {
    const f = M.disp.find(x => x.key === id); if (!f) return null; const m = TASKST[f.state] || TASKST.IDLE;
    return `<h3 class="d-h" id="d-title">${esc(f.meaningful ? m[1] : "Idle check-in")}</h3><p>${PILL(m[0], m[1])}</p>
      <dl class="facts">${fact("Agent", ag(agentByName(f.target)) === '<span class="muted">None</span>' ? esc(f.target) : ag(agentByName(f.target)))}${fact("Time", `<span class="mono">${esc(absAgo(f.at))}</span>`)}${f.attempts != null && f.attempts !== "" ? fact("Attempts", "attempt " + esc(f.attempts)) : ""}</dl>
      ${expander("d:ev:" + f.key, "Full task text", `<p class="prose">${esc(fullText(f.gist))}</p>`)}`;
  }
  if (type === "case") {
    const c = M.cases.find(x => x.id === id); if (!c) return null; const t = c.tally;
    const flags = [c.appeal_required && "Appeal required", c.overturning_precedent && "Overturned precedent", c.random_appel && "Random appel"].filter(Boolean);
    return `<h3 class="d-h" id="d-title"><span class="mono">${esc(c.id)}</span></h3><p>${dispoPill(c.vote)} ${tagCls(c.bench)}</p>
      <dl class="facts">${fact("Tally", t && Number.isFinite(t.pass) && Number.isFinite(t.rework) ? `<span class="num">${t.pass}–${t.rework}</span> <span class="muted">pass–rework</span>` : '<span class="muted">Tally not published</span>')}${fact("Ruled", esc(absAgo(c.at)))}${c.origin && c.origin.kind === "fleet-task" ? fact("Origin", `Fleet task output${c.origin.ref ? ` · ${esc(c.origin.ref)}` : ""} (PI-ordered)`) : ""}${flags.length ? fact("Flags", flags.map(tagCls).join(" ")) : ""}</dl>`;
  }
  if (type === "prec") {
    const p = (M.court.dispositions || []).find(x => x.docket === id); if (!p) return null;
    return `<h3 class="d-h" id="d-title">${esc(p.title)}</h3><p>${dispoPill(p.disposition)}</p><dl class="facts">${fact("Cite", `<span class="mono">${esc(p.docket)}</span>`)}${fact("Date", esc(p.date || "Not recorded"))}</dl>`;
  }
  return null;
}
let lastDrawer = "";
function renderDrawer() {
  const d = $("#drawer"), bd = $("#backdrop"), was = d.classList.contains("open");
  let html = null;
  try { html = drawerHtml(); } catch (e) { html = `<p class="muted">This detail could not be displayed.</p>`; }
  if (S.route.type && html == null) html = `<h3 class="d-h" id="d-title">Not found</h3><p class="muted">Not found in the current sample.</p>`;
  if (html === "") html = null;
  const open = html != null, full = open ? `<button class="drawer-x" data-act="close" aria-label="Close detail">×</button><div class="drawer-body">${html}</div>` : "";
  if (full !== lastDrawer) {
    const sy = $(".drawer-body", d)?.scrollTop || 0, fx = d.contains(document.activeElement) ? [...d.querySelectorAll("a,button")].indexOf(document.activeElement) : -1;
    d.innerHTML = full; lastDrawer = full;
    const b = $(".drawer-body", d); if (b) b.scrollTop = sy;
    if (fx > -1 && d.querySelectorAll("a,button")[fx]) d.querySelectorAll("a,button")[fx].focus();
  }
  d.classList.toggle("open", open); bd.classList.toggle("open", open);
  d.setAttribute("aria-hidden", open ? "false" : "true");
  if (open) { d.setAttribute("role", "dialog"); d.setAttribute("aria-modal", "true"); d.setAttribute("aria-labelledby", "d-title"); }
  if (open && !was) $(".drawer-x", d).focus();
  if (!open && was) restoreFocus();
}
function restoreFocus() {
  const k = S.opener; S.opener = null; if (!k) return;
  const sel = `[data-fk="${CSS.escape(k)}"]`, el = $(sel + " a") || $(sel); if (el) el.focus();
}

/* -------------------------------------------------------------------- shell */
const PAGES = { overview: ["Overview", overview], agents: ["Agents", agentsPage], court: ["Court", courtPage], spend: ["Spend", spendPage], activity: ["Activity", activityPage] };
function parseRoute() {
  const h = (location.hash || "").replace(/^#\/?/, "").split("/");
  let page = h[0];
  if (page.includes("?")) { h[0] = page = page.split("?")[0]; }  /* tolerate #/court?demo=1-style query-in-hash */
  const legacy = { projects: "overview", runs: "activity", judiciary: "court" };
  if (legacy[page]) { location.replace("#/" + legacy[page]); return false; }
  if (!PAGES[page]) page = "overview";
  let type = h[1] || null, id = h[2] ? decodeURIComponent(h[2]) : null;
  if (type && !id && page === "agents") { id = decodeURIComponent(type); type = "agent"; }
  if (type && !id) type = null;
  S.route = { page, type, id };
  return true;
}
function renderHeader() {
  const fr = freshNow(), M = S.M, at = M?.fleetAt ?? fr.oldest;
  $("#page-title").textContent = PAGES[S.route.page][0];
  const fb = $("#fresh-badge");
  fb.className = "fbadge fbadge-" + fr.overall;
  fb.textContent = fr.overall === "unknown" ? "Unknown" : `${FRESH[fr.overall]} · ${at ? ago(at) : "no sample"}`;
  fb.title = "Age of the last data sample, not whether agents are busy.";
  $("#sampled").textContent = at ? `Sampled ${stamp(at)} · ${TZ}` : "Awaiting first sample";
  const failed = Object.keys(S.err).filter(n => n !== "model");
  let msg = "";
  if (fr.overall === "stale") msg = `Data is stale · sampled ${ago(at)}.`;
  else if (fr.overall === "delayed") msg = `Data is delayed · sampled ${ago(at)}.`;
  else if (fr.overall === "unknown" && !failed.length) msg = "No data loaded yet.";
  if (failed.length) msg += `${msg ? " " : ""}Could not load: ${failed.join(", ")}.`;
  $("#banner").innerHTML = msg ? `<div class="banner banner-${fr.overall === "current" ? "delayed" : fr.overall}" role="status">${esc(msg)}</div>` : "";
  $("#btn-pause").textContent = S.paused ? "Resume auto-refresh" : "Pause auto-refresh";
  $("#btn-pause").setAttribute("aria-pressed", S.paused);
  $$(".nav a").forEach(a => { const on = a.dataset.page === S.route.page; a.classList.toggle("is-on", on); if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
}
let lastView = "";
function renderView() {
  const v = $("#view"), M = S.M, act = document.activeElement;
  const keep = act && act.id && v.contains(act) ? { id: act.id, s: act.selectionStart, e: act.selectionEnd } : null;
  let html;
  if (!M) html = Object.keys(S.err).length ? card("Data unavailable", empty("The data files could not be loaded.")) : card("Loading", empty("Loading…"));
  else { try { html = PAGES[S.route.page][1](); } catch (e) { html = card("This view could not be rendered", empty("Other pages are unaffected.")); if (window.console) console.error(e); } }
  const key = S.route.page + html;
  if (key === lastView) return; lastView = key;
  const fk = act && act.closest && act.closest("[data-fk]") && v.contains(act) ? act.closest("[data-fk]").dataset.fk : null;
  v.innerHTML = html;
  if (keep) { const el = document.getElementById(keep.id); if (el) { el.focus(); try { el.setSelectionRange(keep.s, keep.e); } catch (x) { /* not a text field */ } } }
  else if (fk) { const el = $(`[data-fk="${CSS.escape(fk)}"] a`, v); if (el) el.focus(); }
}
let lastPage = null;
function renderAll() {
  if (!parseRoute()) return;
  renderHeader(); renderView(); renderDrawer();
  if (lastPage !== S.route.page) { window.scrollTo(0, 0); lastPage = S.route.page; }
}
function rerender() { lastView = ""; renderHeader(); renderView(); }
function go(h) { if (location.hash === h) renderAll(); else location.hash = h; }

/* ----------------------------------------------------------------- palette */
function paletteItems() {
  const M = S.M, out = Object.entries(PAGES).map(([k, [t]]) => ({ t, k: "Page", h: "#/" + k }));
  if (!M) return out;
  const p = S.route.page;
  M.agents.forEach(a => out.push({ t: a.display, k: "Agent", h: `#/${p}/agent/${enc(a.id)}` }));
  M.projects.filter(x => x.kind === "active").forEach(x => out.push({ t: x.name, k: "Project", h: `#/${p}/project/${enc(x.id)}` }));
  M.cases.forEach(c => out.push({ t: c.id, k: "Case", h: `#/${p}/case/${enc(c.id)}` }));
  (M.court.dispositions || []).forEach(x => out.push({ t: x.docket + " " + x.title, k: "Precedent", h: `#/${p}/prec/${enc(x.docket)}` }));
  return out;
}
const PAL = { items: [], sel: 0 };
function palRender() {
  const q = $("#pal-input").value.trim().toLowerCase(), all = paletteItems();
  PAL.items = (q ? all.filter(i => (i.t + " " + i.k).toLowerCase().includes(q)) : all.filter(i => i.k === "Page")).slice(0, 30);
  PAL.sel = Math.min(PAL.sel, Math.max(0, PAL.items.length - 1));
  $("#pal-list").innerHTML = PAL.items.length ? PAL.items.map((i, n) => `<li role="option" class="${n === PAL.sel ? "is-on" : ""}" data-pal="${n}"><span class="pal-k">${esc(i.k)}</span><span class="pal-t ln">${esc(i.t)}</span></li>`).join("") : `<li class="muted pal-none">No matches.</li>`;
}
function palOpen() { S.palFrom = document.activeElement; const p = $("#palette"); p.classList.add("open"); $("#pal-input").value = ""; PAL.sel = 0; palRender(); $("#pal-input").focus(); }
function palClose() { $("#palette").classList.remove("open"); if (S.palFrom && S.palFrom.focus) S.palFrom.focus(); }
function palGo(n) { const i = PAL.items[n]; if (i) { $("#palette").classList.remove("open"); go(i.h); } }

/* ------------------------------------------------------------------- events */
const closeDrawer = () => { location.hash = "#/" + S.route.page; };
function noteOpener(t) { if (S.route.type) return; const r = t.closest("[data-fk]"); S.opener = r ? r.dataset.fk : null; }
document.addEventListener("click", e => {
  const t = e.target;
  if (t.closest("#palette") && !t.closest(".pal-box")) return palClose();
  const pi = t.closest("[data-pal]"); if (pi) return palGo(+pi.dataset.pal);
  const act = t.closest("[data-act]");
  if (act) {
    const a = act.dataset.act;
    if (a === "close") closeDrawer(); else if (a === "refresh") load(); else if (a === "pause") { S.paused = !S.paused; renderHeader(); } else if (a === "palette") palOpen();
    return;
  }
  if (t.closest("#backdrop")) return closeDrawer();
  const ex = t.closest("[data-expand]"); if (ex) { const k = ex.dataset.expand; S.ui.expanded[k] = !S.ui.expanded[k]; lastDrawer = ""; rerender(); renderDrawer(); const b = $(`[data-expand="${CSS.escape(k)}"]`); if (b) b.focus(); return; }
  const fs = t.closest("[data-filter-state],[data-agent-filter]");
  if (fs) { e.preventDefault(); S.ui.st = fs.dataset.filterState || fs.dataset.agentFilter; S.ui.view = "list"; if (S.route.page === "agents" && !S.route.type) return rerender(); return go("#/agents"); }
  const vw = t.closest("[data-view]"); if (vw) { S.ui.view = vw.dataset.view; return rerender(); }
  const sp = t.closest("[data-sp]");
  if (sp) {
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
    }
    else return;
    e.preventDefault(); rerender();
    const f = t.closest("button"); if (f && document.contains(f)) f.focus();
    return;
  }
  const a = t.closest("a[href]");
  if (a) { if (a.matches(".row a, tr a, .mk, .drawer a")) noteOpener(a); return; }
  if (t.closest("button, input, select, summary")) return;
  const r = t.closest("[data-href]"); if (r) { noteOpener(r); location.hash = r.dataset.href; }
});
document.addEventListener("input", e => {
  const id = e.target.id || "";
  if (id === "q-agents") { S.ui.q = e.target.value; rerender(); }
  else if (id === "pal-input") { PAL.sel = 0; palRender(); }
});
/* chart hover tooltip — one floating node, positioned beside the cursor */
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
document.addEventListener("keydown", e => {
  const pal = $("#palette").classList.contains("open");
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); pal ? palClose() : palOpen(); return; }
  if (pal) {
    if (e.key === "Escape") palClose();
    else if (e.key === "ArrowDown") { e.preventDefault(); PAL.sel = Math.min(PAL.sel + 1, PAL.items.length - 1); palRender(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); PAL.sel = Math.max(PAL.sel - 1, 0); palRender(); }
    else if (e.key === "Enter") { e.preventDefault(); palGo(PAL.sel); }
    return;
  }
  if (e.key === "Escape" && S.route.type) { closeDrawer(); return; }
  if (e.key === "Tab" && $("#drawer").classList.contains("open")) {
    const f = $$("#drawer a[href], #drawer button"); if (!f.length) return;
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && (i === f.length - 1 || i < 0)) { e.preventDefault(); f[0].focus(); }
  }
});
window.addEventListener("hashchange", () => {
  const prev = S.route.page;
  if (!parseRoute()) return;
  if (prev !== S.route.page) { renderHeader(); renderView(); window.scrollTo(0, 0); lastPage = S.route.page; }
  renderDrawer();
});

function tickAges() {
  $$(".js-ago").forEach(el => { const ts = el.dataset.ts; if (ts) el.textContent = ago(+ts); });
  if (S.M) renderHeader();
}
function init() {
  $("#glossary").innerHTML = GLOSSARY.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
  renderAll(); load();
  setInterval(() => { if (!S.paused) load(); }, REFRESH_MS);
  setInterval(tickAges, 15000);
}
document.addEventListener("DOMContentLoaded", init);

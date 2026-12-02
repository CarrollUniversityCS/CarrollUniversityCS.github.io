"use strict";
/* Hermes Fleet — Control Room v10. Static, read-only, no build step, no external assets.
   Fetches only relative data/*.json. Six state dimensions are never mixed (see schema-v10.md). */

// Court publication policy (PI decision, audit 2F). false = restricted-public view only.
// true = additionally render per-seat bench detail, but ONLY via courtBenchDetailHtml() below.
const COURT_PUBLIC_DETAIL = false;   // PI default. true = full bench detail.

const REFRESH_MS = 60000;
const DATA = { fleet: "data/fleet.json", court: "data/court.json", worklog: "data/worklog.json", judiciary: "data/judiciary.json" };
const DEFAULT_TH = { current: 360, stale: 1800, stalled: 1800, not_advanced: 10800 };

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
const stamp = ts => ts == null ? "\u2014" : new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const clock = ts => ts == null ? "\u2014" : new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const durTxt = s => (s == null || s <= 0) ? "duration unavailable" : (s < 60 ? s + " s" : span(s));
const tzName = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return "local time"; } };
const timeCell = ts => ts == null ? `<span class="muted">${NR}</span>` : `<span class="mono">${esc(stamp(ts))}</span><span class="cell-sub">${agoEl(ts)}</span>`;
const txt = s => (s == null || s === "") ? `<span class="muted">${NR}</span>` : s === "[withheld]" ? `<span class="muted">withheld for privacy</span>` : esc(s);

/* ---------------------------------------------------- vocabulary (one per dimension) */
const PILL = (cls, label, title) => `<span class="pill pill-${cls}"${title ? ` title="${esc(title)}"` : ""}><span class="dot" aria-hidden="true"></span>${esc(label)}</span>`;
const AGENT_ST = { running: ["run", "Running"], waiting: ["wait", "Waiting"], idle: ["idle", "Idle"], unknown: ["unk", "Unknown"] };
const OUTCOME = { completed: ["done", "Completed"], failed: ["fail", "Failed"], timed_out: ["fail", "Timed out"], cancelled: ["idle", "Cancelled"], unknown: ["unk", "Unknown"] };
const REPORT = { expected: ["wait", "Expected"], received: ["done", "Received"], missing: ["fail", "Missing"], not_required: ["idle", "Not required"], unknown: ["unk", "Unknown"] };
const ARTIFACT = { produced: ["done", "Produced"], not_produced: ["stall", "Not produced"], superseded: ["idle", "Superseded"], unknown: ["unk", "Unknown"] };
const EVAL = { passed: ["done", "Passed"], passed_with_caveats: ["wait", "Passed with caveats"], failed: ["fail", "Failed"], pending: ["wait", "Pending"], not_evaluated: ["idle", "Not evaluated"], unknown: ["unk", "Unknown"] };
const FRESH = { current: ["done", "Current"], delayed: ["wait", "Delayed"], stale: ["stall", "Stale"], unknown: ["unk", "Unknown"] };
const DISPO = { pass: ["done", "Pass"], rework: ["fail", "Rework"], void: ["idle", "Void"], none: ["idle", "No final disposition"] };
const TASKST = { DONE: ["done", "Ended"], RUNNING: ["run", "Running"], WAITING: ["wait", "Open"], STALLED: ["stall", "Blocked"], IDLE: ["idle", "Idle"] };
const TASK_LABEL = { DONE: "Task ended", RUNNING: "Task in progress", WAITING: "Task open", STALLED: "Task blocked", IDLE: "Idle" };
const dimPill = (map, key) => { const m = map[key] || map.unknown || map.none; return PILL(m[0], m[1]); };
const stalledPill = () => PILL("stall", "Stalled", "Derived: expected or open work and no activity event past the threshold. Not the same as Stale (data age).");
const KIND_LABEL = { default: "Root agent", driver: "Driver", child: "Project workstream", standby: "Standby project agent" };

const GLOSSARY = [
  ["Agent state", "Running, Waiting, Idle or Unknown, as of the sample."],
  ["Run outcome", "Completed, Failed, Timed out, Cancelled or Unknown. Completed means execution ended \u2014 never proof of useful output."],
  ["Report state", "Expected, Received, Missing or Not required. Missing = the driver expected a report and none usable came back."],
  ["Artifact state", "Produced, Not produced, Superseded or Unknown."],
  ["Evaluation", "Passed, Passed with caveats, Failed, Pending or Not evaluated. A pass means a rubric was met, not that a claim is proven."],
  ["Freshness", "Current, Delayed, Stale or Unknown: how old the observation is."],
  ["Stalled", "Derived, not reported: open or expected work and no activity event for over 30 min, and not waiting on the PI."],
  ["Waiting on PI", "A bare label. Nothing about the decision is published."],
];

/* ------------------------------------------------------------------ state */
const S = {
  raw: { fleet: null, court: null, worklog: null, judiciary: null }, err: {}, loadedAt: null, M: null, paused: false,
  route: { page: "overview", id: null },
  ui: {
    projSub: "progress", runsSub: "ledger", agentView: "list", q: { runs: "", agents: "", activity: "", court: "" },
    runs: { kind: "all", tel: "all", rep: "all" }, agents: { st: "all" }, act: { show: "meaningful", target: "all" },
    expanded: {}, showAllAtt: false,
  },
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
  try { S.M = buildModel(); } catch (e) { S.M = null; S.err.model = String(e.message || e); }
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

/* ----------------------------------------------------------------- shared bits */
const runHref = id => `#/runs/${enc(id)}`;
const projHref = id => `#/projects/${enc(id)}`;
const agentHref = id => `#/agents/${enc(id)}`;
const courtHref = id => `#/court/${enc(id)}`;
const lnk = (href, text, cls = "") => `<a class="lnk ${cls}" href="${href}">${esc(text)}</a>`;
const card = (title, body, o = {}) => `<section class="card${o.cls ? " " + o.cls : ""}"><div class="card-h"><h2>${esc(title)}</h2>${o.sub ? `<p class="sub">${o.sub}</p>` : ""}</div>${body}</section>`;
const emptyBox = m => `<div class="empty">${m}</div>`;
const labeled = (label, pill) => `<span class="dimwrap"><span class="dimlab">${esc(label)}</span>${pill}</span>`;
const freshTag = f => (f === "stale" || f === "delayed") ? `<span class="fresh fresh-${f}">${FRESH[f][1]}</span>` : "";
const projName = id => S.M.projById[id]?.name ?? null;

/* ------------------------------------------------------------ attention queue */
function attentionItems() {
  const M = S.M, fr = freshNow(), th = M.th, items = [];
  const NAMES = { fleet: "fleet state", worklog: "run ledger", court: "court" };
  const bad = fr.sources.filter(s => s.state === "stale" || s.state === "delayed" || s.failed);
  if (bad.length) {
    const hard = bad.some(s => s.state === "stale" || s.failed);
    const ats = bad.map(s => s.at).filter(x => x != null);
    items.push({ sev: hard ? 0 : 6, kind: hard ? "Stale data source" : "Delayed data source", title: bad.map(s => NAMES[s.name]).join(", "),
      detail: bad.map(s => s.failed ? `${NAMES[s.name]} could not be fetched` : `${NAMES[s.name]} sampled ${span(s.age)} before now`).join("; ") + ". Statuses below describe the moment of sampling, not now.",
      at: ats.length ? Math.min(...ats) : null, href: null });
  }
  const cd = M.court.case;
  if (cd && (cd.disposition === "rework" || cd.disposition === "void"))
    items.push({ sev: 1, kind: cd.disposition === "rework" ? "Evaluation: rework required" : "Evaluation: void", title: cd.docket,
      detail: "Final disposition recorded for the latest Court case.", at: cd.date_at, href: courtHref(cd.docket), cta: "View docket" });
  M.projects.filter(p => p.evaluation?.court_ref?.disposition === "rework").forEach(p =>
    items.push({ sev: 1, kind: "Evaluation: rework required", title: p.name, detail: `Court ruling referenced by this project: ${p.evaluation.court_ref.docket}.`, at: p.last_progress_at, href: projHref(p.id), cta: "View project" }));
  M.agents.filter(a => a.stalled).forEach(a => items.push({ sev: 2, kind: "Stalled", title: a.display,
    detail: `Rule: open or expected work and no activity event for over ${span(th.stalled)}, not waiting on PI. Last event ${span(a.last_activity_age_s)} before sampling.`,
    at: a.last_activity_at, href: agentHref(a.id), cta: "View agent" }));
  M.agents.filter(a => a.report.state === "missing").forEach(a => items.push({ sev: 3, kind: "Expected report missing", title: a.display,
    detail: `${a.open_tasks} open task(s). The latest report record has outcome \u201cmissing_report\u201d and no summary, so no usable deliverable came back.`,
    at: a.report.at ?? a.last_activity_at, href: a.project_id ? projHref(a.project_id) : agentHref(a.id), cta: "View project" }));
  const noOut = M.runs.filter(r => r.kind === "one_shot" && r.outcome === "completed" && !r.telemetry?.complete);
  if (noOut.length) items.push({ sev: 4, kind: "Completed with no recorded output", title: `${noOut.length} one-shot run${noOut.length > 1 ? "s" : ""}`,
    detail: "Ended as completed, but model, tokens and output are not recorded. Completion is not evidence of useful work.",
    at: Math.max(...noOut.map(r => r.last_event_at || 0)) || null, href: "#/runs", cta: "Review runs", setFilter: "incomplete" });
  const ref = M.fleetAt ?? nowS();
  M.projects.filter(p => p.kind === "active" && p.open_tasks > 0 && (p.last_progress_at == null || ref - p.last_progress_at > th.not_advanced)).forEach(p =>
    items.push({ sev: 5, kind: "Project not advanced", title: p.name,
      detail: `Open work, but no task has ended and no report has arrived in over ${span(th.not_advanced)}.`, at: p.last_progress_at, href: projHref(p.id), cta: "View project" }));
  return items.sort((a, b) => a.sev - b.sev);
}
function attentionCard() {
  const items = attentionItems(), cap = 4, shown = S.ui.showAllAtt ? items : items.slice(0, cap);
  const body = items.length ? `<ul class="att-list">${shown.map(i => `<li class="att att-s${Math.min(i.sev, 5)}">
      <div class="att-main"><span class="att-kind">${esc(i.kind)}</span><strong class="att-title">${esc(i.title)}</strong><span class="att-detail">${esc(i.detail)}</span></div>
      <div class="att-meta"><span>${i.at ? `Last observed ${agoEl(i.at)}` : "Last observed: not recorded"}</span>${i.href ? `<a class="lnk" href="${i.href}"${i.setFilter ? ` data-set-filter="${i.setFilter}"` : ""}>${esc(i.cta || "View")} \u203a</a>` : ""}</div></li>`).join("")}</ul>
    ${items.length > cap ? `<button class="btn btn-quiet" data-act="toggle-att">${S.ui.showAllAtt ? "Show fewer" : `Show all ${items.length}`}</button>` : ""}`
    : emptyBox("No operational exceptions in this sample.");
  return card("Attention queue", body, { sub: "Evidence-backed exceptions only: stalled runs, missing reports, completed runs with no output, failed evaluations, projects not advancing, stale sources." });
}

/* ------------------------------------------------------------- project table */
const PROJ_COLS = [["Project", "w-proj"], ["Objective", "w-obj"], ["Latest meaningful update", "w-upd"], ["Latest deliverable / report", "w-del"],
  ["Evaluation state", "w-eval"], ["Blocker / next public-safe status", "w-blk"], ["Last meaningful progress", "w-prog"]];
function projectRow(p) {
  const upd = p.latest_update, ev = p.evaluation || {}, cr = ev.court_ref;
  const wsNote = p.workstream && p.workstream !== p.name ? `Workstream: ${esc(p.workstream)} \u00b7 ` : "";
  const standby = p.kind !== "active";
  const objCell = standby ? `<span class="muted">No assignment \u2014 standby</span>` : `<div class="clamp3">${txt(p.objective)}</div>`;
  const updCell = upd ? `<span class="tagline">${esc(TASK_LABEL[upd.state] || "Task")}</span><div class="clamp3">${txt(upd.text)}</div><div class="cell-sub">${agoEl(upd.at)}</div>`
    : `<span class="muted">No task activity recorded</span>`;
  const delCell = p.deliverable
    ? `<strong class="clamp3">${txt(p.deliverable.title)}</strong><div class="cell-sub">${esc(p.deliverable.kind === "report" ? "Report" : p.deliverable.kind)} \u00b7 ${agoEl(p.deliverable.at)}</div>`
    : `<span class="muted">None recorded</span><div class="cell-sub">${p.deliverable_state === "not_produced" ? "No usable report received" : "No report or artifact linked"}</div>`;
  const evalCell = dimPill(EVAL, ev.state || "not_evaluated") + (cr ? `<div class="cell-sub">Court ruling referenced: ${lnk(courtHref(cr.docket), cr.docket, "mono")} \u00b7 ${cr.disposition ? esc(DISPO[cr.disposition][1]) : "no final disposition"}</div>` : "");
  const blk = (p.blockers || []).length
    ? p.blockers.map(b => b.kind === "waiting_on_pi" ? `<div><span class="tag tag-pi">Waiting on PI</span></div>` : `<div class="blk blk-${esc(b.kind)}">${esc(b.text)}</div>`).join("")
    : `<span class="muted">None recorded</span>`;
  return `<tr class="row" data-href="${projHref(p.id)}">
    <td><a class="proj-name" href="${projHref(p.id)}">${esc(p.name)}</a><div class="cell-sub">${wsNote}${p.open_tasks} open task${p.open_tasks === 1 ? "" : "s"}</div></td>
    <td>${objCell}</td><td>${updCell}</td><td>${delCell}</td><td>${evalCell}</td><td>${blk}</td>
    <td>${p.last_progress_at ? timeCell(p.last_progress_at) : `<span class="muted">No task ended or report received</span>`}</td></tr>`;
}
function projectTable(list) {
  if (!list.length) return emptyBox("No projects recorded in this sample.");
  return `<div class="table-wrap"><table class="t t-proj"><thead><tr>${PROJ_COLS.map(c => `<th class="${c[1]}">${c[0]}</th>`).join("")}</tr></thead><tbody>${list.map(projectRow).join("")}</tbody></table></div>`;
}
function projectsCard() {
  const act = S.M.projects.filter(p => p.kind === "active"), sb = S.M.projects.length - act.length;
  return card("Project progress", projectTable(act) + (sb ? `<p class="note">${sb} standby project${sb > 1 ? "s" : ""} with no current assignment \u2014 ${lnk("#/projects", "see Projects")}.</p>` : ""),
    { cls: "card-hero", sub: "Sorted by most recent meaningful progress (a task ended or a report received) \u2014 never by agent count, event count or tokens. A task ending is not a deliverable." });
}

/* ---------------------------------------------------------------- active work */
const isActive = a => a.stalled || a.agent_state !== "idle";
function activeWorkCard() {
  const M = S.M, act = M.agents.filter(isActive), idle = M.agents.filter(a => !isActive(a));
  const rows = act.map(a => {
    const lastRun = M.runs.find(r => r.kind === "driver_task" && r.agent === a.display);
    const st = a.stalled ? stalledPill() : dimPill(AGENT_ST, a.agent_state);
    return `<tr class="row" data-href="${agentHref(a.id)}">
      <td><a class="proj-name sm" href="${agentHref(a.id)}">${esc(a.display)}</a><div class="cell-sub">${esc(KIND_LABEL[a.kind] || a.kind)}</div></td>
      <td><div class="clamp2">${a.gist ? txt(a.gist) : `<span class="muted">${esc(a.role || NR)}</span>`}</div></td>
      <td>${a.last_activity_at ? timeCell(a.last_activity_at) : `<span class="muted">no activity recorded</span>`}</td>
      <td>${a.project_id && projName(a.project_id) ? lnk(projHref(a.project_id), projName(a.project_id)) : `<span class="muted">\u2014</span>`}</td>
      <td>${st}${a.waiting_on_pi ? ` <span class="tag tag-pi">Waiting on PI</span>` : ""}${a.stalled ? "" : freshTag(a.freshness) ? `<div class="cell-sub">${freshTag(a.freshness)}</div>` : ""}</td>
      <td>${lastRun ? lnk(runHref(lastRun.id), "Latest run \u203a") : a.kind === "default" ? lnk("#/runs", "Runs \u203a") : `<span class="muted">\u2014</span>`}</td></tr>`;
  }).join("");
  const standby = idle.length ? `<tr class="standby-row"><td colspan="6"><strong>Standby (${idle.length})</strong> <span class="muted">\u2014 idle, no open work: ${idle.map(a => esc(a.display)).join(", ")}</span></td></tr>` : "";
  const body = (rows || standby) ? `<div class="table-wrap"><table class="t t-act"><thead><tr><th class="w-a1">Agent / workstream</th><th class="w-a2">What it is doing</th><th class="w-a3">Last event</th><th class="w-a4">Project</th><th class="w-a5">State</th><th class="w-a6">Run</th></tr></thead><tbody>${rows}${standby}</tbody></table></div>
    <p class="note"><strong>Stalled</strong> is derived: open or expected work and no activity event for over ${span(M.th.stalled)} (and not waiting on PI). <strong>Stale</strong> is data age. A row can be stale without being stalled; it never shows both as pills.</p>`
    : emptyBox("No agents recorded in this sample.");
  return card("Active work", body);
}

/* --------------------------------------------------------------- deliverables */
function deliverableItem(d) {
  const pn = d.project_id && projName(d.project_id);
  return `<li class="deliv"><div class="deliv-title">${txt(d.title)}</div><div class="deliv-meta">
    <span class="tagline">${esc(d.kind === "report" ? "Report" : d.kind || "Artifact")}</span>${pn ? lnk(projHref(d.project_id), pn) : ""}
    <span>${d.at ? `${esc(stamp(d.at))} (${agoEl(d.at)})` : NR}</span>
    ${d.run_id ? lnk(runHref(d.run_id), "Source run \u203a") : `<span class="muted">source run not recorded</span>`}
    ${labeled("Artifact", dimPill(ARTIFACT, d.artifact_state || "unknown"))}${labeled("Evaluation", dimPill(EVAL, d.evaluation?.state || "not_evaluated"))}</div></li>`;
}
function deliverablesBody(list) {
  return list.length ? `<ul class="deliv-list">${list.map(deliverableItem).join("")}</ul>`
    : `${emptyBox("No deliverables recorded in this period.")}<p class="note">A run or task ending is not a deliverable. Only reports with a received summary are listed, each linked to its source run.</p>`;
}
const deliverablesCard = () => card("Recent deliverables", deliverablesBody(S.M.deliverables.slice(0, 5)));

/* ------------------------------------------------------------ summary + events */
function fleetCounts() {
  const c = { running: 0, waiting: 0, idle: 0, stalled: 0, missing: 0, unknown: 0 };
  S.M.agents.forEach(a => { if (a.stalled) c.stalled++; else c[a.agent_state]++; if (a.report.state === "missing") c.missing++; });
  c.stale = freshNow().sources.filter(s => s.state === "stale" || s.failed).length;
  return c;
}
function summaryStrip() {
  const c = fleetCounts();
  const it = [["Running", c.running, "running"], ["Waiting", c.waiting, "waiting"], ["Idle", c.idle, "idle"], ["Stalled", c.stalled, "stalled"], ["Missing report", c.missing, "missing"], ["Stale sources", c.stale, null]];
  return `<div class="strip" role="group" aria-label="Fleet summary"><span class="strip-h">Fleet summary <span class="muted">(secondary context)</span></span>${it.map(([l, n, f]) =>
    (f ? `<a class="strip-i" href="#/agents" data-agent-filter="${f}">` : `<span class="strip-i">`) + `<b class="num">${n}</b> ${esc(l)}` + (f ? `</a>` : `</span>`)).join("")}</div>`;
}
function eventRow(f) {
  const m = TASKST[f.state] || ["idle", f.state];
  return `<li class="ev"><span class="mono ev-t">${esc(clock(f.at))}</span><span class="ev-who">${esc(f.target)}</span>${PILL(m[0], m[1])}<span class="ev-g clamp2">${txt(f.gist)}</span>
    ${f.run_id ? lnk(runHref(f.run_id), "Run \u203a", "ev-l") : `<span></span>`}</li>`;
}
function eventsCard() {
  const meaningful = S.M.disp.filter(f => f.meaningful), hidden = S.M.disp.length - meaningful.length;
  const body = (meaningful.length ? `<ul class="ev-list">${meaningful.slice(0, 8).map(eventRow).join("")}</ul>` : emptyBox("No meaningful events in the retained feed."))
    + `<p class="note">${hidden ? `${hidden} repeated idle heartbeat${hidden > 1 ? "s" : ""} not shown. ` : ""}${lnk("#/activity", "Full event ledger on Activity \u203a")}</p>`;
  return card("Recent meaningful events", body, { sub: "Task state changes and outcomes. Repeated \u201creported idle\u201d heartbeats are grouped on Activity." });
}

function renderOverview() {
  return [attentionCard(), projectsCard(), activeWorkCard(), deliverablesCard(), summaryStrip(), eventsCard()].join("");
}

/* ---------------------------------------------------------------- shared widgets */
const kv = pairs => `<dl class="kv">${pairs.filter(Boolean).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
const subtabs = (opts, cur, key) => `<div class="subtabs" role="tablist">${opts.map(([k, l]) =>
  `<button class="subtab${k === cur ? " is-on" : ""}" role="tab" aria-selected="${k === cur}" data-subtab="${key}:${k}">${esc(l)}</button>`).join("")}</div>`;
const yn = (v, yes = "Yes", no = "No") => v == null ? `<span class="muted">${NR}</span>` : `<span class="yn ${v ? "yn-yes" : "yn-no"}">${v ? yes : no}</span>`;
const selectHtml = (path, opts, cur, label) => `<label class="sel"><span>${esc(label)}</span><select data-filter="${path}">${opts.map(([v, l]) => `<option value="${v}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`;
const searchHtml = (id, val, ph) => `<input class="search" id="${id}" type="search" value="${esc(val)}" placeholder="${esc(ph)}" autocomplete="off" aria-label="${esc(ph)}">`;

/* -------------------------------------------------------------------- Projects */
function renderProjects() {
  const M = S.M, sub = S.ui.projSub;
  const tabs = subtabs([["progress", "Progress"], ["deliverables", "Deliverables"]], sub, "projSub");
  if (sub === "deliverables") return tabs + card("Deliverables", deliverablesBody(M.deliverables), { sub: "Reports with a received summary, each linked to its source run. Evaluation is shown separately from production." });
  const act = M.projects.filter(p => p.kind === "active"), sb = M.projects.filter(p => p.kind !== "active");
  const sbRows = sb.map(p => `<tr class="row" data-href="${projHref(p.id)}"><td><a class="proj-name sm" href="${projHref(p.id)}">${esc(p.name)}</a></td>
    <td>${p.stalled ? stalledPill() : dimPill(AGENT_ST, p.agent_state)}</td><td>${p.last_event_at ? timeCell(p.last_event_at) : `<span class="muted">no activity recorded</span>`}</td>
    <td><span class="muted">No current assignment; no deliverable or evaluation recorded.</span></td></tr>`).join("");
  return tabs + card("Active projects", projectTable(act), { cls: "card-hero", sub: "Projects with driver-assigned work, by most recent meaningful progress." })
    + card(`Standby projects (${sb.length})`, sb.length ? `<div class="table-wrap"><table class="t t-sb"><thead><tr><th class="w-s1">Project</th><th class="w-s2">Agent state</th><th class="w-s3">Last activity</th><th class="w-s4">Note</th></tr></thead><tbody>${sbRows}</tbody></table></div>` : emptyBox("No standby projects."));
}
function projectDetailHtml(p) {
  const M = S.M, ev = p.evaluation || {}, cr = ev.court_ref, upd = p.latest_update;
  const runs = M.runs.filter(r => r.project_id === p.id || (r.kind === "driver_task" && r.agent === p.workstream)).slice(0, 12);
  const a = M.agentById[p.agent_id];
  return `<h3 class="d-h">${esc(p.name)}</h3><p class="d-sub">${p.kind === "active" ? "Project with driver-assigned work" : "Standby project \u2014 no current assignment"}</p>`
    + kv([["Objective", p.objective ? `<div class="prose">${txt(p.objective)}</div>` : `<span class="muted">${NR}</span>`],
      ["Latest update", upd ? `<span class="tagline">${esc(TASK_LABEL[upd.state] || "Task")}</span><div class="prose">${txt(upd.text)}</div><div class="cell-sub">${esc(stamp(upd.at))} (${agoEl(upd.at)})${upd.run_id ? " \u00b7 " + lnk(runHref(upd.run_id), "Source run \u203a") : ""}</div>` : `<span class="muted">No task activity recorded</span>`],
      ["Deliverable", p.deliverable ? `<div class="prose"><strong>${txt(p.deliverable.title)}</strong></div><div class="cell-sub">Report \u00b7 ${esc(stamp(p.deliverable.at))}</div>` : `<span class="muted">None recorded</span>`],
      ["Artifact state", dimPill(ARTIFACT, p.deliverable_state || "unknown")],
      ["Evaluation", dimPill(EVAL, ev.state || "not_evaluated") + (cr ? `<div class="cell-sub">Court ruling referenced in task text: ${lnk(courtHref(cr.docket), cr.docket, "mono")} \u00b7 ${cr.disposition ? esc(DISPO[cr.disposition][1]) : "no final disposition"}. This is not an evaluation of a deliverable.</div>` : `<div class="cell-sub">No evaluation record is linked to this project's output.</div>`)],
      ["Report state", dimPill(REPORT, p.report_state || "unknown")],
      ["Blocker / status", (p.blockers || []).length ? p.blockers.map(b => b.kind === "waiting_on_pi" ? `<div><span class="tag tag-pi">Waiting on PI</span></div>` : `<div>${esc(b.text)}</div>`).join("") : `<span class="muted">None recorded</span>`],
      ["Last meaningful progress", p.last_progress_at ? `${esc(stamp(p.last_progress_at))} (${agoEl(p.last_progress_at)})` : `<span class="muted">No task ended or report received</span>`],
      ["Workstream agent", a ? lnk(agentHref(a.id), a.display) + ` ${p.stalled ? stalledPill() : dimPill(AGENT_ST, p.agent_state)}` : `<span class="muted">${NR}</span>`]])
    + `<h4 class="d-h2">Runs for this project</h4>` + (runs.length ? `<ul class="mini-list">${runs.map(r => `<li>${lnk(runHref(r.id), r.name, "mono")} <span class="muted">${agoEl(r.last_event_at)}</span> ${dimPill(OUTCOME, r.outcome)} ${dimPill(ARTIFACT, r.artifact.state)}</li>`).join("")}</ul>` : `<p class="muted">No runs recorded.</p>`);
}

/* ------------------------------------------------------------------------ Runs */
function filteredRuns() {
  const q = S.ui.q.runs.trim().toLowerCase(), f = S.ui.runs;
  return S.M.runs.filter(r => (f.kind === "all" || r.kind === f.kind) && (f.tel === "all" || !r.telemetry.complete) && (f.rep === "all" || r.report.state === f.rep)
    && (!q || [r.name, r.agent, r.summary, r.id, projName(r.project_id)].join(" ").toLowerCase().includes(q)));
}
function reportCompletenessCard() {
  const M = S.M, kids = M.agents.filter(a => a.kind === "child" || a.report.state !== "not_required"), idle = M.agents.filter(a => !kids.includes(a));
  const rows = kids.map(a => {
    const p = a.project_id && M.projById[a.project_id], r = a.report;
    const exp = r.state !== "not_required";
    const reading = r.state === "missing" ? `<strong class="blk">Assigned work, no usable report returned</strong>` : r.state === "received" ? "Report received" : r.state === "expected" ? "Awaiting report" : "No work assigned";
    return `<tr><td><a class="proj-name sm" href="${agentHref(a.id)}">${esc(a.display)}</a></td>
      <td>${a.open_tasks ? `${a.open_tasks} open task${a.open_tasks > 1 ? "s" : ""}` : `<span class="muted">none</span>`}</td>
      <td>${yn(exp)}</td><td>${r.state === "received" ? yn(true) : r.state === "missing" ? yn(false, "", "No \u2014 missing") : r.state === "expected" ? `<span class="muted">Not yet</span>` : `<span class="muted">n/a</span>`}</td>
      <td>${r.at ? timeCell(r.at) : `<span class="muted">${NR}</span>`}</td><td>${exp ? yn(r.summary_present) : `<span class="muted">n/a</span>`}</td>
      <td>${exp ? yn(!!(p && p.deliverable)) : `<span class="muted">n/a</span>`}</td><td>${exp ? yn(!!(p && p.evaluation && p.evaluation.state !== "not_evaluated")) : `<span class="muted">n/a</span>`}</td><td>${reading}</td></tr>`;
  }).join("");
  const body = kids.length ? `<div class="table-wrap"><table class="t t-rep"><thead><tr><th class="w-r1">Workstream</th><th class="w-r2">Assigned work</th><th class="w-r3">Report expected?</th><th class="w-r4">Report received?</th><th class="w-r5">Report timestamp</th><th class="w-r6">Summary present?</th><th class="w-r7">Deliverable linked?</th><th class="w-r8">Evaluation attached?</th><th class="w-r9">Reading</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : emptyBox("No workstreams with assigned work in this sample.");
  return card("Report completeness", body, { sub: `Distinguishes an agent with no work from an agent that was assigned work and never returned a usable report. ${idle.length} other agent${idle.length === 1 ? " has" : "s have"} no report expected and ${idle.length === 1 ? "is" : "are"} not listed.` });
}
function runRow(r) {
  const incompleteShot = r.kind === "one_shot" && r.outcome === "completed" && !r.telemetry.complete;
  const outcome = incompleteShot ? PILL("wait", "Completed", "Execution ended. Model, tokens and output are not recorded, so this is not evidence of useful work.") + `<div class="cell-sub warn">ended \u2014 no output recorded</div>`
    : dimPill(OUTCOME, r.outcome) + (r.stalled ? `<div class="cell-sub warn">stalled (derived)</div>` : r.in_progress ? `<div class="cell-sub">run still open</div>` : "");
  const t = r.telemetry, miss = t.missing || [];
  const tel = t.complete ? `<span class="yn yn-yes">Complete</span>` : r.kind === "one_shot"
    ? `<span class="warn">Incomplete</span><div class="cell-sub">${miss.filter(m => m !== "duration").length ? esc(miss.filter(m => m !== "duration").join(", ")) + " not recorded" : ""}${miss.includes("duration") ? "<br>duration unavailable" : ""}</div>`
    : `<span class="muted">Not recorded for task runs</span>`;
  const rp = r.report;
  return `<tr class="row" data-href="${runHref(r.id)}">
    <td><a class="run-name" href="${runHref(r.id)}">${esc(r.name)}</a><div class="cell-sub clamp2">${txt(r.summary)}</div></td>
    <td>${esc(r.agent)}<div class="cell-sub">${r.kind === "one_shot" ? "One-shot run" : "Driver task"}${r.project_id && projName(r.project_id) ? " \u00b7 " + esc(projName(r.project_id)) : ""}</div></td>
    <td>${r.last_event_at ? timeCell(r.last_event_at) : `<span class="muted">${NR}</span>`}</td>
    <td>${esc(durTxt(r.duration_s))}</td><td>${outcome}</td>
    <td>${dimPill(REPORT, rp.state)}${rp.at ? `<div class="cell-sub">${agoEl(rp.at)}${rp.summary_present === false ? " \u00b7 no summary" : ""}</div>` : ""}</td>
    <td>${dimPill(ARTIFACT, r.artifact.state)}</td><td>${dimPill(EVAL, r.evaluation.state)}</td><td>${tel}</td></tr>`;
}
function renderRuns() {
  const sub = S.ui.runsSub, f = S.ui.runs;
  const tabs = subtabs([["ledger", "Ledger"], ["deliverables", "Deliverables"]], sub, "runsSub");
  if (sub === "deliverables") return tabs + card("Deliverables", deliverablesBody(S.M.deliverables), { sub: "Evidence of output, linked back to the run that produced it." });
  const list = filteredRuns();
  const bar = `<div class="filterbar">${searchHtml("q-runs", S.ui.q.runs, "Search runs, agents, projects\u2026")}
    ${selectHtml("runs.kind", [["all", "All"], ["one_shot", "One-shot runs"], ["driver_task", "Driver tasks"]], f.kind, "Kind")}
    ${selectHtml("runs.rep", [["all", "All"], ["missing", "Missing"], ["received", "Received"], ["expected", "Expected"], ["unknown", "Unknown"], ["not_required", "Not required"]], f.rep, "Report")}
    ${selectHtml("runs.tel", [["all", "All"], ["incomplete", "Incomplete only"]], f.tel, "Telemetry")}
    <span class="count">${list.length} of ${S.M.runs.length} runs</span></div>`;
  const table = list.length ? `<div class="table-wrap"><table class="t t-runs"><thead><tr><th class="w-u1">Run</th><th class="w-u2">Agent</th><th class="w-u3">Last event</th><th class="w-u4">Duration</th><th class="w-u5">Run outcome</th><th class="w-u6">Report</th><th class="w-u7">Artifact</th><th class="w-u8">Evaluation</th><th class="w-u9">Telemetry</th></tr></thead><tbody>${list.map(runRow).join("")}</tbody></table></div>`
    : emptyBox(S.M.runs.length ? "No runs match these filters." : "No runs recorded in this sample.");
  return tabs + reportCompletenessCard() + card("Run ledger", bar + table, { sub: "Each column is a separate dimension. Completed means execution ended \u2014 it is not proof of useful output." });
}
function runDetailHtml(r) {
  const M = S.M, a = M.agents.find(x => x.display === r.agent), t = r.telemetry, rp = r.report;
  const tokensKnown = t.tokens_in != null || t.tokens_out != null, tokenSum = (t.tokens_in || 0) + (t.tokens_out || 0);
  const dim = (label, pill, basis) => `<div class="dim"><div class="dim-l">${esc(label)}</div>${pill}<div class="dim-b">${basis}</div></div>`;
  const grid = `<div class="dims">
    ${dim("Agent state", r.agent_state ? dimPill(AGENT_ST, r.agent_state) : `<span class="muted">Not tracked per ended run</span>`, a ? `Current: ${lnk(agentHref(a.id), a.display)} is ${esc((a.stalled ? "stalled" : AGENT_ST[a.agent_state][1]).toLowerCase())}.` : "")}
    ${dim("Run outcome", dimPill(OUTCOME, r.outcome), r.outcome === "completed" ? "Execution ended. This says nothing about output quality." : r.in_progress ? "Run is still open at sampling time." : r.stalled ? "Stalled (derived): no activity past the threshold." : "Outcome not recorded.")}
    ${dim("Report state", dimPill(REPORT, rp.state), rp.at ? `Record ${esc(stamp(rp.at))}${rp.summary_present === false ? "; no summary text" : ""}.` : "No report record linked to this run.")}
    ${dim("Artifact state", dimPill(ARTIFACT, r.artifact.state), r.artifact.state === "produced" ? "A report with a summary was received." : r.artifact.state === "not_produced" ? "Expected report was not received." : "No artifact record linked.")}
    ${dim("Evaluation", dimPill(EVAL, r.evaluation.state), "No evaluation record is linked to this run.")}
    ${dim("Freshness", dimPill(FRESH, r.freshness), r.last_event_at ? `Last event ${agoEl(r.last_event_at)}.` : "No event time recorded.")}</div>`;
  const tl = [];
  if (r.started_at) tl.push([r.started_at, "Started", ""]);
  if (r.last_event_at) tl.push([r.last_event_at, r.in_progress ? "Last activity" : r.outcome === "completed" ? "Ended / last record" : "Last record", r.summary || ""]);
  if (rp.at) tl.push([rp.at, `Report record: ${REPORT[rp.state]?.[1] ?? rp.state}`, rp.summary_present === false ? "no summary text" : ""]);
  if (M.fleetAt) tl.push([M.fleetAt, "Sample taken", "Anything after this moment is not shown."]);
  tl.sort((x, y) => x[0] - y[0]);
  const lineage = [["Default Agent", agentHref("default")]];
  if (r.parent_id === "driver") lineage.push(["Fleet Driver", agentHref("driver")]);
  if (a && a.id !== "default" && a.id !== "driver") lineage.push([a.display, agentHref(a.id)]);
  return `<h3 class="d-h mono">${esc(r.name)}</h3><p class="d-sub">${r.kind === "one_shot" ? "One-shot delegated run" : "Driver-assigned task run"} \u00b7 ${esc(r.agent)}</p>
    <h4 class="d-h2">Verdicts \u2014 six separate dimensions</h4>${grid}
    <h4 class="d-h2">Telemetry</h4>${kv([["Model", t.model ? esc(t.model) : `<span class="muted">${NR}</span>`],
      ["Tokens", tokensKnown && tokenSum > 0 ? `${(t.tokens_in ?? 0).toLocaleString()} in \u00b7 ${(t.tokens_out ?? 0).toLocaleString()} out` : `<span class="muted">${NR}</span>`],
      ["Duration", `<span class="${r.duration_s ? "" : "muted"}">${esc(durTxt(r.duration_s))}</span>`], ["Started", r.started_at ? esc(stamp(r.started_at)) : `<span class="muted">${NR}</span>`],
      ["Attempts", r.attempts ? esc(r.attempts) : `<span class="muted">${NR}</span>`],
      ["Completeness", t.complete ? "Complete" : `<span class="warn">Incomplete</span> \u2014       ${esc((t.missing || []).join(", ") || NR)} not recorded`]])}
          <h4 class="d-h2">Summary</h4><div class="prose">${txt(r.summary)}</div>`
    + `<h4 class="d-h2">Timeline</h4><ol class="timeline">${tl.map(([at, h, d]) => `<li><span class="mono tl-t">${esc(stamp(at))}</span><div><strong>${esc(h)}</strong>${d ? `<div class="muted">${txt(d)}</div>` : ""}</div></li>`).join("")}</ol>`
    + `<h4 class="d-h2">Delegation</h4><ol class="lineage">${lineage.map(([n, h]) => `<li>${lnk(h, n)}</li>`).join("")}<li><strong class="mono">${esc(r.name)}</strong></li></ol>`
    + (r.project_id && projName(r.project_id) ? `<p class="d-foot">Project: ${lnk(projHref(r.project_id), projName(r.project_id))}</p>` : "");
}

/* ---------------------------------------------------------------------- Agents */
function agentStKey(a) { return a.stalled ? "stalled" : a.agent_state; }
function filteredAgents() {
  const q = S.ui.q.agents.trim().toLowerCase(), f = S.ui.agents.st;
  return S.M.agents.filter(a => (f === "all" || (f === "missing" ? a.report.state === "missing" : agentStKey(a) === f))
    && (!q || [a.display, a.role, a.gist, a.kind, projName(a.project_id)].join(" ").toLowerCase().includes(q)));
}
const agentStateCell = a => (a.stalled ? stalledPill() : dimPill(AGENT_ST, a.agent_state)) + (a.waiting_on_pi ? ` <span class="tag tag-pi">Waiting on PI</span>` : "");
function agentRow(a) {
  const par = a.parent && S.M.agentById[a.parent];
  return `<tr class="row" data-href="${agentHref(a.id)}">
    <td><a class="proj-name sm" href="${agentHref(a.id)}">${esc(a.display)}</a><div class="cell-sub clamp2">${esc(a.role || "")}</div></td>
    <td>${esc(KIND_LABEL[a.kind] || a.kind)}</td>
    <td>${a.project_id && projName(a.project_id) ? lnk(projHref(a.project_id), projName(a.project_id)) : `<span class="muted">\u2014</span>`}</td>
    <td>${agentStateCell(a)}</td>
    <td>${a.report.state === "not_required" ? `<span class="muted">Not required</span>` : dimPill(REPORT, a.report.state)}</td>
    <td><span class="fresh fresh-${a.freshness}">${FRESH[a.freshness][1]}</span>${a.last_activity_at ? `<div class="cell-sub">${agoEl(a.last_activity_at)}</div>` : `<div class="cell-sub">no activity recorded</div>`}</td>
    <td>${par ? lnk(agentHref(par.id), par.display) : `<span class="muted">root</span>`}</td>
    <td><div class="clamp2">${a.gist ? txt(a.gist) : `<span class="muted">${a.agent_state === "idle" ? "idle" : NR}</span>`}</div></td></tr>`;
}
function treeNode(a) {
  const M = S.M, kids = M.agents.filter(x => x.parent === a.id);
  const sub = a.id === "default" ? "" : "";
  let inner = "";
  if (a.id === "default") {
    const std = kids.filter(k => k.kind === "standby"), other = kids.filter(k => k.kind !== "standby");
    const cb = S.raw.fleet?.court_branch;
    const shots = M.runs.filter(r => r.kind === "one_shot");
    inner = other.map(treeNode).join("")
      + (cb ? `<li class="tn"><a class="tn-card" href="#/court"><span class="tn-name">Court</span> ${PILL(cb.status === "RUNNING" ? "run" : "idle", cb.status === "RUNNING" ? "Running" : "Idle")}<span class="tn-sub">Evaluation branch${cb.case_id ? " \u00b7 latest docket " + esc(cb.case_id) : ""}</span></a></li>` : "")
      + (shots.length ? `<li class="tn"><details><summary>One-shot runs (${shots.length})</summary><ul class="dtree">${shots.map(r => `<li class="tn"><a class="tn-card" href="${runHref(r.id)}"><span class="tn-name mono">${esc(r.name)}</span> ${dimPill(OUTCOME, r.outcome)}<span class="tn-sub">${txt(r.summary)}</span></a></li>`).join("")}</ul></details></li>` : "")
      + (std.length ? `<li class="tn"><details${std.some(isActive) ? " open" : ""}><summary>Standby project agents (${std.length})</summary><ul class="dtree">${std.map(treeNode).join("")}</ul></details></li>` : "");
  } else inner = kids.map(treeNode).join("");
  return `<li class="tn"><a class="tn-card" href="${agentHref(a.id)}"><span class="tn-name">${esc(a.display)}</span> ${a.stalled ? stalledPill() : dimPill(AGENT_ST, a.agent_state)}${a.waiting_on_pi ? ` <span class="tag tag-pi">Waiting on PI</span>` : ""}<span class="tn-sub clamp2">${esc(a.gist || a.role || "")}</span></a>${inner ? `<ul class="dtree">${inner}</ul>` : ""}</li>`;
}
function treeView() {
  const roots = S.M.agents.filter(a => a.parent == null);
  return card("Delegation tree", roots.length ? `<ul class="dtree dtree-root">${roots.map(treeNode).join("")}</ul>` : emptyBox("No agents recorded."),
    { sub: "Who delegates to whom. A nested outline with connector lines: it cannot cross itself or overflow, so it stays readable at any size. Lineage context only \u2014 it says nothing about what was accomplished." });
}
function renderAgents() {
  const M = S.M, v = S.ui.agentView, c = fleetCounts();
  const tabs = subtabs([["list", "Roster"], ["tree", "Delegation tree (optional)"]], v, "agentView");
  if (v === "tree") return tabs + treeView();
  const chips = [["all", "All", M.agents.length], ["running", "Running", c.running], ["waiting", "Waiting", c.waiting], ["idle", "Idle", c.idle], ["stalled", "Stalled", c.stalled], ["missing", "Missing report", c.missing]];
  const list = filteredAgents();
  const bar = `<div class="filterbar">${searchHtml("q-agents", S.ui.q.agents, "Search agents\u2026")}<div class="chips">${chips.map(([k, l, n]) =>
    `<button class="chip${S.ui.agents.st === k ? " is-on" : ""}" data-agent-filter="${k}">${esc(l)} <b class="num">${n}</b></button>`).join("")}</div></div>`;
  const table = list.length ? `<div class="table-wrap"><table class="t t-agents"><thead><tr><th class="w-g1">Agent</th><th class="w-g2">Kind</th><th class="w-g3">Project</th><th class="w-g4">Agent state</th><th class="w-g5">Report</th><th class="w-g6">Freshness</th><th class="w-g7">Parent</th><th class="w-g8">What it is doing</th></tr></thead><tbody>${list.map(agentRow).join("")}</tbody></table></div>`
    : emptyBox("No agents match this filter.");
  return tabs + card("Agent roster", bar + table, { sub: "Agent state, report state and freshness are separate columns. Stalled is derived (see rule below the Overview\u2019s active work list) and replaces the state pill rather than adding a second one." });
}
function agentDetailHtml(a) {
  const M = S.M, par = a.parent && M.agentById[a.parent], kids = M.agents.filter(x => x.parent === a.id);
  const evs = M.disp.filter(f => f.target === a.display && f.meaningful).slice(0, 5);
  const shots = a.id === "default" ? M.runs.filter(r => r.kind === "one_shot") : [];
  return `<h3 class="d-h">${esc(a.display)}</h3><p class="d-sub">${esc(KIND_LABEL[a.kind] || a.kind)} \u00b7 ${esc(a.role || "")}</p>`
    + kv([["Agent state", agentStateCell(a)], ["Freshness", `<span class="fresh fresh-${a.freshness}">${FRESH[a.freshness][1]}</span> \u00b7 ${a.last_activity_at ? `last activity ${esc(stamp(a.last_activity_at))} (${agoEl(a.last_activity_at)})` : "no activity recorded"}`],
      a.stalled ? ["Stalled rule", `Derived, not reported: open or expected work and no activity event for over ${span(M.th.stalled)}, not waiting on PI. Last event was ${span(a.last_activity_age_s)} before sampling.`] : null,
      ["Report state", a.report.state === "not_required" ? `<span class="muted">Not required</span>` : dimPill(REPORT, a.report.state) + (a.report.at ? `<div class="cell-sub">Record ${esc(stamp(a.report.at))}${a.report.summary_present === false ? " \u00b7 no summary text" : ""}</div>` : "")],
      ["Project", a.project_id && projName(a.project_id) ? lnk(projHref(a.project_id), projName(a.project_id)) : `<span class="muted">\u2014</span>`],
      a.kind === "child" ? ["Open tasks", String(a.open_tasks)] : null, a.calls != null ? ["Tool calls (session)", String(a.calls)] : null,
      a.children_supervised != null ? ["Children supervised", String(a.children_supervised)] : null,
      ["Current work", `<div class="prose">${a.gist ? txt(a.gist) : `<span class="muted">${NR}</span>`}</div>`]])
    + `<h4 class="d-h2">Delegation</h4>` + kv([["Parent", par ? lnk(agentHref(par.id), par.display) : `<span class="muted">root</span>`],
      ["Children", kids.length ? kids.map(k => lnk(agentHref(k.id), k.display)).join(", ") : `<span class="muted">none</span>`],
      shots.length ? ["One-shot runs", `${shots.length} \u2014 ${lnk("#/runs", "see Runs")}`] : null])
    + `<p class="d-foot">${lnk("#/agents", "Open full delegation tree", "")} <span class="muted">(Agents \u203a Delegation tree)</span></p>`
    + `<h4 class="d-h2">Recent delegation events</h4>` + (evs.length ? `<ul class="mini-list">${evs.map(f => `<li><span class="mono">${esc(clock(f.at))}</span> ${PILL(...TASKST[f.state] || ["idle", f.state])} <span class="clamp2">${txt(f.gist)}</span></li>`).join("")}</ul>` : `<p class="muted">No task events recorded.</p>`);
}

/* --------------------------------------------------------------------- Activity */
function activityChart() {
  const M = S.M, end = M.fleetAt ?? nowS(), N = 12, endHour = Math.floor(end / 3600) * 3600;
  const bins = Array.from({ length: N }, (_, i) => ({ start: endHour - (N - 1 - i) * 3600, task: 0, hb: 0 }));
  M.disp.forEach(f => { const b = bins.find(x => f.at >= x.start && f.at < x.start + 3600); if (b) f.kind === "heartbeat" ? b.hb++ : b.task++; });
  const total = bins.reduce((s, b) => s + b.task + b.hb, 0);
  const title = `<div class="card-h"><h2>Dispatch events per hour</h2><p class="sub">Events in the retained dispatch feed (latest \u2264 60), per clock hour, for the 12 hours ending at the sample. This is event volume \u2014 not agent concurrency, and not progress.</p></div>`;
  if (!total) return `<section class="card">${title}${emptyBox("No dispatch events in the 12 hours before this sample.")}</section>`;
  const max = Math.max(...bins.map(b => b.task + b.hb)), top = max <= 4 ? 4 : Math.ceil(max / 4) * 4;
  const W = 720, H = 230, L = 44, R = 10, T = 10, B = 40, pw = W - L - R, ph = H - T - B, bw = pw / N;
  const y = v => T + ph - (v / top) * ph;
  let g = "";
  for (let i = 0; i <= 4; i++) { const v = top * i / 4; g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${v}</text>`; }
  bins.forEach((b, i) => {
    const x = L + i * bw + bw * 0.18, w = bw * 0.64;
    g += `<g><title>${esc(clock(b.start))}: ${b.task} task event${b.task === 1 ? "" : "s"}, ${b.hb} idle heartbeat${b.hb === 1 ? "" : "s"}</title>`
      + (b.task ? `<rect x="${x}" y="${y(b.task)}" width="${w}" height="${y(0) - y(b.task)}" class="bar-task"/>` : "")
      + (b.hb ? `<rect x="${x}" y="${y(b.task + b.hb)}" width="${w}" height="${y(b.task) - y(b.task + b.hb)}" class="bar-hb"/>` : "") + `</g>`;
    if (i % 2 === (N - 1) % 2) g += `<text x="${x + w / 2}" y="${H - 22}" class="ax" text-anchor="middle">${esc(clock(b.start))}</text>`;
  });
  g += `<text x="${L + pw / 2}" y="${H - 4}" class="ax-t" text-anchor="middle">Hour starting (${esc(tzName())})</text><text transform="translate(11 ${T + ph / 2}) rotate(-90)" class="ax-t" text-anchor="middle">Events (count)</text>`;
  const oldest = M.disp.length ? M.disp[M.disp.length - 1].at : null;
  return `<section class="card">${title}<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Dispatch events per hour, ${total} events in the last 12 hours">${g}</svg>
    <div class="legend"><span><i class="sw sw-task"></i>Task events</span><span><i class="sw sw-hb"></i>Idle heartbeats</span></div>
    ${oldest && oldest > bins[0].start ? `<p class="note">The retained feed starts at ${esc(stamp(oldest))}; earlier hours show 0 because no older events are kept, not because nothing happened.</p>` : ""}</section>`;
}
function groupEvents(list) {
  const out = [];
  for (const f of list) { const last = out[out.length - 1]; if (f.kind === "heartbeat" && last && last.hb) last.items.push(f); else out.push({ hb: f.kind === "heartbeat", items: [f] }); }
  return out;
}
function activityRows(list) {
  return groupEvents(list).map(g => {
    if (g.hb && g.items.length > 1) {
      const k = "hb:" + g.items[0].key, open = S.ui.expanded[k];
      const tg = [...new Set(g.items.map(i => i.target))], first = g.items[g.items.length - 1].at, last = g.items[0].at;
      return `<tr class="grp"><td class="mono">${esc(clock(first))}\u2013${esc(clock(last))}</td><td colspan="3"><strong>Idle heartbeats \u00d7${g.items.length}</strong> <span class="muted">\u2014 ${tg.map(esc).join(", ")} reported idle at the driver\u2019s tick; no outcome</span></td>
        <td><button class="btn btn-quiet" data-expand="${esc(k)}">${open ? "Hide" : "Show"} ${g.items.length}</button></td></tr>` + (open ? g.items.map(evLedgerRow).join("") : "");
    }
    return g.items.map(evLedgerRow).join("");
  }).join("");
}
function evLedgerRow(f) {
  const m = TASKST[f.state] || ["idle", f.state];
  return `<tr class="row${f.kind === "heartbeat" ? " row-hb" : ""}" data-href="#/activity/${enc(f.key)}">
    <td class="mono">${esc(clock(f.at))}<div class="cell-sub">${agoEl(f.at)}</div></td><td>${esc(f.target)}</td><td>${PILL(m[0], m[1])}</td>
    <td><div class="clamp2">${txt(f.gist)}</div>${f.task ? `<div class="cell-sub mono">${esc(f.task)}${f.attempts ? " \u00b7 attempts " + esc(f.attempts) : ""}</div>` : ""}</td>
    <td>${f.run_id ? lnk(runHref(f.run_id), "Run \u203a") : `<span class="muted">\u2014</span>`}</td></tr>`;
}
function renderActivity() {
  const M = S.M, f = S.ui.act, q = S.ui.q.activity.trim().toLowerCase();
  const targets = [...new Set(M.disp.map(x => x.target))].sort();
  const list = M.disp.filter(x => (f.show === "all" || (f.show === "meaningful" ? x.meaningful : !x.meaningful)) && (f.target === "all" || x.target === f.target)
    && (!q || [x.target, x.gist, x.task].join(" ").toLowerCase().includes(q)));
  const bar = `<div class="filterbar">${searchHtml("q-activity", S.ui.q.activity, "Search events\u2026")}
    ${selectHtml("act.show", [["meaningful", "Meaningful events"], ["all", "All, grouped"], ["heartbeat", "Idle heartbeats only"]], f.show, "Show")}
    ${selectHtml("act.target", [["all", "All agents"], ...targets.map(t => [t, t])], f.target, "Agent")}<span class="count">${list.length} of ${M.disp.length} events</span></div>`;
  const table = list.length ? `<div class="table-wrap"><table class="t t-ev"><thead><tr><th class="w-e1">Time</th><th class="w-e2">Agent</th><th class="w-e3">Task state</th><th class="w-e4">Event</th><th class="w-e5">Run</th></tr></thead><tbody>${activityRows(list)}</tbody></table></div>`
    : emptyBox(M.disp.length ? "No events match these filters." : "No dispatch events recorded in this sample.");
  return activityChart() + card("Event ledger", bar + table, { sub: "Repeated idle heartbeats are grouped into one row; expand to see each tick. Task state is the driver\u2019s task state, not a verdict on the work." });
}
function eventDetailHtml(f) {
  const a = S.M.agents.find(x => x.display === f.target), m = TASKST[f.state] || ["idle", f.state];
  return `<h3 class="d-h">${f.kind === "heartbeat" ? "Idle heartbeat" : "Task event"}</h3><p class="d-sub">${esc(f.target)} \u00b7 ${esc(stamp(f.at))}</p>`
    + kv([["Time", `${esc(stamp(f.at))} (${agoEl(f.at)})`], ["Agent", a ? lnk(agentHref(a.id), a.display) : esc(f.target)], ["Task state", PILL(m[0], m[1])],
      f.task ? ["Task", `<span class="mono">${esc(f.task)}</span>`] : null, f.attempts ? ["Attempts", esc(f.attempts)] : null,
      f.project_id && projName(f.project_id) ? ["Project", lnk(projHref(f.project_id), projName(f.project_id))] : null,
      f.run_id && S.M.runById[f.run_id] ? ["Run", lnk(runHref(f.run_id), f.run_id, "mono")] : null,
      ["Detail", `<div class="prose">${txt(f.gist)}</div>`]])
    + (f.kind === "heartbeat" ? `<p class="note">A repeated tick where the driver recorded this workstream as idle. It carries no outcome and is hidden from the Overview.</p>` : "");
}

/* ------------------------------------------------------------------------ Court */
/* The ONLY place per-seat detail may be rendered. Gated by COURT_PUBLIC_DETAIL (and requires bench data in the JSON). */
function courtBenchDetailHtml() {
  if (!COURT_PUBLIC_DETAIL) return "";
  const c = S.M.courtRaw || {}, bench = c.bench;
  if (!Array.isArray(bench) || !bench.length) return "";
  const rows = bench.map(s => `<tr><td>${esc(s.seat || s.model || s.name || "seat")}</td><td>${esc(s.vote || s.ballot || s.state || "")}</td><td class="num">${s.confidence != null ? esc(s.confidence) + " (self-reported, not a calibrated probability)" : ""}</td><td>${txt(s.dissent || "")}</td></tr>`).join("");
  return card("Bench detail", `<div class="table-wrap"><table class="t"><thead><tr><th>Seat</th><th>Ballot</th><th>Confidence</th><th>Dissent</th></tr></thead><tbody>${rows}</tbody></table></div>`);
}
const dispoPill = d => { const m = DISPO[d] || DISPO.none; return PILL(m[0], m[1]); };
function courtCaseBody(cs) {
  return kv([["Docket", `<span class="mono">${esc(cs.docket)}</span>`], ["Case", `<div class="court-title clamp3">${txt(cs.title)}</div>`],
    ["Work product reviewed", cs.work_product ? txt(cs.work_product) : `<span class="muted">${NR}</span>`],
    ["Final disposition", dispoPill(cs.disposition)], ["Date", cs.date_at ? esc(stamp(cs.date_at)) : `<span class="muted">${NR}</span>`],
    ["Required revisions", cs.required_revisions ? txt(cs.required_revisions) : `<span class="muted">none published</span>`]]);
}
function renderCourt() {
  const M = S.M, c = M.court, cs = c.case, q = S.ui.q.court.trim().toLowerCase();
  const disp = (c.dispositions || []).filter(p => !q || [p.docket, p.title].join(" ").toLowerCase().includes(q));
  const notice = `<p class="note">Restricted public view: case, work product, final disposition, evaluation dimensions, date and docket only. Per-seat deliberation, confidence figures, dissents and ballots are not published.</p>`;
  const cur = cs ? card("Current docket", courtCaseBody(cs) + `<p class="note"><a class="lnk" href="${courtHref(cs.docket)}">Open docket \u203a</a></p>`, { cls: "card-hero" })
    : card("Current docket", emptyBox("No case recorded in this sample."));
  const dims = card("Evaluation dimensions", `<ul class="chips-list">${(c.dimensions || []).map(d => `<li class="chip-s">${esc(d)}</li>`).join("")}</ul><p class="note">The dimensions a ruling is assessed against. Per-dimension results are not published.</p>`);
  const rows = disp.map(p => `<tr class="row" data-href="${courtHref(p.docket)}"><td class="mono">${esc(p.docket)}</td><td class="mono">${esc(p.date || "")}</td><td><div class="clamp2">${txt(p.title)}</div></td><td>${dispoPill(p.disposition)}</td></tr>`).join("");
  const led = card(`Disposition ledger (${(c.dispositions || []).length})`, `<div class="filterbar">${searchHtml("q-court", S.ui.q.court, "Search dockets\u2026")}</div>`
    + (disp.length ? `<div class="table-wrap"><table class="t t-court"><thead><tr><th class="w-c1">Docket</th><th class="w-c2">Date</th><th class="w-c3">Case</th><th class="w-c4">Disposition</th></tr></thead><tbody>${rows}</tbody></table></div>` : emptyBox("No dockets match.")));
  return notice + cur + dims + courtBenchDetailHtml() + led;
}
function courtDetailHtml(id) {
  const c = S.M.court, cs = c.case && c.case.docket === id ? c.case : null, p = (c.dispositions || []).find(x => x.docket === id);
  if (cs) return `<h3 class="d-h">Docket</h3><p class="d-sub mono">${esc(cs.docket)}</p>` + courtCaseBody(cs) + `<p class="note">Restricted public view.</p>`;
  if (p) return `<h3 class="d-h">Docket</h3><p class="d-sub mono">${esc(p.docket)}</p>` + kv([["Case", `<div class="prose">${txt(p.title)}</div>`], ["Date", esc(p.date || NR)], ["Final disposition", dispoPill(p.disposition)]]) + `<p class="note">Restricted public view: work product and revisions were not recorded for historical dockets.</p>`;
  return `<h3 class="d-h">Docket not found</h3><p class="muted">${esc(id)}</p>`;
}

/* ------------------------------------------------------------------------ Judiciary */
const jdyNum = v => (typeof v === "number" && isFinite(v)) ? v : null;
const jdyShow = v => v == null || v === "" ? `<span class="muted">\u2014</span>` : esc(v);
const jdyFree = s => /free/i.test(String(s?.provider ?? "")) || s?.tier === 1;
function jdyStatus(c) {
  if (c.settled === true) return PILL("done", "FINAL");
  if (c.settled === false) return PILL("wait", "CONTESTED \u2192 APPEAL");
  return PILL("idle", "LEGACY", "Ruled before the finality mechanism existed.");
}
function jdyVote(c) { return c.vote === "PASS" ? PILL("run", "PASS") : c.vote === "REWORK" ? PILL("wait", "REWORK") : PILL("unk", c.vote || "Unknown"); }
function jdyTally(c) {
  const t = c.tally || {};
  if (jdyNum(t.pass) == null || jdyNum(t.rework) == null) return `<span class="muted">tally not recorded</span>`;
  return `<span class="mono">${t.pass}\u2013${t.rework}</span> <span class="muted">/ ${jdyNum(t.cast) ?? "?"} cast</span>`;
}
function jdyMarks(c) { return (c.random_appel ? `<span class="jdy-mark" title="Random appel">\ud83c\udfb2</span>` : "") + (c.overturning_precedent ? `<span class="jdy-mark" title="Overturning precedent">\u26a1</span>` : ""); }
function jdyFinalityChips(f) {
  if (!f) return `<span class="muted">Finality rules not recorded.</span>`;
  const chips = [
    jdyNum(f.max_dissents) != null ? `${f.max_dissents} dissents allowed` : null,
    jdyNum(f.confident_dissent_floor) != null ? `conf floor ${f.confident_dissent_floor}` : null,
    jdyNum(f.max_criterion_spread) != null ? `spread \u2264 ${f.max_criterion_spread}` : null,
    jdyNum(f.min_cast) != null ? `min ${f.min_cast} cast` : null,
    f.flags_contest != null ? (f.flags_contest ? "flags contest" : "flags do not contest") : null,
    jdyNum(f.random_appel_every) != null ? `1-in-${f.random_appel_every} random appel` : null,
  ].filter(Boolean);
  return chips.length ? `<ul class="chips-list">${chips.map(c => `<li class="chip-s">${esc(c)}</li>`).join("")}</ul>` : `<span class="muted">Finality rules not recorded.</span>`;
}
function renderJudiciary() {
  const J = S.raw.judiciary;
  if (!J) return card("Judiciary", emptyBox(S.err.judiciary ? `Judiciary data could not be loaded (${esc(S.err.judiciary)}).` : "Loading\u2026"));
  const tiers = Array.isArray(J.tiers) ? J.tiers : [], seats = Array.isArray(J.seats) ? J.seats : [], cases = Array.isArray(J.cases) ? J.cases : [], st = J.stats || {};
  const banner = `<div class="jdy-pi">Nothing becomes real without the PI \u2014 public acts, people-affecting decisions, irreversible writes are never delegated.</div>`;
  const band = (t, cls) => !t ? "" : `<div class="jdy-band jdy-band-${cls}"><div class="jdy-band-h"><strong>${esc(t.name)}</strong>${Array.isArray(t.seats) && t.seats.length ? `<span class="chip-s">${t.seats.length} seats</span>` : ""}</div>
    <div class="jdy-band-cost">${jdyShow(t.cost)}</div><div class="jdy-band-role muted">${jdyShow(t.role)}</div></div>`;
  const ladder = card("Ladder", `<div class="jdy-ladder">${band(tiers[0], "d")}
    <div class="jdy-arrows"><span class="jdy-arr">\u2193 finality test passes \u2192 FINAL</span><span class="jdy-arr">contested \u2192 appeal \u2191</span></div>
    ${band(tiers[1], "s")}<div class="jdy-arrows"><span class="jdy-arr">\u2193 PI gate for public / irreversible acts</span></div>${band(tiers[2], "p")}</div>`);
  const rules = card("Finality rules", jdyFinalityChips(J.finality) + (J.finality?.version ? `<p class="note"><span class="chip-s jdy-ver">${esc(J.finality.version)}</span></p>` : ""));
  const bench = n => {
    const list = seats.filter(s => s.tier === n);
    return list.length ? `<div class="jdy-seats">${list.map(s => `<div class="jdy-seat"><div class="jdy-seat-t">${jdyShow(s.title || s.id)}</div><div class="mono jdy-seat-m">${jdyShow(s.model)}</div>
      <div><span class="jdy-prov ${jdyFree(s) ? "jdy-free" : "jdy-paid"}">${jdyShow(s.provider)}</span> <span class="chip-s">${jdyShow(s.bench)}</span></div></div>`).join("")}</div>` : emptyBox("No seats recorded.");
  };
  const benches = card("Benches", `<h3 class="jdy-h">Tier 1 \u2014 District</h3>${bench(1)}<h3 class="jdy-h">Tier 2 \u2014 Supreme</h3>${bench(2)}`);
  const rows = cases.slice().reverse().map(c => `<div class="jdy-case" data-href="#/judiciary/${enc(c.id ?? "")}">
    <div class="jdy-case-top"><span class="mono">${jdyShow(c.id)}</span>${PILL(c.bench === "supreme" ? "wait" : "run", c.bench || "bench?")}${jdyVote(c)}${jdyStatus(c)}${jdyMarks(c)}</div>
    <div class="jdy-case-sub">${jdyTally(c)}${Array.isArray(c.dissent_seats) && c.dissent_seats.length ? ` <span class="muted jdy-diss">dissent: ${esc(c.dissent_seats.join(", "))}</span>` : ""}</div></div>`).join("");
  const docket = card(`Docket (${cases.length})`, cases.length ? `<div class="jdy-docket">${rows}</div><p class="note">\ud83c\udfb2 random appel \u00b7 \u26a1 overturning precedent</p>` : emptyBox("No cases ruled yet."));
  const stat = (l, v) => `<div class="jdy-stat"><div class="jdy-stat-n">${jdyNum(v) ?? "\u2014"}</div><div class="muted">${l}</div></div>`;
  const stats = card("Stats", `<div class="jdy-stats">${stat("cases ruled", st.cases_ruled)}${stat("district final", st.district_final)}${stat("contested / appeal", st.contested_or_appeal)}</div>
    <p class="note">Last refresh: <span class="mono">${jdyShow(J._generated)}</span></p>`);
  return banner + ladder + rules + benches + docket + stats;
}
function judiciaryDetailHtml(id) {
  const c = (S.raw.judiciary?.cases || []).find(x => String(x.id) === id);
  if (!c) return `<h3 class="d-h">Case not found</h3><p class="muted">${esc(id)}</p>`;
  const t = c.tally || {};
  return `<h3 class="d-h">Case</h3><p class="d-sub mono">${esc(c.id)}</p>` + kv([["Bench", jdyShow(c.bench)], ["Vote", jdyVote(c)], ["Status", jdyStatus(c)], ["Tally", jdyTally(c)],
    ["Seated / threshold", `${jdyShow(t.seated)} / ${jdyShow(t.threshold)}`], ["Reasons", jdyShow(c.reasons_count)],
    ["Dissent seats", Array.isArray(c.dissent_seats) && c.dissent_seats.length ? esc(c.dissent_seats.join(", ")) : `<span class="muted">none</span>`],
    ["Markers", jdyMarks(c) || `<span class="muted">none</span>`], ["Appeal required", c.appeal_required == null ? jdyShow(null) : c.appeal_required ? "yes" : "no"], ["Ruled", jdyShow(c.ruled_at)]]);
}

/* ------------------------------------------------------------------------ Router / shell */
const PAGES = {
  overview: ["Research operations", renderOverview], projects: ["Projects", renderProjects], runs: ["Runs", renderRuns],
  agents: ["Agents", renderAgents], court: ["Court", renderCourt], judiciary: ["Judiciary", renderJudiciary], activity: ["Activity", renderActivity],
};
function parseRoute() {
  const h = (location.hash || "").replace(/^#\/?/, "").split("/");
  const page = PAGES[h[0]] ? h[0] : "overview";
  S.route = { page, id: h[1] ? decodeURIComponent(h[1]) : null };
  if (page === "agents" && S.route.id === "view-tree") { S.ui.agentView = "tree"; S.route.id = null; }
}
function drawerHtml() {
  const { page, id } = S.route, M = S.M;
  if (!id || !M) return null;
  if (page === "projects") { const p = M.projById[id]; return p ? projectDetailHtml(p) : null; }
  if (page === "runs") { const r = M.runById[id]; return r ? runDetailHtml(r) : null; }
  if (page === "agents") { const a = M.agentById[id]; return a ? agentDetailHtml(a) : null; }
  if (page === "court") return courtDetailHtml(id);
  if (page === "judiciary") return judiciaryDetailHtml(id);
  if (page === "activity") { const f = M.disp.find(x => x.key === id); return f ? eventDetailHtml(f) : null; }
  return null;
}
function renderDrawer() {
  const d = $("#drawer"), bd = $("#backdrop");
  let html = null;
  try { html = drawerHtml(); } catch (e) { html = `<p class="warn">This detail could not be displayed (${esc(e.message)}).</p>`; }
  const open = html != null || (S.route.id && S.M);
  if (S.route.id && html == null) html = `<h3 class="d-h">Not found</h3><p class="muted">No record with this id in the current sample.</p>`;
  d.innerHTML = open ? `<button class="drawer-x" data-act="close" aria-label="Close detail">\u00d7</button><div class="drawer-body">${html}</div>` : "";
  d.classList.toggle("open", !!open); bd.classList.toggle("open", !!open);
  d.setAttribute("aria-hidden", open ? "false" : "true");
  document.body.classList.toggle("no-scroll", !!open);
}
function renderHeader() {
  const fr = freshNow(), M = S.M, at = M?.fleetAt ?? fr.oldest;
  $("#page-title").textContent = PAGES[S.route.page][0];
  const fb = $("#fresh-badge");
  fb.className = "fbadge fbadge-" + fr.overall;
  fb.textContent = fr.overall === "unknown" ? "Freshness unknown" : FRESH[fr.overall][1] + " data";
  fb.title = "Data freshness: Current \u2264 " + Math.round(fr.th.current / 60) + " min, Delayed \u2264 " + Math.round(fr.th.stale / 60) + " min, Stale beyond that.";
  $("#sampled").innerHTML = at ? `Sampled <span class="mono">${esc(stamp(at))}</span> (${esc(tzName())}) \u00b7 updated ${agoEl(at)}` : "Awaiting first sample";
  const bad = fr.sources.filter(s => s.failed || s.state === "stale");
  const bn = $("#banner");
  let msg = "";
  if (fr.overall === "stale") msg = `This data is stale. Everything shown describes the system as of ${stamp(at)}, not now. Do not read it as live status.`;
  else if (fr.overall === "delayed") msg = `Data is delayed. Statuses describe the sample time, which is ${ago(at)}.`;
  else if (fr.overall === "unknown") msg = "No usable data has loaded yet.";
  if (bad.some(s => s.failed)) msg += ` Could not load: ${bad.filter(s => s.failed).map(s => s.name).join(", ")}.`;
  bn.innerHTML = msg ? `<div class="banner banner-${fr.overall}" role="status">${esc(msg)}</div>` : "";
  $("#btn-pause").textContent = S.paused ? "Resume auto-refresh" : "Pause auto-refresh";
  $("#btn-pause").setAttribute("aria-pressed", S.paused);
  $$(".nav a").forEach(a => a.classList.toggle("is-on", a.dataset.page === S.route.page));
}
let lastRoutePage = null;
function renderView() {
  const v = $("#view"), M = S.M, act = document.activeElement, keep = act && act.id && v.contains(act) ? { id: act.id, s: act.selectionStart, e: act.selectionEnd } : null;
  const sy = v.scrollTop;
  if (!M) {
    v.innerHTML = Object.keys(S.err).length ? card("Data unavailable", emptyBox(`The data files could not be loaded (${esc(Object.values(S.err).join("; "))}). Nothing is shown rather than guessing.`)) : card("Awaiting first sample", emptyBox("Loading\u2026"));
    return;
  }
  try { v.innerHTML = PAGES[S.route.page][1](); }
  catch (e) { v.innerHTML = card("This view could not be rendered", emptyBox(`${esc(e.message)}. Other pages are unaffected.`)); if (window.console) console.error(e); }
  if (keep) { const el = document.getElementById(keep.id); if (el) { el.focus(); try { el.setSelectionRange(keep.s, keep.e); } catch (x) { /* ignore */ } } }
}
function renderAll() {
  parseRoute(); renderHeader(); renderView(); renderDrawer();
  if (lastRoutePage !== S.route.page) { window.scrollTo(0, 0); lastRoutePage = S.route.page; }
}
function rerenderKeep() { renderHeader(); renderView(); }

/* ----------------------------------------------------------------- Palette */
function paletteItems() {
  const M = S.M, out = [];
  Object.entries(PAGES).forEach(([k, [t]]) => out.push({ t: k === "overview" ? "Overview" : t, k: "Page", h: "#/" + k, x: k }));
  if (!M) return out;
  M.projects.forEach(p => out.push({ t: p.name, k: "Project", h: projHref(p.id), x: [p.objective, p.workstream].join(" ") }));
  M.runs.forEach(r => out.push({ t: r.name, k: "Run", h: runHref(r.id), x: [r.agent, r.summary].join(" ") }));
  M.deliverables.forEach(d => out.push({ t: d.title, k: "Deliverable", h: d.run_id && M.runById[d.run_id] ? runHref(d.run_id) : projHref(d.project_id || ""), x: d.agent }));
  M.agents.forEach(a => out.push({ t: a.display, k: "Agent", h: agentHref(a.id), x: [a.role, a.gist].join(" ") }));
  if (M.court.case) out.push({ t: M.court.case.title || M.court.case.docket, k: "Docket", h: courtHref(M.court.case.docket), x: M.court.case.docket });
  (M.court.dispositions || []).forEach(p => out.push({ t: p.title, k: "Docket", h: courtHref(p.docket), x: p.docket }));
  return out;
}
const PAL = { items: [], sel: 0 };
function palRender() {
  const q = $("#pal-input").value.trim().toLowerCase();
  const all = paletteItems();
  PAL.items = (q ? all.filter(i => (i.t + " " + i.k + " " + (i.x || "")).toLowerCase().includes(q)) : all.filter(i => i.k === "Page")).slice(0, 40);
  PAL.sel = Math.min(PAL.sel, Math.max(0, PAL.items.length - 1));
  $("#pal-list").innerHTML = PAL.items.length ? PAL.items.map((i, n) => `<li role="option" class="${n === PAL.sel ? "is-on" : ""}" data-pal="${n}"><span class="pal-k">${esc(i.k)}</span><span class="pal-t clamp1">${esc(i.t || "")}</span></li>`).join("") : `<li class="muted pal-none">No matches.</li>`;
}
function palOpen() { const p = $("#palette"); p.classList.add("open"); $("#pal-input").value = ""; PAL.sel = 0; palRender(); $("#pal-input").focus(); }
function palClose() { $("#palette").classList.remove("open"); }
function palGo(n) { const i = PAL.items[n]; if (i) { palClose(); location.hash = i.h; } }

/* ----------------------------------------------------------------- Events */
function setPath(path, val) { const ks = path.split("."); let o = S.ui; ks.slice(0, -1).forEach(k => o = o[k]); o[ks[ks.length - 1]] = val; }
document.addEventListener("click", e => {
  const t = e.target;
  if (t.closest("#palette") && !t.closest(".pal-box")) return palClose();
  const pi = t.closest("[data-pal]"); if (pi) return palGo(+pi.dataset.pal);
  const act = t.closest("[data-act]");
  if (act) {
    const a = act.dataset.act;
    if (a === "close") { location.hash = "#/" + S.route.page; }
    else if (a === "toggle-att") { S.ui.showAllAtt = !S.ui.showAllAtt; rerenderKeep(); }
    else if (a === "refresh") load();
    else if (a === "pause") { S.paused = !S.paused; renderHeader(); }
    else if (a === "palette") palOpen();
    return;
  }
  if (t.closest("#backdrop")) { location.hash = "#/" + S.route.page; return; }
  const st = t.closest("[data-subtab]"); if (st) { const [k, v] = st.dataset.subtab.split(":"); S.ui[k] = v; return rerenderKeep(); }
  const ex = t.closest("[data-expand]"); if (ex) { const k = ex.dataset.expand; S.ui.expanded[k] = !S.ui.expanded[k]; return rerenderKeep(); }
  const sf = t.closest("[data-set-filter]"); if (sf) { e.preventDefault(); S.ui.runs.tel = sf.dataset.setFilter; location.hash = "#/runs"; return rerenderKeep(); }
  const af = t.closest("[data-agent-filter]"); if (af) { e.preventDefault(); S.ui.agents.st = af.dataset.agentFilter; S.ui.agentView = "list"; if (S.route.page !== "agents" || S.route.id) location.hash = "#/agents"; return rerenderKeep(); }
  if (t.closest("a, button, input, select, summary")) return;
  const row = t.closest("[data-href]"); if (row) location.hash = row.dataset.href;
});
document.addEventListener("input", e => {
  const id = e.target.id || "";
  if (id.startsWith("q-")) { S.ui.q[id.slice(2)] = e.target.value; rerenderKeep(); }
  else if (id === "pal-input") { PAL.sel = 0; palRender(); }
});
document.addEventListener("change", e => {
  const p = e.target.dataset && e.target.dataset.filter; if (p) { setPath(p, e.target.value); rerenderKeep(); }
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
  if (e.key === "Escape" && S.route.id) location.hash = "#/" + S.route.page;
});
window.addEventListener("hashchange", renderAll);

function tickAges() {
  $$(".js-ago").forEach(el => { const ts = el.dataset.ts; if (ts) el.textContent = ago(+ts); });
  if (S.M) { const fb = freshNow(); if (fb.overall !== (renderHeader.last || "")) { renderHeader.last = fb.overall; renderHeader(); } }
}
function init() {
  $("#glossary").innerHTML = GLOSSARY.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
  parseRoute(); renderAll();
  load();
  setInterval(() => { if (!S.paused) load(); }, REFRESH_MS);
  setInterval(tickAges, 15000);
}
document.addEventListener("DOMContentLoaded", init);

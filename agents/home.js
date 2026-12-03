"use strict";
/* Home: two questions, answered in plain English.
     1. What is on the to-do list?        2. What got done, and what does it mean?
   Reads three published files ONCE on load (fleet, worklog, court). No timers, no polling, no
   live machinery: reload the page to read again. Every sentence is built from fields in those
   files; where the data does not say something, the page says that instead of guessing. */

const TZ = "America/Chicago";
const DONE_SHOWN = 10, DONE_MAX = 40;
const PREFIX = { heph: "Hephaestus", oslit: "OS Lit", pw: "Patch Watch", wipace: "WI Pace Tracker", carroll: "Carroll" };

/* ---------------------------------------------------------------- helpers */
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const isN = v => typeof v === "number" && Number.isFinite(v);
const NOW = Date.now() / 1000;
const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");

function span(s) {
  s = Math.max(0, s);
  if (s < 90) return "moments";
  if (s < 3600) return Math.round(s / 60) + " min";
  if (s < 86400) { const h = s / 3600; return (h < 10 ? h.toFixed(1).replace(/\.0$/, "") : Math.round(h)) + " h"; }
  const d = s / 86400; return (d < 10 ? d.toFixed(1).replace(/\.0$/, "") : Math.round(d)) + " d";
}
const ago = ts => !isN(ts) ? "" : (NOW - ts < 90 ? "just now" : span(NOW - ts) + " ago");
const toSec = v => { if (isN(v)) return v; const t = Date.parse(v || ""); return isNaN(t) ? null : t / 1000; };
const dayLabel = ts => {
  const f = t => new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: TZ });
  if (f(ts) === f(NOW)) return "Today";
  if (f(ts) === f(NOW - 86400)) return "Yesterday";
  return new Date(ts * 1000).toLocaleDateString("en-US", { timeZone: TZ, weekday: "long", month: "short", day: "numeric" });
};
const clock = ts => new Date(ts * 1000).toLocaleTimeString("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" });

/* Task text in the data is written for agents: strip placeholders, keep the first sentence. */
function plain(t) {
  t = String(t == null ? "" : t).replace(/\s+/g, " ").trim();
  if (!t || t === "[withheld]") return "";
  return t.replace(/\[file\]/g, "a file").replace(/\s*\(attempt \d+\/\d+[^)]*\)/g, "");
}
function gist(t, max) {
  t = plain(t); if (!t) return "";
  const m = t.match(/^(.{20,}?[.!?])(\s|$)/); if (m && m[1].length <= max) return m[1];
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
}
/* "heph-e3-episode-unit" -> { proj: "Hephaestus", name: "E3 episode unit" } */
function caseName(id) {
  const parts = String(id).split("-"), proj = PREFIX[parts[0]] || null;
  const rest = parts.slice(proj ? 1 : 0).join(" ");
  return { proj, name: rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : String(id) };
}
const caseLabel = id => { const c = caseName(id); return (c.proj ? c.proj + ": " : "") + c.name; };

const item = o => `<li class="item"><span class="mk ${o.mk || "idle"}" aria-hidden="true"></span><div>`
  + `<div class="it-t">${o.tag ? `<span class="tag ${o.tagCls || ""}">${esc(o.tag)}</span>` : ""}${esc(o.title)}</div>`
  + (o.sub ? `<p class="it-s">${esc(o.sub)}</p>` : "") + (o.meta ? `<p class="it-m">${esc(o.meta)}</p>` : "")
  + `</div><span class="it-w">${esc(o.when || "")}</span></li>`;

/* ---------------------------------------------------------------- load */
async function getJSON(n) {
  const r = await fetch("data/" + n + ".json?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error(n + " HTTP " + r.status);
  return r.json();
}

/* ---------------------------------------------------------------- the to-do list */
function buildTodo(D) {
  const fleet = D.fleet || {}, court = D.court || {}, wl = D.worklog || {};
  const projects = (fleet.projects || []).filter(p => p.kind === "active" || (p.open_tasks || 0) > 0);
  const standby = (fleet.projects || []).filter(p => !projects.includes(p));
  const running = {};
  (wl.runs || []).forEach(r => { if (r.in_progress && r.kind === "driver_task" && r.project_id) running[r.project_id] = r; });
  const ruled = {};
  (court.ruled_recent || []).forEach(r => { if (r && r.id) ruled[r.id] = r; });

  /* Needs your decision */
  const need = [];
  (court.cert_gate || []).forEach(id => {
    const r = ruled[id], when = r && toSec(r.date);
    need.push({ mk: "need", title: caseLabel(id),
      sub: "The district court ruled, but the ruling is contested. Decide whether to send it to the top court.",
      meta: r ? "District ruling: " + String(r.vote || "no vote recorded").toLowerCase() + (isN(r.dissents) ? ", " + plural(r.dissents, "dissent") : "") : "",
      when: when ? "ruled " + ago(when) : "" });
  });
  const flags = court.flags || {};
  (flags.granted_not_queued || []).forEach(id => need.push({ mk: "need", title: caseLabel(id),
    sub: "An appeal was granted but the case is not in the top court's queue, so it will not be heard until you queue it." }));
  projects.forEach(p => {
    if ((p.blockers || []).some(b => b.kind === "waiting_on_pi")) need.push({ mk: "need", title: p.name + " is waiting on you",
      sub: "It has stopped for a decision from you. The data does not say which one.",
      meta: plural(p.open_tasks || 0, "task") + " open behind it", when: p.last_progress_at ? "last progress " + ago(p.last_progress_at) : "" });
  });

  /* Open work, one row per project */
  const work = projects.map(p => {
    const open = p.open_tasks || 0, blockers = (p.blockers || []).map(b => b.kind);
    const stalled = p.stalled || blockers.includes("stalled"), onPi = blockers.includes("waiting_on_pi");
    const noReport = p.report_state === "missing" || blockers.includes("report_missing");
    const r = running[p.id], now = r ? gist(r.summary, 170) : "";
    const focus = now || gist(p.objective, 170);
    const tag = stalled ? ["Stalled", "stall"] : onPi ? ["Waiting on you", "need"] : (p.agent_state === "running" ? ["Working", "run"] : ["Queued", ""]);
    const bits = [];
    if (noReport) bits.push("hasn't reported back");
    bits.push(p.last_progress_at ? "last progress " + ago(p.last_progress_at) : "no progress recorded yet");
    return { mk: stalled ? "stall" : onPi ? "need" : p.agent_state === "running" ? "run" : "idle", tag: tag[0], tagCls: tag[1], title: p.name,
      sub: plural(open, "open task") + (focus ? ". " + (now ? "Now: " : "Next up: ") + focus : ""), meta: bits.join(" · "), open };
  }).sort((a, b) => b.open - a.open);

  /* The court's own queue */
  const pend = court.district_pending || [], sup = court.supreme_queue;
  const byProj = {};
  pend.forEach(id => { const k = caseName(id).proj || "Other"; byProj[k] = (byProj[k] || 0) + 1; });
  const queue = [];
  if (pend.length) queue.push({ mk: "idle", tag: "Queued", title: plural(pend.length, "case") + " waiting for a district hearing",
    sub: Object.keys(byProj).sort((a, b) => byProj[b] - byProj[a]).map(k => k + " " + byProj[k]).join(" · "),
    meta: "Each is a question put to the court before work proceeds." });
  if (Array.isArray(sup) && sup.length) queue.push({ mk: "idle", tag: "Queued", title: plural(sup.length, "case") + " in the top court's queue",
    sub: sup.map(e => caseLabel(e.id)).join(" · "), meta: "Appeal granted; heard after the district stage." });

  return { need, work, queue, standby, open: work.reduce((s, w) => s + w.open, 0), pend: pend.length };
}

/* ---------------------------------------------------------------- what got done */
function buildDone(D) {
  const court = D.court || {}, wl = D.worklog || {}, out = [], seen = {};
  (court.ruled_recent || []).forEach(r => {
    const at = toSec(r.date); if (at == null) return;
    const v = String(r.vote || "").toUpperCase(), dis = isN(r.dissents) ? r.dissents : null;
    const dtxt = dis === 0 ? "no dissents" : dis > 0 ? plural(dis, "dissent") : "";
    let tag, cls, mk, so;
    if (v === "PASS") { tag = "Approved"; cls = "ok"; mk = "ok"; so = "The court said this can go ahead" + (dtxt ? " (" + dtxt + ")." : "."); }
    else if (v === "REWORK") { tag = "Sent back"; cls = "need"; mk = "need"; so = "The court wants this reworked before it can go ahead" + (dtxt ? " (" + dtxt + ")." : "."); }
    else if (v === "VOID") { tag = "No ruling"; cls = ""; mk = "idle"; so = "The vote was voided, so the case is held for you."; }
    else { tag = "Ruled"; cls = ""; mk = "idle"; so = "The ruling is on file."; }
    if (v === "PASS" && (court.cert_gate || []).includes(r.id)) { tag = "District ruling"; cls = ""; so = "The district court approved it" + (dtxt ? " (" + dtxt + ")" : "") + ", but it is contested and still waits on your appeal decision."; }
    out.push({ at, mk, tag, tagCls: cls, title: caseLabel(r.id), sub: so });
  });
  (wl.deliverables || []).forEach(d => {
    const at = toSec(d.at); if (at == null) return; seen[at] = true;
    out.push({ at, mk: "run", tag: "Report", tagCls: "run", title: (d.agent || "An agent") + " delivered a " + (d.kind || "deliverable"),
      sub: gist(d.title, 330) || "No summary recorded." });
  });
  (wl.child_reports || []).forEach(c => {
    const at = toSec(c.at); if (at == null || seen[at] || c.outcome !== "done") return;
    out.push({ at, mk: "run", tag: "Report", tagCls: "run", title: c.child + " reported back", sub: gist(c.gist, 330) });
  });
  (wl.runs || []).forEach(r => {
    if (r.kind !== "driver_task" || r.in_progress || r.outcome !== "completed") return;
    const at = toSec(r.last_event_at); if (at == null) return;
    const t = gist(r.summary, 200);
    out.push({ at, mk: "ok", tag: "Task done", tagCls: "ok", title: r.agent || "An agent",
      sub: t || "Details withheld.", meta: "Finished. The data records what the task was, not its result." });
  });
  out.sort((a, b) => b.at - a.at);
  return out.slice(0, DONE_MAX);
}

/* ---------------------------------------------------------------- the team (collapsed) */
function teamRows(fleet) {
  const word = a => a.status === "RUNNING" ? "Working now" : a.status === "STALLED" ? "Stalled"
    : a.status === "WAITING" ? (a.waiting_on_pi ? "Waiting on you" : "Waiting for work") : "Idle";
  return (fleet.agents || []).map(a => `<li><div>${esc(a.display)}<span> · ${esc(word(a))}</span></div>`
    + `<span>${isN(a.last_activity_at) ? "active " + esc(ago(a.last_activity_at)) : "no activity recorded"}</span></li>`).join("");
}

/* ---------------------------------------------------------------- render */
function render(D, failed) {
  const T = buildTodo(D), done = buildDone(D), fleet = D.fleet || {};
  const done24 = done.filter(d => NOW - d.at < 86400).length;
  const nNeed = T.need.length;
  const sampled = fleet.sampled_at;
  let h = "";

  if (failed.length) h += `<p class="notice bad">Could not read: ${esc(failed.join(", "))}. What follows may be incomplete.</p>`;

  h += `<h1 class="lede${nNeed ? "" : " calm"}">${nNeed ? `<em>${plural(nNeed, "thing")}</em> ${nNeed === 1 ? "needs" : "need"} your decision.` : `<em>Nothing</em> needs your decision.`}</h1>`
    + `<p class="lede-sub">${plural(T.open, "task")} ${T.open === 1 ? "is" : "are"} open across ${plural(T.work.length, "project")}, and ${plural(T.pend, "case")} ${T.pend === 1 ? "is" : "are"} waiting for a court hearing. `
    + `${done24 ? plural(done24, "thing") + " finished in the last day." : "Nothing finished in the last day."}</p>`;

  h += `<section class="sec"><div class="sec-h"><h2>On the to-do list</h2></div>`;
  if (T.need.length) h += `<p class="sec-note">Needs you</p><ul class="items need">${T.need.map(item).join("")}</ul>`;
  if (T.work.length) h += `<p class="sec-note" style="margin-top:26px">Open work</p><ul class="items">${T.work.map(item).join("")}</ul>`;
  if (T.queue.length) h += `<p class="sec-note" style="margin-top:26px">Waiting at the court</p><ul class="items">${T.queue.map(item).join("")}</ul>`;
  if (!T.need.length && !T.work.length && !T.queue.length) h += `<p class="empty">Nothing open right now.</p>`;
  if (T.standby.length) h += `<p class="fine" style="text-align:left;margin-top:16px">Idle, nothing assigned: ${esc(T.standby.map(p => p.name).join(", "))}.</p>`;
  h += `</section>`;

  h += `<section class="sec"><div class="sec-h"><h2>Done, and what it means</h2></div>`
    + `<p class="sec-note">Court rulings and delivered reports say what happened. Finished tasks only say that they finished: the data does not record their results yet.</p>`;
  if (!done.length) h += `<p class="empty">Nothing finished that the data records.</p>`;
  else {
    const groups = []; done.forEach(d => { const k = dayLabel(d.at), g = groups[groups.length - 1]; if (g && g.k === k) g.items.push(d); else groups.push({ k, items: [d] }); });
    let n = 0, shown = "", rest = "";
    groups.forEach(g => {
      let sh = "", re = "";
      g.items.forEach(d => { const li = item(Object.assign({}, d, { when: clock(d.at) + " · " + ago(d.at) })); if (n++ < DONE_SHOWN) sh += li; else re += li; });
      if (sh) shown += `<p class="day">${esc(g.k)}</p><ul class="items">${sh}</ul>`;
      if (re) rest += `<p class="day">${esc(g.k)}</p><ul class="items">${re}</ul>`;
    });
    h += shown + (rest ? `<details class="more"><summary>Show ${done.length - DONE_SHOWN} earlier</summary>${rest}</details>` : "");
  }
  h += `</section>`;

  if ((fleet.agents || []).length) h += `<section class="sec"><details class="more"><summary>The team (${(fleet.agents || []).length} agents)</summary><ul class="team">${teamRows(fleet)}</ul></details></section>`;

  h += `<p class="fine">${sampled ? "Fleet status sampled " + esc(ago(sampled)) + " · " : ""}Updated about every 3 hours · reload the page to read the latest.</p>`;
  document.getElementById("page").innerHTML = h;

  /* freshness: quiet unless the 3-hourly update is actually overdue */
  const st = document.getElementById("stamp");
  if (isN(sampled)) {
    const age = NOW - sampled, cls = age > 12 * 3600 ? "stale" : age > 4.5 * 3600 ? "late" : "";
    st.className = "stamp " + cls;
    st.textContent = "Updated " + ago(sampled) + (cls ? " · later than usual" : "");
  }
}

async function boot() {
  const names = ["fleet", "worklog", "court"], D = {}, failed = [];
  const res = await Promise.allSettled(names.map(getJSON));
  res.forEach((r, i) => { if (r.status === "fulfilled") D[names[i]] = r.value; else failed.push(names[i]); });
  if (failed.length === names.length) {
    document.getElementById("page").innerHTML = `<p class="empty">The published data files could not be read, so nothing is shown rather than guessed.</p>`;
    return;
  }
  try { render(D, failed); } catch (e) {
    console.error(e);
    document.getElementById("page").innerHTML = `<p class="empty">The data was read but could not be displayed (${esc(e.message)}).</p>`;
  }
}

/* old bookmarks: the previous app lived at #/spend, #/agents and so on */
if (/^#\/spend/.test(location.hash)) location.replace("spend.html");
document.addEventListener("DOMContentLoaded", boot);

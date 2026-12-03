"use strict";
/* Court page (2026-12-03 redesign). Static and boring on purpose.
   Reads data/court.json ONCE on load (written by scripts/court_page_emit.py when a court event
   happens) and renders the docket pipeline strip plus three tables. Refresh = browser reload.
   No polling, no timers, no live bench. If the file is missing, unreadable or in an older format,
   the page says so and shows no numbers: it never fills a gap with a default. */

const COURT_FEED = "data/court.json";
const COURT_TZ = "America/Chicago";

function cEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const cIsN = v => typeof v === "number" && Number.isFinite(v);
function cStamp(ts) {
  return new Date(ts * 1000).toLocaleString("en-US", { timeZone: COURT_TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
function cAgo(ts, now) {
  const s = Math.max(0, Math.round(now - ts));
  if (s < 60) return "just now";
  if (s < 3600) return Math.round(s / 60) + " min ago";
  if (s < 86400) return (s / 3600).toFixed(s < 36000 ? 1 : 0) + " h ago";
  return (s / 86400).toFixed(s < 864000 ? 1 : 0) + " d ago";
}
const cPill = (cls, label) => `<span class="pill pill-${cls}"><span class="dot" aria-hidden="true"></span>${cEsc(label)}</span>`;
const C_VOTE = { PASS: ["done", "Pass"], REWORK: ["fail", "Rework"], VOID: ["idle", "Void"], NONE: ["idle", "No ruling"], OTHER: ["idle", "Other"] };
const C_LANE = { waiting: ["wait", "Waiting"], started: ["run", "Hearing started"], ruled: ["done", "Ruled"], void: ["stall", "Void, held for PI"],
  "not-granted": ["stall", "Queued, cert not granted"], missing: ["stall", "Queued, case dir missing"] };

/* The page contract: every number it prints must be present in the file. */
function courtValid(d) {
  if (!d || typeof d !== "object" || !cIsN(d.generated_at) || !d.counts || typeof d.counts !== "object") return false;
  const c = d.counts;
  return cIsN(c.district_pending) && cIsN(c.cert_gate) && cIsN(c.ruled_total)
    && (c.supreme_queue === null || cIsN(c.supreme_queue))
    && Array.isArray(d.district_pending) && Array.isArray(d.cert_gate) && Array.isArray(d.ruled_recent)
    && (d.supreme_queue === null || Array.isArray(d.supreme_queue));
}

function courtMissing(reason) {
  return `<section class="card"><div class="card-h"><h2>Docket data not published yet</h2></div>`
    + `<p class="empty">The Court page reads one file, <span class="mono">data/court.json</span>, written when a court event happens. `
    + `It could not be used${reason ? ` (${cEsc(reason)})` : ""}. No counts are shown rather than guessed.</p></section>`;
}

function courtStrip(d, now) {
  const c = d.counts, sup = c.supreme_queue;
  const lane = (label, n, sub, cls) => `<div class="cp-lane${cls ? " " + cls : ""}"><span class="cp-lbl">${label}</span>`
    + `<b class="cp-n num">${n == null ? "—" : n}</b><span class="cp-sub">${sub}</span></div>`;
  const unq = (d.flags && Array.isArray(d.flags.granted_not_queued)) ? d.flags.granted_not_queued : [];
  const warn = unq.length ? `<p class="cp-warn">⚠ ${unq.length} cert granted but not in the supreme queue: ${unq.map(x => `<span class="mono">${cEsc(x)}</span>`).join(", ")}. It will not be heard until the PI queues it.</p>` : "";
  return `<section class="card" aria-label="Docket pipeline"><div class="cp-strip">`
    + lane("District pending", c.district_pending, "awaiting a district hearing")
    + `<span class="cp-arr" aria-hidden="true">→</span>`
    + lane("Cert gate", c.cert_gate, "contested · awaiting PI")
    + `<span class="cp-arr" aria-hidden="true">→</span>`
    + lane("Supreme queue", sup, sup == null ? "lane not readable when published" : "granted · heard after district")
    + `</div>${warn}<p class="cp-asof">docket counts as of ${cEsc(cStamp(d.generated_at))} (${cEsc(cAgo(d.generated_at, now))}) · ${c.ruled_total} rulings on file</p></section>`;
}

function courtTable(title, n, head, rows, emptyMsg) {
  return `<section class="card"><div class="card-h"><h2>${cEsc(title)} · ${n}</h2></div>`
    + (rows.length ? `<table class="tbl cp-tbl"><thead><tr>${head.map(h => `<th>${cEsc(h)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`
      : `<p class="empty">${cEsc(emptyMsg)}</p>`) + `</section>`;
}

function courtRender(d, now) {
  now = now == null ? Date.now() / 1000 : now;
  const byId = {};
  d.ruled_recent.forEach(r => { if (r && r.id) byId[r.id] = r; });
  const day = iso => { const t = Date.parse(iso); return Number.isFinite(t) ? cStamp(t / 1000) : "—"; };
  const vote = v => { const m = C_VOTE[String(v || "NONE").toUpperCase()] || C_VOTE.OTHER; return cPill(m[0], m[1]); };

  const cert = d.cert_gate.map(id => { const r = byId[id];
    return `<tr><td class="mono">${cEsc(id)}</td><td>${r ? vote(r.vote) : ""} ${cPill("wait", "Awaiting PI cert decision")}</td><td>${r ? cEsc(day(r.date)) : "—"}</td></tr>`; });
  const supRows = (d.supreme_queue || []).map(e => { const m = C_LANE[e.state] || ["unk", String(e.state || "unknown")];
    return `<tr><td class="mono">${cEsc(e.id)}</td><td>${cPill(m[0], m[1])}</td></tr>`; });
  const supreme = d.supreme_queue === null
    ? `<section class="card"><div class="card-h"><h2>Supreme queue</h2></div><p class="empty">The supreme lane could not be read when this file was published. No count is shown rather than guessed.</p></section>`
    : courtTable("Supreme queue", d.counts.supreme_queue, ["Case", "State"], supRows, "Queue empty.");
  const recent = d.ruled_recent.map(r => `<tr><td class="mono">${cEsc(r.id)}</td><td>${vote(r.vote)}</td>`
    + `<td class="num">${cIsN(r.dissents) ? r.dissents : "—"}</td><td>${cEsc(day(r.date))}</td></tr>`);
  const pend = d.district_pending.length
    ? `<details class="cp-pend"><summary>Show the ${d.district_pending.length} district-pending case${d.district_pending.length === 1 ? "" : "s"}</summary><ul class="cp-ids">${d.district_pending.map(id => `<li class="mono">${cEsc(id)}</li>`).join("")}</ul></details>` : "";

  return courtStrip(d, now).replace(/<\/section>$/, () => pend + "</section>")
    + courtTable("Cert gate queue", d.counts.cert_gate, ["Case", "Status", "District ruling"], cert, "No contested rulings awaiting the PI.")
    + supreme
    + courtTable(`Recent rulings (newest ${d.ruled_recent.length} of ${d.counts.ruled_total})`, d.ruled_recent.length, ["Case", "Ruling", "Dissents", "Ruled"], recent, "No rulings on file.")
    + `<p class="foot">Public view: case ids, rulings, dissent counts and dates only. Individual judges' votes and reasoning are not published.</p>`;
}

async function courtBoot() {
  const root = document.getElementById("court"), asof = document.getElementById("asof");
  const btn = document.getElementById("reload");
  if (btn) btn.addEventListener("click", () => location.reload());
  let d = null, why = "";
  try {
    const r = await fetch(COURT_FEED + "?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) why = r.status === 404 ? "file not found" : "HTTP " + r.status;
    else d = await r.json();
  } catch (e) { why = "could not fetch or parse the file"; }
  if (d && !courtValid(d)) why = "the file is in an older format, from before the redesign";
  let html = null;
  if (courtValid(d)) {
    try { html = courtRender(d); } catch (e) { why = "the file could not be rendered"; if (typeof console !== "undefined") console.error(e); }
  }
  if (html != null) {
    root.innerHTML = html;
    asof.textContent = "Docket as of " + cStamp(d.generated_at) + " · " + COURT_TZ + " · reload for newer data";
  } else {
    root.innerHTML = courtMissing(why);
    asof.textContent = "No published docket";
  }
}
if (typeof document !== "undefined" && document.addEventListener) document.addEventListener("DOMContentLoaded", courtBoot);

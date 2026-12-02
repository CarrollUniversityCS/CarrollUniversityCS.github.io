# Hermes Fleet — Lean Control Room: build spec for a subagent

**Owner:** Jack Forden (PI). **Repo:** `CarrollUniversityCS/CarrollUniversityCS.github.io`, folder `agents/` (static GitHub Pages, no build step).
**Live site:** https://carrolluniversitycs.github.io/agents/
**Spec date:** Dec 2, 2026. Data figures quoted below are from the 12:35 PM CT sample and will drift; re-derive them, do not hard-code them.

This document replaces the earlier 150-line "Redesign prompt". That prompt asked for too much, and the site that followed it became an information-overload wall of text. **Your job is to build less, and make what remains readable in five seconds.** When this spec and your instincts disagree about adding something, do not add it.

---

## 0. How to work

1. Clone with `git clone --depth 1 https://github.com/CarrollUniversityCS/carrolluniversitycs.github.io` (use a generous timeout). Work only inside `agents/`. Do not touch the repo-root `index.html` or the sibling project folders.
2. Create branch `lean-control-room`. **Do not push to `main` and do not commit unless the PI says so.** The site is public and `main` deploys immediately.
3. Keep a backup of the three current files outside the repo for reference (`app.js`, `styles.css`, `index.html`).
4. No build tooling, no npm dependencies, no external fonts, CDNs, or images. Plain HTML/CSS/JS. System font stack.
5. Read-only site. No control may write state (see section 9).
6. Verify with the headless browser in section 12 before reporting done. Screenshots are part of the deliverable.

---

## 1. The problem, in the PI's words

> "The page feels like a wall of text. Nobody is reading all of this. I want something to maximally streamline my work and ensure visual clarity."

Also reported: **"View agent" buttons don't work.**

### 1.1 Diagnosis of "View agent" (already investigated — do not re-investigate)

- On the live build, `View agent` (an `<a href="#/agents/<id>">` in the Attention queue, `attentionItems()` in `app.js`) **does open the drawer for all 11 agents**. I tested every roster row programmatically; each drawer opened with correct content.
- What feels broken is the routing model: an agent link is `#/agents/<id>`, so `parseRoute()` sets `page = "agents"`. Clicking from Overview **silently swaps the page behind the drawer to Agents** (and `window.scrollTo(0,0)` fires on the page change). The user clicks a button on Overview, the page underneath changes, and a panel slides over a different page. That reads as "it didn't do what I clicked".
- Same pattern exists for `View project` (→ `#/projects/<id>`), `View docket` (→ `#/court/<id>`), and every `data-href` row.
- **Fix by design:** a drawer is an overlay, independent of the page behind it. See section 8.

---

## 2. Audit of leading industry and open-source dashboards

Goal of the audit: find what makes these glanceable, and steal only that. Sources are listed at the end of this section.

| Source | What it does that earns the glance | What we take |
|---|---|---|
| **Stephen Few, *Information Dashboard Design*** | A dashboard is a single screen, built to be monitored at a glance. Simplicity comes from **summarization and exception**, not completeness. The most important element is the largest and most prominent. Failure modes he lists: exceeding one screen, excess detail or precision, meaningless variety, poor context. | One screen per page. Summarize, then surface exceptions. One hero number. Round, don't over-specify. |
| **Esri dashboard authoring guidance** (summarizing Few) | Design for one audience; omit relevant-but-non-essential items because they distract; cap the number of visual elements at roughly seven. | **Element budget: ≤ 7 blocks per page.** |
| **Prefect UI dashboard** | Designed around one question: "What's the health of my system?" Surfaces recent-run summaries, **warnings for late/failed runs**, and an activity timeline. Left sidebar nav, light theme, state pills. | One question per page. Late/stalled warnings on top. Activity timeline. Light-first pill system. |
| **Dagster (asset health)** | **One health status per asset**, computed by taking the most elevated status among several components (materialization, freshness, checks). Shown everywhere as a badge that doubles as a quick report card; group/filter by it. | **One state per agent**, computed by precedence, shown identically everywhere. Never two pills for one agent. |
| **Airflow grid view** | A persistent strip of colored cells per task across recent runs, so recurring failures and duration trends are visible without opening anything. | A per-agent **timeline strip** of recorded events. |
| **Nomad UI jobs list** | Each job row carries a *visual representation of all allocation statuses* inline next to name and status. Searchable, sortable, filterable. | Each agent/project row carries a **tiny inline visual** (event strip), not a paragraph. |
| **Celery Flower workers** | One row per worker: alive/state, load, concurrency. No prose. | Roster rows are one line: name, state, doing-now, last active. |
| **Grafana best practices** | Reduce cognitive load; **meaningful color** (e.g., blue good, red bad, via thresholds); **hierarchical dashboards with drill-down** to the next level; browsing directed by links, not hunting. | Color only on status/data. Overview → row → drawer is the only navigation depth. |
| **GitHub Status** | Minimal; every component in one easy-to-scan list with one status each; incident history is the weak part (text-heavy). | List of components, one status each. Keep history out of the main view. |
| **Linear** (project hierarchy) | Calm density, strong typography, status icons, no decoration. | Typographic hierarchy does the work; whitespace over borders where possible. |

**Synthesis, in seven rules (these are the design contract):**

1. **One question per page.** Overview answers: *what is running, and what is stuck?* Nothing else competes with it.
2. **Biggest thing = most important thing.** The "running now" count is the largest element on the site.
3. **Exceptions above inventory.** Stuck items come before the full agent list. Idle things collapse into one line.
4. **One state per entity, same everywhere.** Precedence-based. One pill, one word, one color.
5. **A visual, then a line of words.** Every row = pill + name + one short line + a time. Full text is one click away, never the default.
6. **Color is for status and data only.** Structure is grey. No decorative accents.
7. **≤ 7 blocks per page, one screen at 1440×900 for Overview.** If a thing doesn't fit, it goes behind a click or it goes away.

### 2.1 Sources

- Stephen Few, "Why Most Dashboards Fail" (Perceptual Edge, 2007) — https://blogs.ischool.berkeley.edu/i247s13/files/2013/02/WhyMostDashboardsFail.pdf
- UXmatters, review of *Information Dashboard Design* — https://uxmatters.com/mt/archives/2007/04/book-review-information-dashboard-design.php
- Esri "Author effective dashboards" (cites Few) — https://sbcta-gis.sanbag.ca.gov/arcgis/help/en/portal/latest/use/author-effective-dashboards.htm
- Prefect dashboard docs — https://docs.prefect.io/orchestration/ui/dashboard
- Dagster asset health status — https://docs.dagster.io/guides/observe/asset-health-status
- Airflow 3 UI overview (Grid view) — https://airflow.apache.org/docs/apache-airflow/3.1.6/ui.html
- Nomad web UI, job list — https://developer.hashicorp.com/nomad/tutorials/archive/web-ui-workload-info
- Celery Flower — https://flower.readthedocs.io/en/latest/features.html
- Grafana dashboard best practices — https://grafana.com/docs/grafana/latest/visualizations/dashboards/build-dashboards/best-practices.md
- Better Stack, status page examples (GitHub Status) — https://betterstack.com/community/guides/incident-management/status-page-examples/

---

## 3. What to cut (be ruthless)

### 3.1 Pages
Current nav: Overview, Projects, Runs, Agents, Court, Judiciary, Activity (7).
**New nav (4):** `Overview`, `Agents`, `Court`, `Activity`.

| Removed page | Where its useful content goes |
|---|---|
| Projects | A compact "Projects" block on Overview (active projects only). Project detail = drawer. |
| Runs | Merged into Activity (finished work rows). Run detail = drawer. |
| Judiciary | Merged into Court (single court surface, single case count). |

Legacy hashes must not 404 — redirect: `#/projects*`→`#/overview`, `#/runs*`→`#/activity`, `#/judiciary*`→`#/court`, and a bare `#/agents/<id>` (old drawer form) → `#/agents/agent/<id>`.

### 3.2 Content removed outright
- The **Attention queue's 2–3 line explanations**, the "Evidence-backed exceptions only…" subtitle, and every `sub` paragraph under a card title.
- Every table column that is "not recorded" for most rows (Model, Tokens, Artifact state, Evaluation state, Report completeness card, Source ledger).
- The "Missing report" and "Report" columns as standalone columns (fold into a one-word reason on stuck rows).
- Full task prompts as row bodies anywhere. Full text lives only inside the drawer, collapsed.
- Verdict paragraphs, comma-run deliverable summaries as row bodies.
- The six-dimension court chips (not published; do not fake them).
- Any raw `[file]` or `[withheld]` token as visible text.
- The delegation tree as a prominent tab; it becomes a secondary "Hierarchy" toggle on Agents.

### 3.3 Parked (explicitly NOT in this build — the data does not exist yet)
These came from the old prompt. Do not build them, and do not add placeholders for them.

| Parked item | Why |
|---|---|
| Concurrency-over-time line chart | Daemon records no history of counts. Only event stamps exist. The event strip (section 5.4) is the honest substitute. |
| Token / cost columns, Tokens tab, per-model charts | `Tokens not recorded` / `model ?` on nearly every run. Needs publisher change. |
| Court queue lanes (Waiting→Deliberating→Decided), seat-bench diagram, live tally, deliberation timeline | Per-seat ballots and in-flight deliberation are not published. Showing them would invent data. |
| Spawn-tree canvas, Radar tab, trace waterfall, replay, goal→task checklist | No data model for them; large effort; low glance value. |
| Dark mode toggle | Optional, not requested. Skip unless trivial. |

One honest line at the foot of Overview is allowed: `Not yet recorded by the daemon: per-run tokens and cost, per-seat court votes.` Nothing more.

---

## 4. Information architecture and element budgets

### 4.1 Overview — one screen at 1440×900, ≤ 6 blocks

```
┌ sidebar ┬──────────────────────────────────────────────────────────────────┐
│ Hermes  │ Overview                          ● Live · 3 min ago  [Refresh] ⏸ │
│ Overview│ Sampled Dec 2, 12:35 PM · America/Chicago                         │
│ Agents  ├──────────────────────────────────────────────────────────────────┤
│ Court   │ [1] HERO                                                          │
│ Activity│   0            ▓▓▓▓░░░░░░░░░░ stacked bar of 11 agents            │
│         │   running now  ● Waiting 4  ● Stalled 1  ● Idle 6   (clickable)   │
│ Search  │   Nothing is executing right now.                                 │
│         │   Last real work 13.7 h ago · Driver last tick 9 s ago            │
│         ├──────────────────────────────────────────────────────────────────┤
│         │ [2] NEEDS A LOOK · 2                                              │
│         │  ● Stalled  WI Pace Tracker   Stalled 20 h · Report missing   ›  │
│         │  ● Waiting  Orchestration     Report missing · No progress 14 h ›│
│         ├────────────────────────────────┬─────────────────────────────────┤
│         │ [3] AGENTS (not idle)          │ [4] LAST 24 HOURS               │
│         │  ● Waiting on PI  Driver  …    │  Orchestration  ··  ▮▮▮▮▮▮      │
│         │  ● Waiting        Patch Watch  │  Patch Watch    ·         ▮     │
│         │  6 idle · CMP114, PI Scholar…  │  24h ago   18h   12h   6h  now  │
│         ├────────────────────────────────┼─────────────────────────────────┤
│         │ [5] PROJECTS (active)          │ [6] COURT                       │
│         │  name · pill · open · progress │  24 cases ruled  ▓▓▓▓▓▓▓▓▓▓░     │
│         │                                │  23 PASS · 1 REWORK   Open ›    │
└─────────┴────────────────────────────────┴─────────────────────────────────┘
```

Responsive: at ≤ 1100px blocks 3–6 stack to one column. At ≤ 860px the sidebar becomes a top bar.

### 4.2 Agents
Header counts → filter chips (`All · Running · Waiting · Stalled · Idle`, each with its count) + search → one-row-per-agent table → `List | Hierarchy` toggle. Table columns: **Agent** (name; kind muted below) · **State** (one pill) · **Doing now** (one line + muted short title) · **Last active** (relative; absolute in `title`). No other columns. Row click opens the drawer.
Optional P2: a 24 h event strip as a fifth column (Nomad-style inline visual).

### 4.3 Court
One surface, one count (section 7).
1. Hero: `24 cases ruled` + PASS/REWORK bar + `contested/appeal 4 · cert pending 0`.
2. Ladder line: `District (9 seats) → Cert (human gate) → Supreme (13 seats)` with case counts per bench. Static, three small boxes, no animation.
3. Latest ruling (from `court.json` → `public.case`): short title, result pill, time.
4. Recent rulings: 8 rows (`judiciary.cases` sorted by `ruled_at` desc): id · bench tag · result pill · tally if present (`2–2`) · relative time. "Show all 24" expander.
5. Precedent library (`court.json` precedents, 12): collapsed by default; one line each (`HEP-2026-001 · title · pill · date`).
Label gap once, in one line: `Per-seat ballots are not published.`

### 4.4 Activity
Header: `{n} real events · {m} idle check-ins hidden` (counts computed). Then a reverse-chronological list of **meaningful events only**, grouped by day. Each row: time · agent · state pill · one short line. Idle heartbeats are never listed — only counted. Empty state: `No real work recorded in the last 24 h` (not an empty box).

---

## 5. Component specs (Overview)

### 5.1 Hero
- Number = count of agents whose derived `state === "running"`. Font size **72px**, weight 700, `font-variant-numeric: tabular-nums`. It is the largest element on the site.
- Label `running now` beside/below it, 16px.
- One plain sentence:
  - `n > 0` → `1 agent is executing right now.` / `n agents are executing right now.`
  - `n === 0` → `Nothing is executing right now.`
- Stacked bar: one segment per state, flex-proportional to counts, 10px tall, rounded; segments have `title` ("4 waiting"). Legend items are buttons showing `dot + word + count`; clicking one navigates to Agents with that filter applied.
- Two meta facts, 13px muted:
  - `Last real work {ago}` — newest meaningful (non-heartbeat) dispatch event time.
  - `Driver last tick {ago}` — driver agent's `last_activity_at`.
- **Freshness is separate from activity.** The header badge says how old the *sample* is. The hero says how old the last *real work* is. Never merge them.

### 5.2 Needs a look
- Header: `Needs a look · {n}`. If `n === 0`: a single calm green line `Nothing is stuck.`
- One row **per agent**, not per rule. Row = state pill · agent name · reasons joined by ` · ` · last-active relative time · chevron. Whole row opens that agent's drawer.
- Reasons (short, ≤ 28 chars each), computed:
  - `Stalled {span}` — agent `stalled` (no event > `thresholds_s.stalled` and not waiting on PI)
  - `Report missing` — `agent.report.state === "missing"`
  - `No progress in {span}` — active project, `open_tasks > 0`, and `last_progress_at` null or older than `thresholds_s.not_advanced`
  - `Rework needed` — latest court case or a project's `court_ref.disposition === "rework"`
- Plus, only if the data is Stale (not merely Delayed): one row `Data is stale · sampled {ago}` with no drawer.
- Sort: stalled first, then most reasons, then oldest activity. Show at most 6, then a `+ n more` link to Agents filtered to Stalled.
- No sentences. No explanations of the rule (the glossary has it).

### 5.3 Agents block (Overview)
- Rows for agents whose state is not `idle`, ordered `running → stalled → waiting`.
- Each row: pill · name · doing-now line (section 6.3) · last-active. Click → drawer.
- Footer row (one line): `6 idle · CMP114, PI Scholar, OS Lit, Listing Audit, Research, Toce` → link to Agents filtered Idle. Truncate the name list at ~60 chars with `+n`.
- If there are no non-idle agents: `All agents idle.`

### 5.4 Last 24 hours (event strip)
Built **only** from `fleet.json → dispatch[]` (each has `at`, `target`, `state`, `kind`, `meaningful`). This is the honest replacement for the parked concurrency chart.
- One row per `target` that has at least one event in the window; label at left (name), track at right.
- Window: `[sampled_at − 24h, sampled_at]`. X = `(at − start)/(24h)`, rendered as `left: N%`.
- Marks (10×18 px rounded rects, positioned absolutely):
  - `DONE` → blue-ish `--st-done`
  - `WAITING`/`RUNNING` (queued/open) → amber / green per pill color
  - `STALLED` → orange
  - heartbeat (`kind==="heartbeat"`) → 2×10 px light grey tick, lower opacity
- Faint vertical gridlines every 6 h (CSS `background-size: 25% 100%`). Axis labels under the track: `24 h ago · 18 h · 12 h · 6 h · sample` (12px muted).
- `title` on each mark: `12:19 PM · Finished` (state word only; **no task text**).
- Header line (the insight): if the newest meaningful event is older than 6 h → `No real work recorded in the last {span}. Only idle check-ins since.` Otherwise `{n} real events in the last 24 h.`
- Footer note, 12px muted, exactly: `Each mark is an event the daemon recorded. Gaps mean nothing was recorded.` Do not interpolate or draw lines between marks.
- Empty state if no dispatch events in window: `No activity recorded in the last 24 h.`

### 5.5 Projects block
Active projects only (`projects[].kind === "active"`). Standby project agents appear solely in the idle summary line.
Row = project name · agent-state pill (state of `agent_id`) · `{n} open` · `progress {ago}` or `no progress recorded` · result pill: `Report in` (deliverable_state `produced`), `No report` (`not_produced`), blank otherwise · court pill if `court_ref`. Row → project drawer. Never show a percentage.

### 5.6 Court block
`{cases} cases ruled`, PASS/REWORK stacked bar with counts, link `Open Court ›`. Source: `judiciary.json` (section 7).

---

## 6. Data and state model (reuse; do not rewrite)

### 6.1 Reuse the existing model
Lines 1–239 of the current `app.js` (utils, vocabulary maps, `S`, `load`, `buildModel`, `freshNow`) are sound. **Keep them.** Make only these edits: replace `GLOSSARY` (section 10), replace the `S` object (section 8), drop the `COURT_PUBLIC_DETAIL` constant, and call `derive(S.M)` right after `buildModel()` in `load()`. Everything from `/* shared bits */` onward (render code) is replaced.

Data files in `agents/data/` (all `sampled_at` epoch seconds):
- `fleet.json` (`fleet.v2`): `agents[]` (id, display, kind, role, status, waiting_on_pi, open_tasks, last_activity_at, last_activity_age_s, gist, substate, report{state,at,…}), `projects[]`, `dispatch[]`, `summary`, `meta.thresholds_s`
- `worklog.json` (`worklog.v2`): `runs[]`, `child_reports[]`, `deliverables[]`
- `court.json` (`court.v2`): `public.case`, `public.dispositions[]` (12 precedents), `precedents_total`
- `judiciary.json` (`judiciary-v1`): `tiers[]`, `cases[]` (24), `stats{cases_ruled, cert_pending, contested_or_appeal}`, `finality`

### 6.2 One state per agent — `derive(M)`
Add after `buildModel`. Precedence, highest first:

```js
function derive(M) {
  M.agents.forEach(a => {
    a.state =
      a.stalled                                  ? "stalled" :   // derived upstream: open work, silent > threshold, not on PI
      a.waiting_on_pi                            ? "waiting" :   // PI flag always wins over running/idle
      ["running","waiting","idle"].includes(a.agent_state) ? a.agent_state : "unknown";
  });
  M.counts = { running:0, waiting:0, stalled:0, idle:0, unknown:0 };
  M.agents.forEach(a => M.counts[a.state]++);
  const real = M.disp.filter(f => f.meaningful);
  M.lastRealAt = real.length ? Math.max(...real.map(f => f.at)) : null;
  M.hbCount = M.disp.length - real.length;
  M.driverTickAt = M.agentById.driver?.last_activity_at ?? null;
  // court: single source of truth for case counts = judiciary.json
  const cs = (S.raw.judiciary?.cases || []).map(c => ({ ...c, at: Date.parse(c.ruled_at) / 1000 })).sort((a,b)=>b.at-a.at);
  M.cases = cs;
  M.caseStats = { total: cs.length, pass: cs.filter(c=>c.vote==="PASS").length, rework: cs.filter(c=>c.vote==="REWORK").length,
                  byBench: { district: cs.filter(c=>c.bench==="district").length, supreme: cs.filter(c=>c.bench==="supreme").length },
                  stats: S.raw.judiciary?.stats || null };
}
```

Pill rules (single pill, never two):
`running`→ green "Running" · `waiting`→ amber "Waiting on PI" if `waiting_on_pi` else "Waiting" · `stalled`→ orange "Stalled" · `idle`→ grey "Idle" · `unknown`→ grey "Unknown". Dot + word, never color alone.

**Expected values for validation against the 12:35 PM sample** (re-check against whatever data is current):
running **0** · waiting **4** (Default Agent, Fleet Driver, Orchestration, Patch Watch) · stalled **1** (WI Pace Tracker) · idle **6** · total 11.
Note for the PI: this makes "running now" read **0** even while the driver ticks every few seconds, because the driver carries the PI-wait flag. That is the rule requested in the old prompt (one agent, one state). Surface the driver tick in the hero meta line so the page still shows the machine is alive. Flag this to the PI in your report as a decision they may want to revisit.

### 6.3 "Doing now" line (`doing(a)`)
Never paste a prompt. Build from structured fields, then add an optional short title.

| state | main line | muted sub-line |
|---|---|---|
| running | `Running a task` (or `Running · current step not recorded` if no title) | `taskTitle(a.gist)` |
| stalled | `Silent for {span(age)}` + ` · {n} open` | `taskTitle` |
| waiting + PI | `Waiting on PI` + (`open_tasks` ? ` · {n} open` : "") | `taskTitle` |
| waiting | `{n} open · next dispatch pending` | `taskTitle` |
| idle | `Idle since {HH:MM}` (same day) or `{Mon D, HH:MM}`; if no activity: `Idle · no activity recorded` | — |

`taskTitle(gist)` — a **label**, not a summary:
```js
const clip = (s, n = 72) => { s = String(s||"").trim(); if (s.length <= n) return s;
  const c = s.slice(0, n), i = c.lastIndexOf(" "); return c.slice(0, i > 40 ? i : n).replace(/[,;:(\s]+$/, "") + "…"; };
function taskTitle(g) {
  if (!g || /\[withheld\]/.test(g)) return "";
  const m = /[“"]([^”"]+)/.exec(g); let t = m ? m[1] : g;
  if (/^(idle|reported idle)/i.test(t)) return "";
  t = t.split(/(?<=[.!?])\s/)[0].replace(/\[file\]/g, "file").replace(/\s+/g, " ");
  return clip(t);
}
```
Rules: first sentence only; cut on a word boundary; the full text appears only in the drawer, inside a collapsed `Full task text` expander. No `[file]`/`[withheld]` ever visible.

### 6.4 Honesty rules (carry over, but keep them silent)
- Never render `0` for something unrecorded; omit it or say `not recorded` once in a drawer.
- Never interpolate between events.
- Never invent a percentage.
- Never show tokens or cost.
- Never show PI-gate titles, options, or recommendations. `Waiting on PI` is a bare label.

---

## 7. Reconciling the case counts (the 12-vs-24 bug)

Root cause: two different things were both called "cases". `court.json` holds the **HEP precedent library (12 entries)**; `judiciary.json` holds **every ruling (24: 23 supreme + 1 district)**.
**Definitions to ship (put them in the UI as one-line captions):**
- `Cases ruled` = `judiciary.cases.length` (all benches). This is the headline number everywhere (Overview, Court).
- `Precedents on file` = `court.public.dispositions.length` — "rulings filed to the HEP library". Always labeled as precedents, never as cases.
- PASS/REWORK bar uses `judiciary.cases[].vote`. Do not mix with precedent verdicts (they include `NONE`).
- Tier counts in the ladder sum to `Cases ruled` (`byBench.district + byBench.supreme`; cert holds 0 and is shown as `0 waiting` from `stats.cert_pending`).
If `byBench` does not sum to `total` (a bench value outside district/supreme), show the remainder as `Other` rather than dropping it.
Include a unit-style assertion in your verification script that the displayed numbers sum.

---

## 8. Routing and drawer (fixes "View agent")

Hash format:
- Pages: `#/overview`, `#/agents`, `#/court`, `#/activity`
- Drawer overlay on **whatever page is current**: `#/<page>/<type>/<id>`, `type ∈ {agent, project, event, case, prec}`, id URL-encoded.
  Example: `#/overview/agent/child%3Awi-pace-tracker`

```js
const openHref = (type, id) => `#/${S.route.page}/${type}/${encodeURIComponent(id)}`;
function parseRoute() {
  const h = (location.hash || "").replace(/^#\/?/, "").split("/");
  let page = h[0];
  const legacy = { projects: "overview", runs: "activity", judiciary: "court" };
  if (legacy[page]) { location.replace("#/" + legacy[page]); return; }
  if (!["overview","agents","court","activity"].includes(page)) page = "overview";
  let type = h[1] || null, id = h[2] ? decodeURIComponent(h[2]) : null;
  if (type && !id && page === "agents") { id = decodeURIComponent(type); type = "agent"; }   // old #/agents/<id>
  S.route = { page, type, id };
}
```
Rules:
- Opening a drawer **never changes the page behind it, never scrolls to top.** `window.scrollTo(0,0)` only when the *page* changes.
- Close = `×`, `Esc`, or backdrop click → `location.hash = "#/" + page`. Restore focus to the element that opened it.
- Dimmed backdrop (rgba, 40%). Drawer width 440px (full width < 560px). `role="dialog"`, `aria-modal="true"`, labelled by its title; focus moves into it on open; `Tab` is trapped inside.
- A missing id shows `Not found in the current sample.` with a close button. Never a blank panel.
- Rows are clickable via `data-href` **and** contain a real `<a href>` on the name for keyboard and middle-click use.
- Auto-refresh (60 s) re-renders the view but must **preserve**: open drawer, window scroll, focused input and caret, and open expanders. Keep expander state in `S.ui.expanded` keyed by id (do not rely on native `<details>` state).

### Drawer content — adds information, never repeats the row
- **agent:** title; state pill; fact list (Last active, Open tasks, Report state as one word, Parent→link, Children→links); `Full task text` expander (the full `gist`, `withheld` shown as `Withheld for privacy`); optional 24 h event strip for just that agent.
- **project:** title; agent pill (link to agent drawer); open tasks; last progress; deliverable state; `Latest report` expander (full deliverable title text); court ruling pill if any.
- **event:** agent link; time absolute + relative; state pill; attempts if present (`attempt 0/3`); `Full task text` expander.
- **case:** id; bench tag; result pill; tally `pass–rework` only if both numbers exist, else `Tally not published`; counts only — **no seat ids**; flags as small tags (`Appeal required`, `Overturned precedent`, `Random appel`) when true; ruled time.
- **prec:** cite; date; title; ruling pill.
No drawer shows file paths, channels, or gate content.

---

## 9. Read-only and public-safety (non-negotiable)
- No buttons implying action: no approve/reject/pause/resume/retry/dispatch/kill/answer. Allowed controls: open/close drawer, filter, search, sort, expand/collapse, **Refresh** (re-fetches JSON in this browser), **Pause auto-refresh** (client-side only), `⌘K/Ctrl K` palette.
- No forms, no `POST`, no `fetch` except `GET` of the four relative `data/*.json` files.
- No PI-gate titles/options/recommendations/instructions in any view, drawer, or tooltip. `Waiting on PI` only as a label.
- No Discord channel names, kill-switch paths, state-file paths, or posting instructions anywhere. Before finishing, grep the rendered DOM text and the JSON for `discord`, `channel`, `/home`, `/root`, `kill`, `state.json`, and fix any hit in the front end (flag, don't fix, hits that originate in the published JSON — the publisher is the security boundary and is out of scope).
- Remember: the existing JSON already publishes task prompt text (`gist`). You are not changing the publisher; you are only moving that text behind an expander. Report this to the PI as a residual public-exposure item.

---

## 10. Visual system

Keep the current status-pill language (the PI's audit called it the strongest part of the site). Keep the ⌘K palette look. Restyle everything else to be calmer.

**Tokens (CSS variables in `:root`):**
```
--bg:#f7f8fa; --card:#fff; --ink:#111827; --ink2:#4b5563; --mute:#6b7280; --line:#e5e7eb; --line2:#f0f2f5;
--accent:#1f4fd8;                     /* clickable things only: links, focus ring, active nav */
--st-run:#1a7f4b;  --st-run-bg:#e6f4ec;     /* Running */
--st-wait:#9a6a00; --st-wait-bg:#fdf3dc;    /* Waiting */
--st-stall:#b4540a;--st-stall-bg:#fdeadb;   /* Stalled */
--st-fail:#b3261e; --st-fail-bg:#fbe7e5;    /* Failed / Rework */
--st-done:#2b5fb0; --st-done-bg:#e8eefb;    /* Finished / Pass */
--st-idle:#5b6472; --st-idle-bg:#eef0f3;    /* Idle / unknown */
```
- Font: `system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif`. Mono (`ui-monospace…`) only for ids/timestamps in the drawer. **No monospace body text.**
- Scale: page title 22px/600 · hero number 72px/700 · section heading 15px/600 · body 14px/1.5 · row text 13.5px · meta 12px (never smaller) · all numbers `tabular-nums`.
- Spacing: 4px unit; card padding 16–20px; 16px between cards; rows 44px min height.
- Cards: white, 1px `--line` border, 10px radius, **no shadows** (drawer excepted).
- Pills: `dot + word`, tinted background, 12px/600, same markup everywhere.
- Motion: ≤ 200ms opacity/transform only; honor `prefers-reduced-motion`. No animation on data.
- Contrast: WCAG AA for text and for pill text on its tint. Check with a script, not by eye.
- Focus ring: 2px `--accent` outline, visible on every interactive element.

**GLOSSARY** (sidebar `How to read statuses`, collapsed by default, 5 entries, each ≤ 14 words):
Running — Executing a step right now. · Waiting — Has work queued or is waiting on the PI; nothing is executing. · Idle — No active or queued work recorded. · Stalled — Open work, no activity for over 30 minutes, not waiting on the PI. · Live/Stale — How old the last data sample is, not whether agents are busy.

---

## 11. Copy rules (the anti-wall-of-text rules)

1. A row's body is **at most one line** (≈ 90 chars). A secondary muted line is allowed only for a short task label.
2. No sentence may end in a truncating `…` as a row's *primary* content. A clipped task *label* (muted, secondary) may.
3. Plain verbs: `Waiting`, `Stalled`, `Finished`, `Queued`. Not `Awaiting PI disposition per schema`.
4. Times: relative in rows (`3 min ago`, `13.7 h ago`), absolute on hover and in the drawer. One time zone (`America/Chicago`, labeled once in the header).
5. Every list header leads with a count (`Needs a look · 2`, `12 idle check-ins hidden`).
6. Empty states are one calm line, never an empty box and never a wall of `not recorded`.
7. Sentence case everywhere. No ALL-CAPS except 11px section labels if needed.

---

## 12. Verification (required; include evidence in your report)

Headless Chrome is available in the sandbox (`/usr/bin/google-chrome`; Python `playwright` is installed). Serve with `python3 -m http.server 8000` from the `agents/` folder.

1. **Render check at 1440×900, 1280×800, 390×844.** Save PNGs: overview (no drawer), overview + agent drawer, agents, court, activity.
2. **10-second test (Overview, 1440×900, no scrolling):** the running count, the three other counts, the Needs-a-look rows, and the 24 h strip are all visible in the first screen.
3. **"View agent" regression:** from Overview click every Needs-a-look row and every Agents-block row; assert `location.hash` starts `#/overview/agent/`, the drawer is open, `#page-title` is still `Overview`, and `window.scrollY` is unchanged. Then press `Esc` and assert the hash returns to `#/overview` and focus returns to the clicked row.
4. **Refresh stability:** open a drawer, scroll, type in the Agents search box, trigger `load()` twice; assert drawer, scroll, caret and value survive.
5. **Numbers:** compute from the raw JSON in the test and assert equality with the DOM: running/waiting/stalled/idle counts, sum = agent count, `cases ruled` = `judiciary.cases.length`, PASS+REWORK(+other) = total, per-bench sum = total.
6. **Text audit:** assert no DOM text matches `/\[file\]|\[withheld\]|model \?|not recorded.*not recorded/i`; assert no row/card text node > 160 chars outside the drawer's expanders; assert no `…` ends a primary row line.
7. **Public-safety grep** (section 9) over `document.body.innerText` after visiting every page and opening one drawer of each type.
8. **Keyboard:** Tab reaches nav, chips, rows, drawer close; focus is trapped in the drawer; `Esc` closes; ⌘K/Ctrl-K opens the palette.
9. **No console errors**, no failed requests, no horizontal scrollbar at 1280px.
10. **Stale/failed states:** simulate by overriding `fetch` to return an old `sampled_at` and a 500 for one file; confirm the badge goes amber/red with the exact age, the banner is one line, and the page still renders (a card with `Data unavailable` for the failed source, not a blank page).
11. **Contrast** script for all pill color pairs and body text ≥ 4.5:1.

---

## 13. Deliverables
1. Modified `agents/index.html`, `agents/app.js`, `agents/styles.css` on branch `lean-control-room` (uncommitted unless told otherwise).
2. The PNG screenshots from step 12.1 plus a one-paragraph test log.
3. A short report (≤ 25 lines) containing: what was cut; the final line counts of `app.js` and `styles.css` (target: each materially smaller than today's 84 KB / 18 KB); any spec deviations with reasons; the two flags below.

**Flags to raise with the PI in the report (do not silently decide):**
- "Running now" reads 0 under the one-state rule because the driver carries the PI-wait flag. Offer the alternative (treat PI-wait as a *tag* on a running agent) and let the PI choose.
- Task prompt text is still published in the JSON; this build only hides it behind expanders. A publisher change (≤ 140-char derived summary per event) is the real fix and lives in the private `marbury` repo — out of scope here.

---

## 14. Publisher wish-list (out of scope; for the PI's later work)
To unlock the parked features without inventing data, the daemon/publisher would need to emit: a per-tick `counts` history (running/waiting/idle/stalled) for a real concurrency chart; a ≤140-char `summary` per event/run; `current_step` + `started_at` per running agent; `model`, `tokens_in`, `tokens_out`, `cost` per run; per-seat vote events `{seat, vote, at}` and case `stage` (`waiting|deliberating|decided`) for court queues and a bench view; `generated_at`, `source_sampled_at`, `schema_version`, `sample_interval_seconds`, `completeness` freshness metadata.
# BRIEF: Add a "Judiciary" tab to the Fleet Control Room dashboard

## Goal
The fleet now runs a three-tier LLM judiciary (District bench of 9 free-tier model
seats → Supreme bench of 13 incl. paid seats → human PI gate). Add ONE new tab that
visualizes this judicial process using the already-generated data file
`agents/data/judiciary.json`. The PI (a CS professor) wants the whole ladder visible
at a glance on his phone.

## Repo & files
- Work ONLY in this repo: `agents/` (static vanilla-JS shell; no build step, no
  external assets, no npm, no CDN — everything self-hosted, GitHub Pages).
- `agents/index.html` — shell with `<nav class="nav">` containing
  `<a href="#/court" data-page="court">Court</a>` etc. Add
  `<a href="#/judiciary" data-page="judiciary">Judiciary</a>` AFTER the Court link.
- `agents/app.js` — hash-router SPA. Route parse at `const h = (location.hash||"")...`
  (~line 702), renderers `renderOverview/renderCourt/...` (renderCourt ~line 677),
  dispatch in `renderView()` (~line 749), palette items `PAL.items` (~line 789).
  Study these patterns FIRST and mirror them exactly (same helpers they use for
  escaping, pills, sections, the drawer via `[data-open]` delegation).
- `agents/styles.css` — append a `jdy-*` namespaced block; reuse existing CSS vars.
- `agents/data/judiciary.json` — READ-ONLY input (regenerated server-side; do NOT
  hand-edit or commit changes to it).

## judiciary.json shape (schema "judiciary-v1")
{
  "tiers": [{"name":"District","seats":["chief",...],"cost":"$0 (free-tier weights)","role":"..."},
            {"name":"Supreme","seats":[13 ids],"cost":"Claude 4h window + Copilot premium","role":"..."},
            {"name":"PI (constitution)","seats":[],"cost":"human","role":"Public acts..."}],
  "finality": {"version":"v0-pilot","max_dissents":0,"confident_dissent_floor":0.7,
               "max_criterion_spread":2,"min_cast":4,"flags_contest":true,"random_appel_every":5},
  "seats": [{"id","title","tier":1|2,"model","provider","bench"}, ...],   // 13 seats
  "cases": [{"id","bench":"district"|"supreme","vote":"PASS"|"REWORK",
             "tally":{"pass","rework","cast","seated","threshold"},
             "settled":true|false|null,"appeal_required":bool,"reasons_count":int,
             "random_appel":bool,"dissent_seats":["functionalist",...],
             "overturning_precedent":bool,"ruled_at":"ISO"}, ...],        // newest last
  "stats": {"cases_ruled","district_final","contested_or_appeal"},
  "_generated": "ISO"
}
Treat every field as possibly-null. `settled:null` = ruled before the finality
mechanism existed (render as "legacy").

## Page spec (top → bottom, single scroll column, phone-first)
1. **PI banner** (gold border): "Nothing becomes real without the PI — public acts,
   people-affecting decisions, irreversible writes are never delegated."
2. **Ladder diagram**: three horizontal bands District → Supreme → PI with arrows
   "finality test passes → FINAL" (down-left) and "contested → appeal" (up-right);
   show live seat counts per band from tiers[]. Pure CSS/flex boxes (no SVG needed),
   District band tinted green (free), Supreme tinted amber (paid window), PI gold.
3. **Finality rules card**: the six numeric conditions from finality{} as chips
   (e.g. "0 dissents allowed", "conf floor 0.7", "spread ≤ 2", "min 4 cast",
   "flags contest", "1-in-5 random appel") + finality.version badge.
4. **Benches**: seat cards grouped tier-1 / tier-2 — title, model, provider chip
   (free vs paid color-coded), bench membership.
5. **Docket**: newest-first table/list of cases[]: id, bench pill, vote pill
   (PASS green / REWORK amber), tally "5–1 / 6 cast", status pill:
   FINAL (settled=true) / CONTESTED→APPEAL (settled=false) / LEGACY (null);
   dissent seat names small; random_appel cases get a 🎲 marker;
   overturning_precedent a ⚡ marker. Clicking a case opens the existing drawer
   pattern (optional — only if trivial with current drawer API).
6. **Stats strip**: cases_ruled / district_final / contested_or_appeal +
   "_generated" as last-refresh line.

## Hard walls (not-allowed list)
- NO new external resources (fonts, CDNs, images, libraries).
- DO NOT modify data/*.json contents or the other tabs' behavior/route handling
  (index.html gains exactly one nav line; app.js changes are additive: one route
  case, one renderJudiciary(), one palette entry; styles.css additive block only).
- NO secrets, no paths, no prose from case files anywhere (data is already
  sanitized; don't invent richer fetches).
- No commits to branches other than current; message: `agents: judiciary tab`.

## Verification contract (ALL must pass before reporting done)
1. `node --check agents/app.js` → exit 0. (node.exe:
   C:/Users/jforden/AppData/Local/hermes/tools/node-26.12.1-win32-x64/node.exe)
2. `git -C <repo> diff --stat HEAD~1 HEAD` shows changes ONLY in
   agents/index.html, agents/app.js, agents/styles.css (NOT under agents/data/).
3. grep index.html for `data-page="judiciary"` → exactly 1 hit.
4. Load test without a browser: `node -e "JSON.parse(require('fs').readFileSync('agents/data/judiciary.json'))"` → ok.
5. Committed with the specified message (push not required; a daemon auto-pushes).

## Report-back (MANDATORY — end your final answer with exactly this fenced block)
```REPORT
{"objective_id":"judiciary-tab-v1","outcome":"done|blocked|partial","summary":"1-3 sentences","artifacts":["paths"],"claims":["falsifiable statements"]}
```

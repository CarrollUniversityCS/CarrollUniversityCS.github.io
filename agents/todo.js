/* Loads once, renders once. No timers, no polling. */
(function () {
  "use strict";

  var SOURCES = ["court", "fleet", "worklog", "judiciary"];
  var DONE_LIMIT = 20;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Accepts epoch seconds or ISO strings; returns epoch seconds or null.
  function toSec(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") return v;
    var t = Date.parse(v);
    return isNaN(t) ? null : t / 1000;
  }

  function age(v) {
    var s = toSec(v);
    if (s == null) return "time unknown";
    var d = Math.max(0, Date.now() / 1000 - s);
    if (d < 90) return "just now";
    if (d < 3600) return Math.round(d / 60) + " min ago";
    if (d < 86400) return Math.round(d / 3600) + " h ago";
    return Math.round(d / 86400) + " d ago";
  }

  function stamp(v) {
    var s = toSec(v);
    return s == null ? "" : new Date(s * 1000).toLocaleString();
  }

  function clip(s, n) {
    s = String(s == null ? "" : s).replace(/\s+/g, " ").trim();
    return s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s;
  }

  function fetchJson(name) {
    return fetch("data/" + name + ".json", { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error(name + " " + r.status);
      return r.json();
    });
  }

  function tallyText(c) {
    var t = c && c.tally;
    if (!t || t.pass == null || t.rework == null) return "";
    return t.pass + " pass, " + t.rework + " rework";
  }

  function courtName(bench) {
    if (bench === "supreme") return "Top court";
    if (bench === "district") return "District court";
    return "Court";
  }

  function buildTodo(D) {
    var groups = { pi: [], work: [], wait: [] };
    var jud = D.judiciary || {};
    var cases = jud.cases || [];
    var byId = {};
    cases.forEach(function (c) { byId[c.id] = c; });

    // Needs the PI: contested district rulings awaiting an appeal decision.
    cases.forEach(function (c) {
      if (c.cert_status !== "pending") return;
      var t = tallyText(c);
      groups.pi.push({
        id: c.id,
        what: "District court ruled " + (c.vote || "(no vote recorded)") + (t ? " (" + t + ")" : "") +
          " but the ruling is contested; it waits for your decision on whether to send it to the top court.",
        who: "You",
        at: c.ruled_at, label: "since"
      });
    });

    // Appeal granted, waiting for the top court.
    var granted = {};
    cases.forEach(function (c) { if (c.cert_status === "granted") granted[c.id] = true; });
    ((jud.supreme_queue || {}).items || []).forEach(function (q) { granted[q.id] = q.state || true; });
    Object.keys(granted).forEach(function (id) {
      var c = byId[id];
      groups.work.push({
        id: id,
        what: "Appeal granted; waiting for the top court to take it up.",
        who: "Top court",
        at: c && c.ruled_at, label: "since"
      });
    });

    // In-progress runs from the work log.
    var wl = D.worklog || {};
    var fleet = D.fleet || {};
    var agentsById = {};
    (fleet.agents || []).forEach(function (a) { agentsById[a.id] = a; });
    var listedByProject = {};
    (wl.runs || []).forEach(function (r) {
      if (!r.in_progress) return;
      if (r.kind !== "driver_task" && r.kind !== "one_shot") return;
      var parent = agentsById[r.parent_id];
      var who = r.agent || "Unassigned";
      var at = r.started_at || r.last_event_at;
      var label = r.started_at ? "since" : "last activity";
      if (r.project_id) listedByProject[r.project_id] = (listedByProject[r.project_id] || 0) + 1;
      var what = r.kind === "one_shot"
        ? "Session running now" + (r.summary && r.summary !== "running" ? ": " + clip(r.summary, 200) : ".")
        : clip(r.summary, 220) || "In progress (no description recorded).";
      if (r.kind === "driver_task" && r.stalled) what += " (looks stuck)";
      groups.work.push({ id: r.name || r.id, what: what, who: who, at: at, label: label, parent: parent });
    });

    // Open tasks per project that the work log doesn't itemise.
    (fleet.projects || []).forEach(function (p) {
      var open = Number(p.open_tasks) || 0;
      var rest = open - (listedByProject[p.id] || 0);
      if (rest <= 0) return;
      var a = agentsById[p.agent_id];
      var lu = p.latest_update || {};
      groups.wait.push({
        id: p.name || p.id,
        what: rest + (listedByProject[p.id] ? " more" : "") + " open " + (rest === 1 ? "task" : "tasks") +
          " (individual tasks are not listed in the data)." +
          (p.objective ? " Current focus: " + clip(p.objective, 160) : ""),
        who: (a && a.display) || p.name || p.id,
        at: lu.at || p.last_progress_at, label: "last update"
      });
    });

    // Cases waiting for a first ruling.
    (jud.pending || []).forEach(function (p) {
      var staged = p.state === "staged";
      groups.wait.push({
        id: p.id,
        what: (staged ? "Staged, not yet lined up for a ruling" : "Lined up for a district-court ruling") +
          (p.evidence === true ? "; evidence attached." : p.evidence === false ? "; no evidence attached yet." : "."),
        who: "District court",
        at: p.updated, label: "updated"
      });
    });

    return groups;
  }

  function caseSoWhat(c, title) {
    var court = courtName(c.bench);
    var t = tallyText(c);
    var head = court + " ruled " + (c.vote || "(no vote recorded)") + (t ? " (" + t + ")" : "");
    var tail = "";
    if (c.cert_status === "pending") tail = "; the ruling is contested and waits for your decision on an appeal.";
    else if (c.cert_status === "granted") tail = "; an appeal was granted, so the top court decides next.";
    else if (c.cert_status === "denied") tail = "; you declined an appeal, so the district ruling stands.";
    else if (c.bench === "district" && c.settled === true) tail = "; the ruling is final.";
    else if (c.bench === "district" && c.settled === false) tail = "; the ruling is not marked final.";
    else tail = ".";
    return { id: c.id, what: title ? clip(title, 200) : "", so: head + tail, at: c.ruled_at };
  }

  function buildDone(D) {
    var items = [];
    var jud = D.judiciary || {};
    var court = D.court || {};
    var titles = {};
    if (court.case && court.case.id) titles[court.case.id] = court.case.title;

    (jud.cases || []).forEach(function (c) { items.push(caseSoWhat(c, titles[c.id])); });

    var wl = D.worklog || {};
    (wl.runs || []).forEach(function (r) {
      if (r.in_progress || r.outcome !== "completed") return;
      var isSession = r.kind === "one_shot";
      var sum = clip(r.summary, 220);
      items.push({
        id: r.name || r.id,
        what: "",
        so: (isSession ? "Session ended" : "Task completed") + (r.agent ? " (" + r.agent + ")" : "") +
          (sum ? ": " + sum : "."),
        at: r.last_event_at
      });
    });

    var seen = {};
    (wl.child_reports || []).forEach(function (c) {
      if (c.outcome !== "done") return;
      seen[toSec(c.at)] = true;
      items.push({
        id: c.child + " report",
        what: "",
        so: c.child + " reported done" + (c.gist ? ": " + clip(c.gist, 240) : "."),
        at: c.at
      });
    });
    (wl.deliverables || []).forEach(function (d) {
      if (seen[toSec(d.at)]) return;
      items.push({
        id: (d.agent || "Agent") + " " + (d.kind || "deliverable"),
        what: "",
        so: "Delivered" + (d.title ? ": " + clip(d.title, 240) : "."),
        at: d.at
      });
    });

    items = items.filter(function (i) { return toSec(i.at) != null; });
    items.sort(function (a, b) { return toSec(b.at) - toSec(a.at); });
    return items.slice(0, DONE_LIMIT);
  }

  function sinceCell(item) {
    var c = el("span", "since", item.label ? item.label + " " + age(item.at) : age(item.at));
    if (item.at != null) c.title = stamp(item.at);
    return c;
  }

  function renderTodo(groups) {
    var root = document.getElementById("todo");
    root.textContent = "";
    var total = groups.pi.length + groups.work.length + groups.wait.length;
    document.getElementById("todo-count").textContent = total ? "(" + total + ")" : "";
    if (!total) {
      root.appendChild(el("p", "empty", "Nothing open right now."));
      return;
    }
    [
      ["Needs your decision", groups.pi],
      ["Being worked on", groups.work],
      ["Waiting in line", groups.wait]
    ].forEach(function (g) {
      if (!g[1].length) return;
      root.appendChild(el("h3", null, g[0] + " (" + g[1].length + ")"));
      var ul = el("ul", "list");
      g[1].forEach(function (i) {
        var li = el("li", "row");
        li.appendChild(el("span", "id", i.id));
        li.appendChild(el("span", "what", i.what));
        li.appendChild(el("span", "who", i.who));
        li.appendChild(sinceCell(i));
        ul.appendChild(li);
      });
      root.appendChild(ul);
    });
  }

  function renderDone(items) {
    var root = document.getElementById("done");
    root.textContent = "";
    if (!items.length) {
      root.appendChild(el("p", "empty", "Nothing finished that the data records."));
      return;
    }
    var ul = el("ul", "list");
    items.forEach(function (i) {
      var li = el("li", "row done-row");
      li.appendChild(el("span", "id", i.id));
      var w = el("span", "what");
      if (i.what) w.appendChild(el("span", null, i.what));
      w.appendChild(el("span", i.what ? "so" : null, i.so));
      li.appendChild(w);
      li.appendChild(sinceCell({ at: i.at }));
      ul.appendChild(li);
    });
    root.appendChild(ul);
  }

  function renderFooter(D) {
    var foot = document.getElementById("foot");
    var parts = [];
    var j = D.judiciary && (D.judiciary.generated_at || D.judiciary._generated);
    var f = D.fleet && D.fleet.sampled_at;
    if (j) parts.push("docket counts as of " + age(j));
    if (f) parts.push("fleet status as of " + age(f));
    foot.textContent = parts.length ? parts.join(" · ") + ". Refresh the page for fresh data." : "Data timestamps unavailable.";
  }

  Promise.allSettled(SOURCES.map(fetchJson)).then(function (res) {
    var D = {};
    var failed = [];
    res.forEach(function (r, i) {
      if (r.status === "fulfilled") D[SOURCES[i]] = r.value;
      else failed.push(SOURCES[i]);
    });
    if (failed.length) {
      var n = document.getElementById("notes");
      n.hidden = false;
      n.textContent = "Could not load: " + failed.join(", ") + ". Lists below may be incomplete.";
    }
    renderTodo(buildTodo(D));
    renderDone(buildDone(D));
    renderFooter(D);
  });
})();

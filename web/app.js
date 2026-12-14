/* The page: reads files in the browser, calls the engine, draws the walk. Text from a file only ever goes in as text. */
(function () {
  "use strict";
  const E = window.CrmAudit;
  const $ = (id) => document.getElementById(id);
  const PAGE = 50;
  const state = { input: null, fromSample: true, options: {}, result: null, pick: { type: "check", key: "" }, shown: PAGE, pending: null };

  const ICONS = {
    duplicate: "M4 4h11v11H4zM9 15v5h11V9h-5",
    pastClose: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M10 13l4 4M14 13l-4 4",
    pushed: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 15h8M13 12l3 3-3 3",
    noOwner: "M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8M4 21c0-4 3.5-6 8-6M16 17l5 5M21 17l-5 5",
    quiet: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18M12 7v5l3.5 2",
    aged: "M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9",
    noAmount: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18M5.6 5.6l12.8 12.8",
    total: "M4 20V10M10 20V4M16 20v-8M22 20H2",
    pass: "M5 12.5l4.5 4.5L19 7.5",
  };

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v !== false && v !== null && v !== undefined) node.setAttribute(k, v === true ? "" : v);
    node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }
  function svg(tag, attrs, ...children) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
    node.append(...children);
    return node;
  }
  const icon = (key) => svg("svg", { viewBox: "0 0 24 24", class: "icon", "aria-hidden": "true" }, svg("path", { d: ICONS[key] }));
  const totals = () => state.result.totals;
  // Money when the file has amounts, deal counts when it does not.
  const val = (amount, count) => (totals().hasAmount ? E.money(amount, totals().currency) : E.plural(count, "deal"));
  const dealMoney = (d) => (d.amount === null ? "" : E.money(d.amount, d.currency || totals().currency));

  /* ---------- loading ---------- */

  function fail(message) {
    $("error").textContent = message || "";
    $("error").hidden = !message;
  }

  // Audit first and keep the result only if it worked: a bad file or setting leaves the screen as it was.
  function show(input, fromSample, options, keepPick) {
    let result;
    try {
      result = E.audit(input, options);
    } catch (e) {
      if (e.unrecognised) return askColumns(input, options, e);
      fail(e.message);
      return false;
    }
    fail("");
    $("mapper").hidden = true;
    Object.assign(state, { input, fromSample, options, result, pending: null, shown: PAGE });
    if (!keepPick || !pickRows()) {
      const first = result.checks.find((c) => c.checked && c.stepCount) || result.checks.find((c) => c.checked && c.count);
      state.pick = { type: first ? "check" : "pass", key: first ? first.key : "" };
    }
    render(!keepPick);
    return true;
  }

  async function readFile(file) {
    return { name: file.name, text: E.decode(new Uint8Array(await file.arrayBuffer())) };
  }

  async function openFiles(list, asEarlier) {
    try {
      if (list.length !== 1) throw new Error("Open one deals file at a time. An older export of the same deals is added with its own button.");
      const picked = await readFile(list[0]);
      if (asEarlier) show({ ...state.input, earlier: picked }, state.fromSample, state.options, true);
      else show({ current: picked, earlier: null }, false, { asOf: null, quietDays: state.options.quietDays, closeGraceDays: state.options.closeGraceDays, minPushDays: state.options.minPushDays }, false);
    } catch (e) {
      fail(e.message);
    }
  }

  function loadSample() {
    const s = window.CRM_SAMPLE;
    show({ current: s.current, earlier: s.earlier }, true, { asOf: s.asOf, quietDays: E.DEFAULTS.quietDays, closeGraceDays: E.DEFAULTS.closeGraceDays, minPushDays: E.DEFAULTS.minPushDays }, false);
  }

  /* ---------- columns the engine could not name ---------- */

  const MAP_FIELDS = ["name", "stage", "amount", "owner", "closeDate", "created", "lastActivity", "company", "id"];

  function columnSelect(field, header, current, id) {
    const select = el("select", { id, "data-field": field });
    select.append(el("option", { value: "" }, "Not in this file"));
    header.forEach((h) => { if (h) select.append(el("option", { value: h, selected: h === current }, h)); });
    return select;
  }

  function askColumns(input, options, error) {
    state.pending = { input, options };
    $("results").hidden = true;
    $("mapper").hidden = false;
    fail("");
    $("mapper-title").textContent = `${input.current.name}: which column is which?`;
    $("mapper-fields").replaceChildren(...MAP_FIELDS.map((f) => el("div", { class: "pair field" }, el("label", { for: `map-${f}` }, E.FIELD_LABELS[f]), columnSelect(f, error.header, "", `map-${f}`))));
    $("mapper-fields").querySelector("select").focus();
    return false;
  }

  /* ---------- drawing ---------- */

  function render(fresh) {
    $("results").hidden = false;
    const s = state.result.settings;
    for (const k of ["asOf", "quietDays", "closeGraceDays", "minPushDays", "dateOrder"]) if (document.activeElement !== $(k)) $(k).value = s[k];
    drawSource();
    drawPeriods();
    drawHero();
    drawWalk(fresh);
    drawOwners();
    drawDetail(fresh);
    drawRead();
  }

  function drawSource() {
    const r = state.result, t = r.totals;
    const counts = `${E.plural(t.rows, "row")}: ${E.number(t.allOpen)} open, ${E.number(t.won)} won, ${E.number(t.closed)} closed lost`;
    $("source").replaceChildren(
      el("strong", null, state.fromSample ? "Sample data from Thistle & Sprocket, an invented company." : r.file.name),
      ` ${counts}.${r.earlier ? ` Compared with ${r.earlier.file}.` : ""}`,
    );
  }

  function drawPeriods() {
    const r = state.result;
    $("periods").hidden = !r.file.columns.closeDate;
    $("periods").replaceChildren(...r.scope.options.map((o) => el("button", { class: "tab", type: "button", "aria-current": String(o.key === r.scope.key), "data-scope": o.key }, o.label)));
  }

  function drawHero() {
    const t = totals();
    const share = t.hasAmount ? (t.openAmount > 0 ? t.failAmount / t.openAmount : 0) : t.open ? t.failCount / t.open : 0;
    const ran = state.result.checks.filter((c) => c.checked).length;
    const fig = (value, label, big) => el("div", { class: "hero-fig" }, el("p", { class: big ? "hero-value num" : "hero-side num" }, value), el("p", { class: "hero-label" }, label));
    $("hero").replaceChildren(...[
      fig(val(t.failAmount, t.failCount), "fails at least one check", true),
      fig(`${Math.round(share * 100)}%`, `of the ${val(t.openAmount, t.open)} open`),
      t.hasAmount ? fig(`${E.number(t.failCount)} of ${E.number(t.open)}`, "open deals") : null,
      ran < E.CHECKS.length ? fig(`${ran} of ${E.CHECKS.length}`, "checks could run on this file") : null,
    ].filter(Boolean));
    $("download").disabled = !t.failCount;
  }

  // One bar per line of the walk, all on the same scale: the whole open pipeline is the full width.
  // Passing deals sit on the left; each check's deals sit to their right, the first check furthest right.
  function layout() {
    const r = state.result, t = r.totals;
    const size = (d) => (t.hasAmount ? Math.max(d.amount || 0, 0) : 1);
    const order = [null, ...[...E.CHECKS].reverse()];
    const groups = new Map(order.map((k) => [k, []]));
    for (const d of r.open) groups.get(d.step).push(d);
    const total = r.open.reduce((n, d) => n + size(d), 0);
    const spans = new Map();
    let x = 0;
    for (const k of order) {
      const list = groups.get(k).sort((a, b) => size(b) - size(a) || a.line - b.line);
      const start = x;
      const blocks = list.map((d) => { const w = total ? (size(d) / total) * 1000 : 0; const b = { x, w, d }; x += w; return b; });
      spans.set(k, { start, width: x - start, blocks });
    }
    return { spans, solid: r.open.length > 600 };
  }

  function bar(L, keys, failKeys) {
    const node = svg("svg", { viewBox: "0 0 1000 24", preserveAspectRatio: "none", class: "bar", "aria-hidden": "true" });
    for (const k of keys) {
      const span = L.spans.get(k), cls = failKeys.includes(k) ? "seg fail" : "seg";
      if (L.solid) { if (span.width > 0) node.append(svg("rect", { x: span.start, y: 0, width: span.width, height: 24, class: `${cls} solid` })); }
      else for (const b of span.blocks) if (b.w > 0) node.append(svg("rect", { x: b.x, y: 0, width: b.w, height: 24, class: cls }, svg("title", null, `${b.d.name || "(no name)"} ${dealMoney(b.d)}`)));
    }
    return node;
  }

  function drawWalk(fresh) {
    const r = state.result, t = r.totals, L = layout();
    const all = [null, ...E.CHECKS];
    const rows = [
      el("div", { class: "step total" }, icon("total"), el("span", { class: "step-name" }, r.scope.title), bar(L, all, E.CHECKS),
        el("span", { class: "step-amount num" }, val(t.openAmount, t.open)), el("span", { class: "step-count num" }, t.hasAmount ? E.plural(t.open, "deal") : "")),
    ];
    for (const c of r.checks) {
      if (!c.checked) {
        const addEarlier = c.key === "pushed" && !r.earlier;
        rows.push(el("div", { class: "step off" }, icon(c.key), el("span", { class: "step-name" }, c.label), el("span", { class: "step-off" }, `Not checked: ${c.why}`),
          addEarlier ? el("label", { class: "btn file-btn" }, "Add an earlier export", el("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv", "data-earlier": true })) : null));
        continue;
      }
      const picked = state.pick.type === "check" && state.pick.key === c.key;
      rows.push(el("button", { class: "step", type: "button", "aria-pressed": String(picked), "data-check": c.key },
        icon(c.key), el("span", { class: "step-name" }, c.label), bar(L, [c.key], [c.key]),
        el("span", { class: "step-amount num" }, c.stepCount ? `− ${val(c.stepAmount, c.stepCount)}` : t.hasAmount ? E.money(0, t.currency) : "0 deals"),
        el("span", { class: "step-count num" }, t.hasAmount ? E.plural(c.stepCount, "deal") : "", c.count > c.stepCount ? ` (+${E.number(c.count - c.stepCount)} above)` : "")));
    }
    rows.push(el("button", { class: "step total", type: "button", "aria-pressed": String(state.pick.type === "pass"), "data-pass": true },
      icon("pass"), el("span", { class: "step-name" }, "Passes every check that ran"), bar(L, [null], []),
      el("span", { class: "step-amount num" }, val(t.passAmount, t.passCount)), el("span", { class: "step-count num" }, t.hasAmount ? E.plural(t.passCount, "deal") : "")));
    $("walk").classList.toggle("fresh", Boolean(fresh));
    $("walk").replaceChildren(...rows);
    $("key").textContent = !t.hasAmount ? "One block per deal. Dark blocks fail a check." : L.solid ? "Width is share of the open total. Dark fails a check." : "One block per deal, as wide as its amount. Dark blocks fail a check.";
  }

  function drawOwners() {
    const r = state.result;
    const list = r.owners.filter((o) => o.failCount);
    if (!r.file.columns.owner || !list.length) { $("owners").replaceChildren(); $("owners").hidden = true; return; }
    $("owners").hidden = false;
    $("owners").replaceChildren(
      el("div", { class: "head" }, el("h2", null, "By owner")),
      el("div", { class: "ledger" }, ...list.map((o) => el("button", { class: "owner", type: "button", "aria-pressed": String(state.pick.type === "owner" && state.pick.key === o.owner), "data-owner": o.owner, title: o.owner },
        el("span", null, el("span", { class: "row-title" }, o.owner), el("span", { class: "row-sub" }, `${E.number(o.failCount)} of ${E.plural(o.count, "open deal")}`)),
        el("span", { class: "num" }, el("span", { class: "amount" }, val(o.failAmount, o.failCount)), totals().hasAmount ? el("span", { class: "row-sub" }, `of ${E.money(o.amount, totals().currency)}`) : null)))),
    );
  }

  // The rows behind the current pick, or null if the pick no longer exists in this result.
  function pickRows() {
    const r = state.result, p = state.pick;
    if (p.type === "pass") return r.open.filter((d) => !d.step).sort((a, b) => (b.amount || 0) - (a.amount || 0) || a.line - b.line);
    if (p.type === "owner") {
      const rows = r.open.filter((d) => d.step && d.ownerLabel === p.key);
      return rows.length ? rows.sort((a, b) => (b.amount || 0) - (a.amount || 0) || a.line - b.line) : null;
    }
    const c = r.checks.find((x) => x.key === p.key);
    return c && c.checked ? c.rows : null;
  }

  function proof(f, withLabel) {
    return el("span", { class: "proof" }, withLabel ? el("strong", null, `${state.result.labels[f.key]}. `) : null, el("span", { class: "col" }, `${f.column} `), el("strong", null, f.value), `, ${f.detail}`);
  }

  function fileRow(d) {
    const p = state.pick;
    const mine = p.type === "check" ? d.fails.filter((f) => f.key === p.key) : d.fails;
    const others = p.type === "check" ? d.fails.filter((f) => f.key !== p.key && f.key !== d.step).map((f) => state.result.labels[f.key]) : [];
    const also = [];
    if (others.length) also.push(`Also fails: ${others.join(", ")}.`);
    if (p.type === "check" && d.step !== p.key) also.push(`Already counted under ${state.result.labels[d.step]}.`);
    if (d.copies) also.push(`Stays in the total; ${d.copies.length === 1 ? "its copy is row" : "its copies are rows"} ${d.copies.join(", ")}.`);
    return el("div", { class: "filerow" },
      el("span", { class: "line" }, `row ${d.line}`),
      el("div", null, el("div", { class: "row-title" }, d.name || "(no name)"), el("div", { class: "row-sub" }, [d.company, d.stage, d.owner].filter(Boolean).join(" · "))),
      el("div", { class: "why" }, ...mine.map((f) => proof(f, p.type === "owner")), also.length ? el("span", { class: "also" }, also.join(" ")) : null),
      el("span", { class: "amount num" }, dealMoney(d)));
  }

  function yardstick() {
    const r = state.result, b = r.benchmark, c = r.checks.find((x) => x.key === "aged");
    const ages = c.rows.map((d) => d.fails.find((f) => f.key === "aged").days);
    const max = Math.max(b.longest, ...ages) * 1.02;
    const x = (days) => (days / max) * 1000;
    const chart = svg("svg", { viewBox: "0 0 1000 40", preserveAspectRatio: "none", role: "img", "aria-label": `${b.n} won deals took up to ${b.longest} days to close; ${b.percentile}% closed within ${b.limit}. ${c.rows.length} open deals are older than that.` });
    chart.append(svg("line", { x1: 0, x2: 1000, y1: 39, y2: 39, class: "axis" }));
    for (const w of b.rows) chart.append(svg("line", { x1: x(w.days), x2: x(w.days), y1: 20, y2: 39, class: "won" }));
    const seen = new Map(); // two deals of the same age sit side by side, not on top of each other
    for (const a of ages) { const n = seen.get(a) || 0; seen.set(a, n + 1); chart.append(svg("line", { x1: x(a) + n * 5, x2: x(a) + n * 5, y1: 4, y2: 39, class: "open" })); }
    chart.append(svg("line", { x1: x(b.limit), x2: x(b.limit), y1: 0, y2: 40, class: "limit" }));
    const at = el("span", { class: "at" }, `${b.limit} days`);
    at.style.left = `${(b.limit / max) * 100}%`;
    const tick = (cls, y1) => svg("svg", { viewBox: "0 0 12 16", "aria-hidden": "true" }, svg("line", { x1: 6, x2: 6, y1, y2: 16, class: cls }));
    return el("div", { class: "yard" }, chart,
      el("div", { class: "yard-scale" }, el("span", null, "0"), at, el("span", { class: "end" }, `${Math.round(max)} days`)),
      el("div", { class: "yard-key" },
        el("span", null, tick("won", 6), `${b.n} won deals, created to closed`),
        el("span", null, tick("open", 0), `${E.plural(c.rows.length, "open deal")}, created to ${r.settings.asOf}`)));
  }

  function drawDetail(fresh) {
    const r = state.result, p = state.pick, rows = pickRows() || [];
    const check = p.type === "check" ? r.checks.find((c) => c.key === p.key) : null;
    const title = p.type === "pass" ? "Passes every check that ran" : p.type === "owner" ? p.key : check ? check.label : "Nothing checked";
    const amount = rows.reduce((n, d) => n + (d.amount || 0), 0);
    const parts = [el("div", { class: "head" }, el("h2", null, title), rows.length ? el("span", { class: "num" }, `${E.plural(rows.length, "deal")}${check ? (rows.length === 1 ? " fails this check" : " fail this check") : ""}${totals().hasAmount ? ` · ${E.money(Math.round(amount * 1e6) / 1e6, totals().currency)}` : ""}`) : null)];
    if (check) parts.push(el("p", { class: "rule" }, E.ruleText(check.key, r), check.count > check.stepCount ? ` ${E.number(check.count - check.stepCount)} of these ${E.number(check.count)} also fail a check higher up and are counted there, so this line subtracts ${E.number(check.stepCount)}.` : ""));
    if (p.type === "pass") parts.push(el("p", { class: "rule" }, `Open deals that fail none of the ${r.checks.filter((c) => c.checked).length} checks that ran. That is all it means: nobody has judged whether they will close.`));
    if (p.type === "owner") parts.push(el("p", { class: "rule" }, "Open deals with this owner that fail at least one check, largest first."));
    if (check && check.key === "aged" && r.benchmark.checked && check.count) parts.push(yardstick());
    const list = el("div", { class: "ledger" });
    if (!rows.length) list.append(el("p", { class: "none" }, check ? "No open deal fails this check." : "No deals here."));
    for (const d of rows.slice(0, state.shown)) list.append(fileRow(d));
    parts.push(list);
    if (rows.length > state.shown) parts.push(el("button", { class: "btn more", type: "button", id: "more" }, `Show ${Math.min(PAGE, rows.length - state.shown)} more of ${E.number(rows.length - state.shown)}`));
    $("detail").classList.toggle("fresh", Boolean(fresh));
    $("detail").replaceChildren(...parts);
  }

  function drawRead() {
    const r = state.result;
    const files = el("div", null, el("h2", null, "Files"),
      el("div", { class: "ledger" },
        el("div", { class: "fileread" }, el("span", { class: "row-title" }, r.file.name), el("span", { class: "num" }, E.plural(r.file.rows, "row")),
          r.file.skipped ? el("span", { class: "row-sub" }, `${E.plural(r.file.skipped, "footer row")} skipped`) : null),
        r.earlier ? el("div", { class: "fileread" }, el("span", { class: "row-title" }, r.earlier.file), el("span", { class: "num" }, E.plural(r.earlier.rows, "row")),
          el("span", { class: "row-sub" }, r.earlier.matched === undefined ? "earlier export, not matched" : `earlier export; ${E.plural(r.earlier.matched, "open deal")} matched on record ID`)) : null),
      r.notes.length ? el("ul", { class: "notes" }, ...r.notes.map((n) => el("li", null, n))) : null,
      el("div", { class: "buttons" },
        r.earlier || state.fromSample ? null : el("label", { class: "btn file-btn" }, "Add an earlier export", el("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv", "data-earlier": true })),
        state.fromSample ? null : el("button", { class: "btn", type: "button", id: "close" }, "Back to the sample")));

    const stages = el("div", null, el("h2", null, "Stages"),
      el("div", { class: "map-grid" }, ...r.stages.map((s, i) => {
        const select = el("select", { id: `stage-${i}`, "data-stage": s.name });
        for (const [v, label] of [["open", "Open"], ["won", "Won"], ["closed", "Closed, not won"]]) select.append(el("option", { value: v, selected: v === s.kind }, label));
        return el("div", { class: "pair field" }, el("label", { for: `stage-${i}` }, s.name || "(blank)", el("span", { class: "row-sub" }, E.plural(s.count, "deal"))), select);
      })));

    const columns = el("div", { class: "span" }, el("h2", null, "Columns"),
      el("div", { class: "map-two" }, ...[E.FIELDS.slice(0, 8), E.FIELDS.slice(8)].map((half) => el("div", { class: "map-grid" },
        ...half.map((f) => el("div", { class: "pair field" }, el("label", { for: `col-${f}` }, E.FIELD_LABELS[f]), columnSelect(f, r.file.header, r.file.columns[f], `col-${f}`)))))));

    $("read").replaceChildren(files, stages, columns);
  }

  /* ---------- actions ---------- */

  function choose(pick) {
    state.pick = pick;
    state.shown = PAGE;
    if (pick.type !== "owner") history.replaceState(null, "", `#${pick.type === "pass" ? "pass" : pick.key}`);
    drawWalk(false);
    drawOwners();
    drawDetail(false);
    // On a narrow screen the rows sit below the walk: bring them up if they are out of sight.
    if ($("detail").getBoundingClientRect().top > window.innerHeight - 96) $("detail").scrollIntoView({ block: "start" });
  }

  function rerun(changes) {
    show(state.input, state.fromSample, { ...state.options, ...changes }, true);
  }

  function download() {
    const blob = new Blob(["﻿", E.fixListCsv(state.result)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = el("a", { href: url, download: `fix-list-${state.result.settings.asOf}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function copySummary() {
    const notes = state.result.notes.length ? `\n\nNotes\n${state.result.notes.join("\n")}` : "";
    const text = `${E.headText(state.result)}\n\n${E.walkText(state.result)}${notes}`;
    const button = $("copy");
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Copy failed";
    }
    setTimeout(() => { button.textContent = "Copy summary"; }, 1600);
  }

  document.addEventListener("click", (e) => {
    const step = e.target.closest("[data-check]"), owner = e.target.closest("[data-owner]");
    if (step) choose({ type: "check", key: step.dataset.check });
    else if (e.target.closest("[data-pass]")) choose({ type: "pass", key: "" });
    else if (owner) choose({ type: "owner", key: owner.dataset.owner });
    else if (e.target.dataset.scope) rerun({ scope: e.target.dataset.scope });
    else if (e.target.id === "more") { state.shown += PAGE; drawDetail(false); }
    else if (e.target.id === "close" || e.target.id === "mapper-cancel") loadSample();
    else if (e.target.id === "download") download();
    else if (e.target.id === "copy") copySummary();
  });

  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.type === "file") { if (t.files.length) openFiles([...t.files], t.hasAttribute("data-earlier")); t.value = ""; }
    else if (t.dataset.stage !== undefined) rerun({ stages: { ...state.options.stages, [t.dataset.stage]: t.value } });
    else if (t.dataset.field && t.id.startsWith("col-")) rerun({ columns: { ...state.options.columns, [t.dataset.field]: t.value } });
    else if (t.id === "dateOrder") rerun({ dateOrder: t.value });
  });

  $("settings").addEventListener("input", (e) => {
    const t = e.target;
    if (t.id === "asOf" && t.value) rerun({ asOf: t.value });
    else if ((t.id === "quietDays" || t.id === "closeGraceDays" || (t.id === "minPushDays" && t.value !== "0")) && /^\d+$/.test(t.value)) rerun({ [t.id]: Number(t.value) });
  });
  $("settings").addEventListener("submit", (e) => e.preventDefault());

  $("mapper-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const columns = {};
    for (const select of $("mapper-fields").querySelectorAll("select")) if (select.value) columns[select.dataset.field] = select.value;
    const p = state.pending;
    show(p.input, false, { ...p.options, columns }, false);
  });

  let depth = 0;
  window.addEventListener("dragenter", (e) => { e.preventDefault(); depth++; document.body.classList.add("dragging"); });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; document.body.classList.remove("dragging"); } });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    depth = 0;
    document.body.classList.remove("dragging");
    if (e.dataTransfer.files.length) openFiles([...e.dataTransfer.files], false);
  });

  loadSample();
  // A link can open on one step, for example index.html#aged.
  const wanted = location.hash.slice(1);
  if (wanted === "pass") choose({ type: "pass", key: "" });
  else if (state.result && state.result.checks.some((c) => c.key === wanted && c.checked)) choose({ type: "check", key: wanted });
})();

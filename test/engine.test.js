"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const E = require("../src/engine.js");
const { generate, pageData } = require("../scripts/make-sample.js");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const planted = JSON.parse(read("sample/planted.json"));
const NOW = `deals-${planted.asOf}.csv`, BEFORE = `deals-${planted.earlier}.csv`;
const sample = { current: { name: NOW, text: read(`sample/${NOW}`) }, earlier: { name: BEFORE, text: read(`sample/${BEFORE}`) } };
const result = E.audit(sample, { asOf: planted.asOf });
const check = (r, key) => r.checks.find((c) => c.key === key);
const csv = (...lines) => ({ current: { name: "t.csv", text: lines.join("\n") + "\n" } });
const run = (input, options) => E.audit(input, { asOf: "2026-12-01", ...options });
const HEADLINE = {"totals":[131,5907000,36,1482500,95,4424500],"steps":[["duplicate",4,194000,4],["pastClose",8,292000,8],["pushed",7,334500,7],["noOwner",5,89000,7],["quiet",6,332000,10],["aged",3,241000,5],["noAmount",3,0,4]]};
const fails = (r) => Object.fromEntries(r.open.filter((d) => d.fails.length).map((d) => [d.id, d.fails.map((f) => f.key)]));

/* ---------- the sample: the engine against the generator's own account ---------- */

test("the committed sample files are what the seeded generator writes", () => {
  const made = generate();
  for (const [name, text] of Object.entries(made.files)) assert.equal(read(`sample/${name}`), text, name);
  assert.deepEqual(planted, JSON.parse(JSON.stringify(made.planted)));
  assert.equal(read("web/sample-data.js"), pageData(made));
});

test("every open deal fails exactly the planted checks, and no other deal fails any", () => {
  assert.deepEqual(fails(result), Object.fromEntries(Object.entries(planted.expect)));
  assert.ok(Object.keys(planted.expect).length >= 30);
});

test("near-misses are left alone", () => {
  const flagged = new Set(result.open.filter((d) => d.fails.length).map((d) => d.id));
  assert.equal(planted.nearMisses.length, 12);
  for (const n of planted.nearMisses) assert.ok(!flagged.has(n.id), `${n.id}: ${n.why}`);
});

test("totals and every step of the walk match the generator's arithmetic", () => {
  const t = result.totals, p = planted.totals;
  assert.deepEqual([t.rows, t.open, t.won, t.closed], [p.rows, p.open, p.won, p.closedLost]);
  assert.deepEqual([t.openAmount, t.failCount, t.failAmount], [p.openAmount, p.failCount, p.failAmount]);
  for (const c of result.checks) assert.deepEqual({ count: c.stepCount, amount: c.stepAmount }, p.steps[c.key], c.key);
});

test("the walk adds up: open total minus every step is the passing total, and each open deal is in exactly one place", () => {
  const t = result.totals;
  const steps = result.checks.reduce((n, c) => n + c.stepAmount, 0);
  assert.equal(t.openAmount - steps, t.passAmount);
  assert.equal(result.checks.reduce((n, c) => n + c.stepCount, 0) + t.passCount, t.open);
  assert.equal(t.failAmount + t.passAmount, t.openAmount);
  for (const d of result.open) assert.equal(d.step, E.CHECKS.find((k) => d.fails.some((f) => f.key === k)) || null);
});

test("headline numbers on the sample (the ones the README states)", () => {
  const t = result.totals;
  assert.deepEqual([t.open, t.openAmount, t.failCount, t.failAmount, t.passCount, t.passAmount], HEADLINE.totals);
  assert.deepEqual(result.checks.map((c) => [c.key, c.stepCount, c.stepAmount, c.count]), HEADLINE.steps);
});

test("duplicates: the planted groups, the first row kept", () => {
  const got = result.duplicateGroups.map((g) => [g.kept.id, ...g.copies.map((c) => c.id)].sort()).sort();
  assert.deepEqual(got, planted.duplicateGroups.map((g) => [...g].sort()).sort());
  for (const g of result.duplicateGroups) for (const c of g.copies) assert.ok(c.amount === g.kept.amount && c.line > g.kept.line);
});

test("moved close dates: the planted deals by the planted number of days, and the two deals gone since", () => {
  const got = Object.fromEntries(check(result, "pushed").rows.map((d) => [d.id, d.fails.find((f) => f.key === "pushed").days]));
  assert.deepEqual(got, planted.pushedBy);
  assert.deepEqual(result.earlier.gone.map((d) => d.id).sort(), planted.goneSinceEarlier);
  const c = result.earlier.change;
  assert.deepEqual({ upCount: c.upCount, upAmount: c.upAmount, downCount: c.downCount, downAmount: c.downAmount }, planted.amountChanges);
});

test("the yardstick is the won deals in the file", () => {
  const b = result.benchmark, p = planted.wonCycles;
  assert.deepEqual([b.n, b.median, b.limit, b.longest], [p.n, p.median, p.p90, p.longest]);
  assert.equal(b.rows.length, b.n);
  assert.equal(b.rows.filter((r) => r.days <= b.limit).length >= Math.ceil(b.n * 0.9), true);
});

test("without the earlier file the moved check is not checked and its deals fall to later steps or pass", () => {
  const r = E.audit({ current: sample.current }, { asOf: planted.asOf });
  assert.equal(check(r, "pushed").checked, false);
  const want = Object.fromEntries(Object.entries(planted.expect).map(([id, list]) => [id, list.filter((k) => k !== "pushed")]).filter(([, l]) => l.length));
  assert.deepEqual(fails(r), want);
  assert.equal(r.totals.openAmount, result.totals.openAmount);
});

/* ---------- both faces agree ---------- */

test("the command line prints the engine's numbers, and its JSON is the engine's result", () => {
  const args = [`sample/${NOW}`, "--earlier", `sample/${BEFORE}`, "--as-of", planted.asOf];
  const text = execFileSync("node", ["bin/audit.js", ...args], { cwd: root, encoding: "utf8" });
  const t = result.totals;
  assert.match(text, new RegExp(`Open pipeline in the file\\s+\\${E.money(t.openAmount, "USD")}\\s+${t.open} deals`));
  assert.ok(text.includes(E.walkText(result)));
  assert.match(text, new RegExp(`Passes every check that ran\\s+\\${E.money(t.passAmount, "USD")}\\s+${t.passCount} deals`));
  for (const c of result.checks) {
    assert.ok(text.includes(`${c.label}: ${E.plural(c.count, "deal")}, ${E.money(c.amount, "USD")}`), c.label);
    for (const d of c.rows) assert.ok(text.includes(E.evidenceText(d.fails.find((f) => f.key === c.key))), `${c.key} ${d.id}`);
  }
  const json = JSON.parse(execFileSync("node", ["bin/audit.js", ...args, "--json"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }));
  assert.deepEqual(json.totals, JSON.parse(JSON.stringify(result.totals)));
  assert.deepEqual(json.checks.map((c) => [c.key, c.stepCount, c.stepAmount]), result.checks.map((c) => [c.key, c.stepCount, c.stepAmount]));
});

test("the fix list has one line per failing deal and is safe to open in a spreadsheet", () => {
  const rows = E.parseCsv(E.fixListCsv(result));
  assert.equal(rows.length - 1, result.totals.failCount);
  assert.deepEqual(rows.slice(1).map((r) => r[1]).sort(), Object.keys(planted.expect).sort());
  const r = run(csv("Deal name,Deal stage,Amount,Deal owner", "=HYPERLINK(1),Open,5,", "+x,Open,5,"));
  assert.ok(E.fixListCsv(r).includes(`"'=HYPERLINK(1)"`));
});

/* ---------- each rule at its edge ---------- */

const H = "Record ID,Deal name,Deal stage,Amount,Deal owner,Create date,Last activity date,Close date,Associated Company";
const clean = (id, over) => { const d = { id, name: `Deal ${id}`, stage: "Negotiation", amount: 1000, owner: "Ada", created: "2026-11-01", activity: "2026-11-20", close: "2027-01-15", company: `Co ${id}`, ...over }; return [d.id, d.name, d.stage, d.amount, d.owner, d.created, d.activity, d.close, d.company].join(","); };

test("close date: the as-of date itself has not passed, the day before has, and grace days shift the line", () => {
  const input = csv(H, clean("a", { close: "2026-12-01" }), clean("b", { close: "2026-11-30" }), clean("c", { close: "2026-11-24" }));
  assert.deepEqual(fails(run(input)), { b: ["pastClose"], c: ["pastClose"] });
  assert.deepEqual(fails(run(input, { closeGraceDays: 7 })), {});
  assert.deepEqual(fails(run(input, { closeGraceDays: 6 })), { c: ["pastClose"] });
});

test("quiet: exactly the limit is not quiet, one more day is; blank activity falls back to the create date", () => {
  const input = csv(H, clean("a", { activity: "2026-11-01" }), clean("b", { activity: "2026-10-31", created: "2026-10-01" }), clean("c", { activity: "", created: "2026-10-31" }), clean("d", { activity: "", created: "2026-11-01" }), clean("e", { activity: "not a date", created: "2026-01-01" }));
  const r = run(input);
  assert.deepEqual(fails(r), { b: ["quiet"], c: ["quiet"] });
  assert.equal(r.open.find((d) => d.id === "c").fails[0].kind, "never");
  assert.match(r.notes.join(" "), /1 date value could not be read/);
});

test("no owner: blanks, placeholders and deactivated users, only on open deals", () => {
  const input = csv(H, clean("a", { owner: "" }), clean("b", { owner: "Unassigned" }), clean("c", { owner: "No owner" }), clean("d", { owner: "Deactivated/Removed (x@y.example)" }), clean("e", { owner: "", stage: "Closed lost" }), clean("f", { owner: "Nona Unassignedson" }));
  assert.deepEqual(Object.keys(fails(run(input))), ["a", "b", "c", "d"]);
});

test("duplicates: exact copies only; a different amount, pipeline or company is a different deal; a repeated record ID is a copy", () => {
  const h = "Record ID,Deal name,Deal stage,Amount,Associated Company,Pipeline";
  const r = run(csv(h, "1,Acme: Pilot,Open,10,Acme Inc.,Sales", "2,ACME - PILOT,Open,10,acme,Sales", "3,Acme: Pilot,Open,10,Acme,Renewals", "4,Acme: Pilot,Open,10,Apex,Sales", "5,Acme: Pilot,Open,25,Acme,Sales",
    "6,Loose deal,Open,10,,Sales", "7,Loose deal,Open,10,,Sales", "8,Loose deal,Open,11,,Sales", "9,Acme: Pilot,Closed lost,10,Acme,Sales", "10,Twice exported,Open,50,Zed,Sales", "10,Twice exported again,Open,50,Zed,Sales"));
  assert.deepEqual(r.open.filter((d) => d.fails.length).map((d) => [d.line, d.fails[0].column]), [[3, "Same name, company and amount as"], [8, "Same name and amount, with no company, as"], [12, "Same record ID as"]]);
  assert.equal(r.duplicateGroups[0].kept.line, 2);
  assert.equal(check(r, "duplicate").stepAmount, 70);
  assert.match(r.open.find((d) => d.line === 3).fails[0].value, /^row 2 \(1, 10\)$/);
});

test("age: needs enough won deals, uses the nearest-rank percentile, and exactly the limit passes", () => {
  assert.equal(E.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(E.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5);
  assert.equal(E.percentile([7], 90), 7);
  assert.equal(E.percentile([1, 2, 3], 100), 3);
  const won = Array.from({ length: 10 }, (_, i) => clean(`w${i}`, { stage: "Closed won", created: "2026-01-01", close: E.isoDay(Date.UTC(2026, 0, 1) / 86400000 + (i + 1) * 10) }));
  const input = csv(H, ...won, clean("a", { created: "2026-09-02" }), clean("b", { created: "2026-09-01" }));
  const few = run(input);
  assert.equal(check(few, "aged").checked, false);
  assert.match(check(few, "aged").why, /needs 20 won deals with a create date and a close date, found 10/);
  const r = run(input, { minWon: 10 });
  assert.deepEqual([r.benchmark.limit, r.benchmark.median, r.benchmark.n], [90, 50, 10]);
  assert.deepEqual(fails(r), { b: ["aged"] }); // a is 90 days old, b is 91
});

test("amount: blank, zero and unreadable are listed, and add nothing", () => {
  const r = run(csv(H, clean("a", { amount: "" }), clean("b", { amount: "0" }), clean("c", { amount: "TBD" }), clean("d", { amount: "1500" })));
  assert.deepEqual(fails(r), { a: ["noAmount"], b: ["noAmount"], c: ["noAmount"] });
  assert.equal(r.totals.openAmount, 1500);
  assert.equal(r.totals.passAmount, 1500);
});

test("moved close dates: later is flagged, earlier and unchanged are not, and it needs record IDs", () => {
  const now = csv(H, clean("a", { close: "2027-02-01" }), clean("b", { close: "2027-01-01" }), clean("c"), clean("n"), clean("d", { close: "2027-01-14" }), clean("e", { close: "2027-01-15" }), clean("f", { close: "2027-03-01" }));
  now.earlier = { name: "old.csv", text: [H, clean("a", { close: "2027-01-01" }), clean("b", { close: "2027-02-01" }), clean("c"), clean("z"), clean("d", { close: "2027-01-01" }), clean("e", { close: "2027-01-01" }), clean("f", { close: "" })].join("\n") };
  const r = run(now);
  assert.deepEqual(fails(r), { a: ["pushed"], e: ["pushed"] }); // d moved 13 days, e 14; f had no date before
  assert.deepEqual(fails(run(now, { minPushDays: 1 })), { a: ["pushed"], d: ["pushed"], e: ["pushed"] });
  assert.equal(r.open[0].fails[0].days, 31);
  assert.deepEqual(r.earlier.gone.map((d) => d.id), ["z"]);
  const noId = run({ current: { name: "t.csv", text: "Deal name,Deal stage,Close date\nx,Open,2027-01-01\n" }, earlier: { name: "o.csv", text: "Deal name,Deal stage,Close date\nx,Open,2026-01-01\n" } });
  assert.match(check(noId, "pushed").why, /record ID/);
});

test("a check with no column to read says so and is not counted as passed", () => {
  const r = run(csv("Deal name,Deal stage,Amount", "x,Open,10", "y,Closed won,5"));
  const state = Object.fromEntries(r.checks.map((c) => [c.key, c.checked]));
  assert.deepEqual(state, { duplicate: true, pastClose: false, pushed: false, noOwner: false, quiet: false, aged: false, noAmount: true });
  const counts = run(csv("Deal name,Deal stage,Deal owner", "x,Open,", "y,Open,Ada"));
  assert.equal(counts.totals.hasAmount, false);
  assert.match(counts.notes.join(" "), /totals are deal counts/);
});

/* ---------- real export shapes ---------- */

test("HubSpot labels, internal names, and the Spanish, Portuguese, French and German labels all map to the same fields", () => {
  const sets = {
    en: "Record ID,Deal name,Deal stage,Amount,Deal owner,Create date,Close date,Last activity date",
    internal: "hs_object_id,dealname,dealstage,amount,hubspot_owner_id,createdate,closedate,notes_last_updated",
    es: "ID del registro,Nombre del negocio,Etapa del negocio,Cantidad,Propietario del negocio,Fecha de creación,Fecha de cierre,Última fecha de actividad",
    pt: "ID do registro,Nome do negócio,Fase do negócio,Valor,Proprietário do negócio,Data da criação,Data de fechamento,Data da última atividade",
    fr: "ID de fiche d'informations,Nom de la transaction,Phase de la transaction,Montant,Propriétaire de la transaction,Date de création,Date de fermeture,Date de la dernière activité",
    de: "Datensatz-ID,Dealname,Dealphase,Betrag,Für Deal zuständiger Mitarbeiter,Erstellungsdatum,Abschlussdatum,Datum der letzten Aktivität",
  };
  for (const [lang, header] of Object.entries(sets)) {
    const r = run(csv(header, "1,Uno,Open,100,,2026-01-01,2026-11-01,2026-06-01"));
    const mapped = ["id", "name", "stage", "amount", "owner", "created", "closeDate", "lastActivity"].map((f) => r.file.columns[f]);
    assert.deepEqual(mapped, header.split(","), lang);
    assert.deepEqual(fails(r), { 1: ["pastClose", "noOwner", "quiet"] }, lang);
  }
});

test("a Salesforce report export: its labels, US dates, the Closed and Won flags, money with a currency code, footer lines", () => {
  const text = [
    '"Opportunity Name","Account Name","Stage","Amount","Close Date","Created Date","Opportunity Owner","Last Activity","Closed","Won","Opportunity ID"',
    '"Big one","Acme, Inc.","Negotiation/Review","USD 12,500.00","11/15/2026","8/1/2026","Ada P","11/20/2026","0","0","006A"',
    '"Custom done","Acme, Inc.","Signed","USD 9,000.00","10/1/2026","8/1/2026","Ada P","10/1/2026","1","1","006B"',
    '"Dropped","Bolt","Walked away","USD 4,000.00","10/1/2026","8/1/2026","Ada P","10/1/2026","1","0","006C"',
    "", '"Grand Totals (3 records)"', "", '"Confidential Information - Do Not Distribute"', '"Copyright (c) 2000-2026 salesforce.com, inc. All rights reserved."',
  ].join("\r\n");
  const r = run({ current: { name: "report.csv", text } });
  assert.deepEqual([r.totals.rows, r.totals.open, r.totals.won, r.totals.closed, r.file.skipped], [3, 1, 1, 1, 3]);
  assert.deepEqual([r.totals.openAmount, r.totals.currency], [12500, "USD"]);
  assert.deepEqual(fails(r), { "006A": ["pastClose"] });
});

test("Salesforce API names from Data Loader, with ISO date-times and true/false", () => {
  const r = run(csv("Id,Name,StageName,Amount,CloseDate,CreatedDate,OwnerId,LastActivityDate,IsClosed,IsWon,CurrencyIsoCode",
    "006x,Thing,Custom stage,5000,2026-11-01,2026-09-01T10:00:00.000Z,005x,2026-11-25,false,false,EUR",
    "006y,Other,Custom stage 2,7000,2026-11-01,2026-09-01T10:00:00.000Z,005x,2026-11-25,true,true,EUR"));
  assert.deepEqual([r.totals.open, r.totals.won, r.totals.currency], [1, 1, "EUR"]);
  assert.deepEqual(fails(r), { "006x": ["pastClose"] });
});

test("stages: closed names in several languages, a pipeline suffix, and your own override", () => {
  const kinds = (r) => Object.fromEntries(r.stages.map((s) => [s.name, s.kind]));
  const r = run(csv("Deal name,Deal stage", "a,Closed won (Sales Pipeline)", "b,Closed Lost", "c,Cierre ganado", "d,Perdido", "e,Gewonnen", "f,Won't say yet", "g,Contract sent", "h,Signed"));
  assert.deepEqual(kinds(r), { "Closed won (Sales Pipeline)": "won", "Closed Lost": "closed", "Cierre ganado": "won", Perdido: "closed", Gewonnen: "won", "Won't say yet": "open", "Contract sent": "open", Signed: "open" });
  const byName = { closedwon: "won", closedlost: "closed", ClosedWon: "won", "Closed - No Decision": "closed", Disqualified: "closed", Abandoned: "closed", Cancelled: "closed", Dead: "closed", "Not won": "closed", "Lost to competitor": "closed", "Closed Won - Pending": "won", Won: "won", Closed: "closed", "Verbal commit": "open", "Decision maker bought-in": "open", "Closed (Won)": "won", "Closed (Lost)": "closed" };
  for (const [name, kind] of Object.entries(byName)) assert.equal(E.stageKindByName(name), kind, name);
  // A flag column the engine cannot read ("T", a date) does not silently mean open: the stage name decides.
  const flags = run(csv("Deal name,Deal stage,Closed", "a,Closed Lost,T", "b,Negotiation,", "c,Custom,TRUE", "d,Custom,No"));
  assert.deepEqual(flags.open.map((d) => d.name), ["b", "d"]);
  const over = run(csv("Deal name,Deal stage", "h,Signed", "g,Contract sent"), { stages: { Signed: "won" } });
  assert.deepEqual(kinds(over), { Signed: "won", "Contract sent": "open" });
});

test("dates: ISO, date-times, day-first and month-first decided from the values, written months", () => {
  const day = (s, o) => { const d = E.parseDate(s, o || "mdy").day; return d === null ? null : E.isoDay(d); };
  assert.equal(day("2026-12-01"), "2026-12-01");
  assert.equal(day("2026-12-01 14:30"), "2026-12-01");
  assert.equal(day("2026-12-01T23:59:59.000Z"), "2026-12-01");
  assert.equal(day("12/1/2026"), "2026-12-01");
  assert.equal(day("01/12/2026", "dmy"), "2026-12-01");
  assert.equal(day("01.12.2026", "dmy"), "2026-12-01");
  assert.equal(day("1/12/26 09:00", "dmy"), "2026-12-01");
  assert.equal(day("Dec 1, 2026"), "2026-12-01");
  assert.equal(day("1 December 2026"), "2026-12-01");
  assert.equal(day("Monday, November 30, 2026"), "2026-11-30");
  assert.equal(day("Decaf 1 2020"), null);
  assert.equal(day("1/2/99"), "1999-01-02");
  assert.equal(day("46357"), null);
  assert.equal(day("02/30/2026"), null);
  assert.equal(day("soon"), null);
  assert.deepEqual(E.detectDateOrder(["01/12/2026", "25/11/2026"]), { order: "dmy", guessed: false });
  assert.deepEqual(E.detectDateOrder(["01/12/2026", "11/25/2026"]), { order: "mdy", guessed: false });
  assert.deepEqual(E.detectDateOrder(["01/12/2026", "02/03/2026"]), { order: "mdy", guessed: true });
  const guess = run(csv("Deal name,Deal stage,Close date", "a,Open,01/12/2026"));
  assert.match(guess.notes.join(" "), /day first or month first/);
  // Both files are read the same way round: 25/01 in the current file settles 01/07 in the earlier one.
  const two = { current: { name: "now.csv", text: "Record ID,Deal name,Deal stage,Close date\n1,x,Open,10/06/2027\n2,y,Open,25/01/2027\n" }, earlier: { name: "old.csv", text: "Record ID,Deal name,Deal stage,Close date\n1,x,Open,01/07/2027\n2,y,Open,10/01/2027\n" } };
  assert.deepEqual(fails(run(two)), { 2: ["pushed"] });
  assert.deepEqual(fails(run(csv("Record ID,Deal name,Deal stage,Close date", "a,x,Open,30/11/2026", "b,y,Open,01/12/2026"))), { a: ["pastClose"] });
});

test("amounts: a column written the European way is read that way, and a lone 12.500 is flagged as unsettled", () => {
  const eu = run(csv("Dealname;Dealphase;Betrag", "a;Open;12.500", "b;Open;7.250,50", "c;Open;100.000"));
  assert.equal(eu.totals.openAmount, 119750.5);
  const us = run(csv("Deal name,Deal stage,Amount", "a,Open,12.500", "b,Open,7.25"));
  assert.equal(us.totals.openAmount, 19.75);
  assert.match(us.notes.join(" "), /1 amount such as 12.500 could be thousands or a decimal. Read as a decimal \(12.5\)/);
  // With nothing in the column to say otherwise, one mark followed by three digits is thousands, either mark.
  assert.equal(run(csv("Deal name;Deal stage;Amount", "a;Open;12.500", "b;Open;8.000")).totals.openAmount, 20500);
  assert.equal(run(csv("Deal name,Deal stage,Amount", 'a,Open,"12,500"', 'b,Open,"40,000"')).totals.openAmount, 52500);
  const mixed = run(csv("Deal name,Deal stage,Amount", 'a,Open,"12,500"', 'b,Open,"40,000"', 'c,Open,"99,5"'));
  assert.match(mixed.notes.join(" "), /2 amounts such as 12,500 could be thousands or a decimal/);
  for (const bad of ["10-20", "$1.2M", "1e5", "1,2,3", "--5"]) assert.equal(E.parseAmount(bad).bad, true, bad);
  assert.equal(E.parseAmount("5-").value, -5);
  assert.equal(E.parseAmount("1 234,50").value, 1234.5);
});

test("amounts: thousands separators both ways, currency signs and codes, brackets for negatives", () => {
  const v = (s) => E.parseAmount(s).value;
  assert.equal(v("12,500.50"), 12500.5);
  assert.equal(v("12.500,50"), 12500.5);
  assert.equal(v("1.234.567"), 1234567);
  assert.equal(v("€ 1 500"), 1500);
  assert.equal(v("USD 1,000.00"), 1000);
  assert.equal(v("(250)"), -250);
  assert.equal(v("-$250"), -250);
  assert.equal(v(""), null);
  assert.equal(E.parseAmount("TBD").bad, true);
  assert.equal(E.parseAmount("£99").currency, "GBP");
});

test("files: semicolons, tabs, a byte order mark, quoted line breaks, Windows-1252, UTF-16 and a zip are all handled or refused clearly", () => {
  const semi = run({ current: { name: "s.csv", text: "﻿Deal name;Deal stage;Amount\n\"Line\nbreak; inside\";Open;1.500,00\n" } });
  assert.equal(semi.totals.openAmount, 1500);
  assert.equal(semi.open[0].line, 2);
  assert.equal(run({ current: { name: "t.tsv", text: "Deal name\tDeal stage\tAmount\na\tOpen\t7\n" } }).totals.openAmount, 7);
  assert.equal(E.decode(new Uint8Array([0x43, 0x61, 0x66, 0xe9])), "Café");
  assert.equal(E.decode(new Uint8Array([0xff, 0xfe, 0x41, 0x00])).replace("﻿", ""), "A");
  assert.equal(E.decode(new Uint8Array([...Buffer.from("Deal name,Deal stage\nA,Open\n", "utf16le")])), "Deal name,Deal stage\nA,Open\n");
  assert.equal(run(csv("Record ID,Deal name,Deal stage,Amount", '4, "sp, ace",Open,7', "5,Total Wine: Renewal,Open,3")).totals.openAmount, 10);
  assert.throws(() => E.decode(new Uint8Array([0x50, 0x4b, 3, 4])), /zip or Excel/);
  assert.throws(() => run(csv('Deal name,Deal stage', '"never closed,Open')), /never closed/);
  assert.throws(() => run({ current: { name: "e.csv", text: "" } }), /empty/);
});

test("unknown columns are refused with the header list, and naming the columns fixes it", () => {
  const input = csv("Oportunidad,Fase,Monto,Dueño", "x,Abierta,100,", "y,Ganada,50,Ada");
  assert.throws(() => run(input), (e) => e.unrecognised === true && e.header.length === 4);
  const r = run(input, { columns: { name: "Oportunidad", stage: "Fase", amount: "Monto", owner: "Dueño" }, stages: { Ganada: "won" } });
  assert.deepEqual([r.totals.open, r.totals.won, r.totals.openAmount], [1, 1, 100]);
  assert.deepEqual(r.open[0].fails.map((f) => [f.key, f.column]), [["noOwner", "Dueño"]]);
  assert.throws(() => run(input, { columns: { stage: "Nope" } }), /no column named "Nope"/);
});

test("the earlier export is read with the same column choices, and says so when it cannot be read", () => {
  const cols = { id: "Clave", name: "Oportunidad", stage: "Fase", closeDate: "Cierre" };
  const input = { current: { name: "now.csv", text: "Clave,Oportunidad,Fase,Cierre\n1,x,Abierta,2027-03-01\n" }, earlier: { name: "old.csv", text: "Clave,Oportunidad,Fase,Cierre\n1,x,Abierta,2027-01-01\n" } };
  assert.deepEqual(fails(run(input, { columns: cols })), { 1: ["pushed"] });
  input.earlier.text = "A,B,C\n1,2,3\n";
  assert.throws(() => run(input, { columns: cols }), (e) => /earlier export's columns were not recognised/.test(e.message) && !e.unrecognised);
});

test("a deal a check cannot judge is counted and said, not passed in silence", () => {
  const r = run(csv(H, clean("a", { close: "soon" }), clean("b", { close: "" }), clean("c", { activity: "n/a" }), clean("d", { activity: "", created: "" }), clean("e")));
  assert.deepEqual(fails(r), {});
  assert.deepEqual([check(r, "pastClose").unjudged, check(r, "quiet").unjudged], [2, 2]);
  assert.match(E.ruleText("pastClose", r), /2 open deals had no readable close date, so this check could not judge them/);
});

test("the period: due by the end of this calendar quarter includes overdue deals, next quarter is the one after, and both still add up", () => {
  const input = csv(H, clean("a", { close: "2026-10-05" }), clean("b", { close: "2026-12-31" }), clean("c", { close: "2027-01-01" }), clean("d", { close: "2027-03-31" }), clean("e", { close: "2027-04-01" }), clean("f", { close: "" }));
  const q = run(input, { scope: "quarter" }), n = run(input, { scope: "next" });
  assert.deepEqual([q.open.map((d) => d.id), q.scope.label, q.scope.outside], [["a", "b"], "Due by 2026-12-31", 4]);
  assert.deepEqual([n.open.map((d) => d.id), n.scope.label], [["c", "d"], "Due 2027-01-01 to 2027-03-31"]);
  assert.deepEqual([q.totals.openAmount, q.totals.failAmount, q.totals.passAmount], [2000, 1000, 1000]);
  const s = E.audit(sample, { asOf: planted.asOf, scope: "quarter" });
  const rows = E.parseCsv(sample.current.text).slice(1).filter((r) => !r[2].startsWith("Closed") && r[8] <= "2026-12-31");
  assert.equal(s.totals.open, rows.length);
  assert.equal(s.totals.openAmount, rows.reduce((sum, r) => sum + Number(r[3]), 0));
  assert.equal(s.checks.reduce((sum, c) => sum + c.stepAmount, 0) + s.totals.passAmount, s.totals.openAmount);
  assert.throws(() => run(csv("Deal name,Deal stage", "a,Open"), { scope: "quarter" }), /needs a close date column/);
});

test("small fractions still add up, and the percentile holds at awkward sizes", () => {
  const r = run(csv("Deal name,Deal stage,Amount,Deal owner", "a,Open,0.004,", "b,Open,0.004,", "c,Open,0.004,", "d,Open,0.1,Ada", "e,Open,0.2,Ada"));
  const steps = r.checks.reduce((n, c) => n + c.stepAmount, 0);
  assert.ok(Math.abs(r.totals.openAmount - steps - r.totals.passAmount) < 1e-9);
  const list = Array.from({ length: 25 }, (_, i) => i + 1);
  assert.equal(E.percentile(list, 56), 14);
  for (let n = 1; n <= 300; n++) { const l = Array.from({ length: n }, (_, i) => i + 1); const v = E.percentile(l, 90); assert.ok(v / n >= 0.9 - 1e-12 && (v - 1) / n < 0.9, `n=${n}`); }
});

test("totals lines are skipped, wide rows are said, and what the moved check cannot compare is said", () => {
  const r = run(csv("Deal Name,Stage,Amount,Opportunity Owner", "a,Open,100,Ann", "b,Open,200,Ann", "Subtotal,,300,", "Total,,300,", "Total Wine: Renewal,Open,50,Ann"));
  assert.deepEqual([r.totals.openAmount, r.file.skipped], [350, 2]);
  assert.match(run(csv("Deal Name,Stage,Amount,Opportunity Owner", "a,Open,12,500,Ann")).notes.join(" "), /row 2 has more cells than the header/);
  const row = (id, name, close) => `${id},${name},Open,1000,${close}`, h = "Record ID,Deal name,Deal stage,Amount,Close date";
  const two = (now, then, o) => run({ current: { name: "now.csv", text: [h, ...now].join("\n") }, earlier: { name: "old.csv", text: [h, ...then].join("\n") } }, o);
  const unread = two([row(1, "a", "2027-03-01")], [row(1, "a", "Q4")]);
  assert.deepEqual([fails(unread), check(unread, "pushed").unjudged], [{}, 1]);
  assert.match(unread.notes.join(" "), /Close date moved later: 1 open deal could not be judged/);
  const repeated = two([row(1, "a", "2026-12-20"), row(1, "b", "2027-06-01")], [row(1, "a", "2026-12-20"), row(1, "b", "2027-06-01")], { minPushDays: 1 });
  assert.equal(check(repeated, "pushed").count, 0);
  assert.match(repeated.notes.join(" "), /could not be matched/);
  const mangled = run(csv(h, row("5.01E+10", "a", "2027-01-01"), row("5.01E+10", "b", "2027-01-01").replace("1000", "2000")));
  assert.equal(mangled.duplicateGroups.length, 0);
  const clash = two([row(1, "a", "12/15/2026")], [row(1, "a", "15/11/2026")]);
  assert.match(clash.notes.join(" "), /only work day first/);
  const money = run(csv("Deal name,Deal stage,Amount,Currency", "Renewal,Open,1000,USD", "Renewal,Open,1000,EUR"));
  assert.equal(money.duplicateGroups.length, 0);
});

test("mixed currencies are added with a warning; a company-currency column is preferred when exported", () => {
  const mixed = run(csv("Deal name,Deal stage,Amount,Currency", "a,Open,100,USD", "b,Open,100,EUR"));
  assert.match(mixed.notes.join(" "), /EUR, USD/);
  assert.equal(mixed.totals.currency, "");
  const home = run(csv("Deal name,Deal stage,Amount,Currency,Amount in company currency", "a,Open,100,USD,100", "b,Open,100,EUR,108"));
  assert.equal(home.totals.openAmount, 208);
  assert.match(home.notes.join(" "), /Amount in company currency/);
});

test("bad settings are refused", () => {
  assert.throws(() => run(sample, { quietDays: -1 }), /quietDays/);
  assert.throws(() => run(sample, { asOf: "2026-02-30" }), /asOf/);
  assert.throws(() => run(sample, { agePercentile: 10 }), /agePercentile/);
  assert.throws(() => run(sample, { stages: { x: "maybe" } }), /open, won or closed/);
  assert.throws(() => run(sample, { scope: "year" }), /scope/);
  assert.throws(() => run(sample, { minPushDays: 0 }), /minPushDays/);
});

test("a 100,000 row export is audited in a few seconds and still adds up", () => {
  const lines = [H];
  for (let i = 0; i < 100000; i++) lines.push(clean(`L${i}`, { stage: i % 5 === 0 ? "Closed won" : "Open", close: i % 7 === 0 ? "2026-10-01" : "2027-03-01", owner: i % 11 === 0 ? "" : "Ada", amount: 1000 + (i % 50) }));
  const text = lines.join("\n");
  const start = Date.now();
  const r = run({ current: { name: "big.csv", text } });
  const ms = Date.now() - start;
  assert.equal(r.totals.rows, 100000);
  assert.equal(r.checks.reduce((n, c) => n + c.stepAmount, 0) + r.totals.passAmount, r.totals.openAmount);
  assert.ok(ms < 8000, `took ${ms} ms`);
});

/* ---------- the page keeps the file in the browser ---------- */

test("the page cannot send data anywhere: its policy blocks connections and its code makes none", () => {
  const html = read("index.html");
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /form-action 'none'/);
  for (const file of ["src/engine.js", "web/app.js"]) {
    const code = read(file);
    for (const word of ["fetch(", "XMLHttpRequest", "WebSocket", "sendBeacon", "EventSource", "localStorage", "sessionStorage", "indexedDB", "document.cookie", "importScripts", "innerHTML", "eval("]) assert.ok(!code.includes(word), `${file} uses ${word}`);
  }
  assert.ok(!/https?:\/\//.test(html.replace(/<!--[\s\S]*?-->/g, "")), "index.html links out");
});

test("the README states the sample numbers the engine produces", () => {
  const text = read("README.md"), t = result.totals;
  for (const n of [t.openAmount, t.failAmount, t.passAmount]) assert.ok(text.includes(E.money(n, "USD")), E.money(n, "USD"));
  for (const c of result.checks) if (c.stepAmount) assert.ok(text.includes(E.money(c.stepAmount, "USD")), c.label);
  assert.ok(![0x2014, 0x2013].some((c) => text.includes(String.fromCharCode(c))), "dashes");
});

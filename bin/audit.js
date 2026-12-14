#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const E = require("../src/engine.js");

const USAGE = `Usage: node bin/audit.js <deals.csv> [options]
Reads one deals or opportunities export (HubSpot or Salesforce CSV) and walks the open pipeline total down, check by check.

  --earlier FILE          an older export of the same deals; turns on "${E.LABELS.pushed}"
  --as-of YYYY-MM-DD      the date ages are measured from (default: today)
  --quiet-days N          quiet when the last activity is more than N days old (default: ${E.DEFAULTS.quietDays})
  --close-grace-days N    overdue when the close date is more than N days ago (default: ${E.DEFAULTS.closeGraceDays})
  --min-push-days N       a close date has moved when it is at least N days later than before (default: ${E.DEFAULTS.minPushDays})
  --closing PERIOD        all, quarter (due by the end of this calendar quarter) or next (due next quarter); default all
  --age-percentile N      compare open deals with this percentile of won deals' days to close (default: ${E.DEFAULTS.agePercentile})
  --min-won N             won deals needed before that comparison runs (default: ${E.DEFAULTS.minWon})
  --date-order mdy|dmy    how to read dates such as 03/04/2026 (default: decided from the values)
  --column FIELD=HEADER   read FIELD from the column named HEADER (repeatable). Fields: ${E.FIELDS.join(", ")}
  --stage NAME=KIND       treat stage NAME as open, won or closed (repeatable)
  --fix-list FILE         write the failing deals to FILE as CSV
  --summary               the walk only, without the rows
  --json                  everything as JSON
`;

function parseArgs(argv) {
  const out = { files: [], options: { columns: {}, stages: {} } };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value.`); return argv[++i]; };
    const whole = () => { const v = value(); if (!/^\d+$/.test(v)) throw new Error(`${a} needs a whole number of 0 or more.`); return Number(v); };
    const pair = () => { const v = value(), at = v.lastIndexOf("="); if (at < 1) throw new Error(`${a} needs NAME=VALUE.`); return [v.slice(0, at), v.slice(at + 1)]; };
    if (a === "--json") out.json = true;
    else if (a === "--summary") out.summary = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--earlier") out.earlier = value();
    else if (a === "--fix-list") out.fixList = value();
    else if (a === "--as-of") out.options.asOf = value();
    else if (a === "--quiet-days") out.options.quietDays = whole();
    else if (a === "--close-grace-days") out.options.closeGraceDays = whole();
    else if (a === "--min-push-days") out.options.minPushDays = whole();
    else if (a === "--closing") out.options.scope = value();
    else if (a === "--age-percentile") out.options.agePercentile = whole();
    else if (a === "--min-won") out.options.minWon = whole();
    else if (a === "--date-order") out.options.dateOrder = value();
    else if (a === "--column") { const [k, v] = (() => { const v = value(), at = v.indexOf("="); if (at < 1) throw new Error("--column needs FIELD=HEADER."); return [v.slice(0, at), v.slice(at + 1)]; })(); out.options.columns[k] = v; }
    else if (a === "--stage") { const [k, v] = pair(); out.options.stages[k] = v; }
    else if (a.startsWith("--")) throw new Error(`Unknown option ${a}.`);
    else out.files.push(a);
  }
  return out;
}

function report(r, summary) {
  const t = r.totals;
  const val = (amount, count) => (t.hasAmount ? E.money(amount, t.currency) : E.plural(count, "deal"));
  const fig = (s) => String(s).padStart(14);
  const out = [E.headText(r), "", E.walkText(r)];

  if (!summary) {
    for (const c of r.checks.filter((x) => x.checked && x.count)) {
      out.push("", `${c.label}: ${E.plural(c.count, "deal")}, ${val(c.amount, c.count)}`, `  ${E.ruleText(c.key, r)}`);
      const idWidth = Math.max(8, ...c.rows.map((d) => (d.id || "").length)) + 2;
      for (const d of c.rows) {
        const f = d.fails.find((x) => x.key === c.key);
        out.push(`  row ${String(d.line).padEnd(6)}${(d.id || "").padEnd(idWidth)}${(d.name || "(no name)").slice(0, 44).padEnd(46)}${fig(d.amount === null ? "" : E.money(d.amount, d.currency))}   ${E.evidenceText(f)}${d.step !== c.key ? `   [already counted under: ${r.labels[d.step]}]` : ""}`);
      }
    }
    if (r.owners.length > 1) {
      out.push("", "By owner (open, of which failing)");
      for (const o of r.owners) out.push(`  ${(o.owner || "(no owner column)").slice(0, 40).padEnd(42)}${fig(val(o.amount, o.count))}${fig(val(o.failAmount, o.failCount))}   ${o.failCount} of ${E.plural(o.count, "deal")}`);
    }
  }
  if (r.notes.length) out.push("", "Notes", ...r.notes.map((n) => `  ${n}`));
  return out.join("\n") + "\n";
}

function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); } catch (e) { process.stderr.write(`${e.message}\n\n${USAGE}`); return 2; }
  if (args.help || !args.files.length) { process.stdout.write(USAGE); return args.help ? 0 : 2; }
  try {
    if (args.files.length > 1) throw new Error("Give one deals file. An older export of the same deals goes after --earlier.");
    const read = (p) => ({ name: path.basename(p), text: E.decode(new Uint8Array(fs.readFileSync(p))) });
    const result = E.audit({ current: read(args.files[0]), earlier: args.earlier ? read(args.earlier) : null }, args.options);
    if (args.fixList) fs.writeFileSync(args.fixList, E.fixListCsv(result));
    // Text from the file is printed as text: control characters are dropped so a cell cannot drive the terminal.
    process.stdout.write(args.json ? JSON.stringify(result, null, 2) + "\n" : report(result, args.summary).replace(/[\u0000-\u0008\u000b-\u001f\u007f\u009b]/g, ""));
    return 0;
  } catch (e) {
    process.stderr.write(`${e.message}\n${e.header ? `Columns in the file: ${e.header.join(", ")}\nName them with --column, for example --column stage="${e.header[0]}". The earlier export is read with the same names.\n` : ""}`);
    return 1;
  }
}

if (require.main === module) process.exitCode = main();
module.exports = { report, parseArgs };

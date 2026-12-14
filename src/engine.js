/* CRM Trust Audit engine. One file, no dependencies, used unchanged by the page (<script>) and the command line (require).
   It reads one deals or opportunities export, and optionally an earlier export of the same deals, and walks the open
   pipeline total down through a fixed list of checks. Every open deal lands in at most one step, so the steps add up. */
(function (root) {
  "use strict";

  const DEFAULTS = {
    asOf: null,          // YYYY-MM-DD; null means today
    quietDays: 30,       // quiet when the last activity is MORE than this many days before the as-of date
    closeGraceDays: 0,   // overdue when the close date is MORE than this many days before the as-of date
    minPushDays: 14,     // a close date counts as moved when it is at least this many days later than in the earlier export
    scope: "all",        // all | quarter | next: every open deal, those due by the end of this calendar quarter, or due in the next one
    agePercentile: 90,   // "open too long" compares with this percentile of the won deals' create-to-close days
    minWon: 20,          // fewer won deals than this and the age check does not run
    dateOrder: "auto",   // auto | mdy | dmy, for dates such as 03/04/2026
    columns: {},         // { field: "Header text" } to override what the header matching found; "" leaves a field unread
    stages: {},          // { "Stage name": "open" | "won" | "closed" } to override how a stage is read
  };

  // The order is the order of the walk: a deal that fails several checks is subtracted at the first one.
  const CHECKS = ["duplicate", "pastClose", "pushed", "noOwner", "quiet", "aged", "noAmount"];
  const LABELS = {
    duplicate: "Counted twice",
    pastClose: "Close date already passed",
    pushed: "Close date moved later",
    noOwner: "No owner",
    quiet: "No recent activity",
    aged: "Older than most won deals",
    noAmount: "No amount",
  };
  const FIELD_LABELS = {
    id: "Record ID", name: "Deal name", company: "Company", pipeline: "Pipeline", stage: "Stage", amount: "Amount",
    amountHome: "Amount in company currency", currency: "Currency", owner: "Owner", created: "Create date",
    closeDate: "Close date", lastActivity: "Last activity date", closed: "Closed flag", won: "Won flag", lost: "Lost flag",
  };

  // Header names, compared in lower case with accents and everything but letters and digits removed.
  // English HubSpot labels, Salesforce report labels and API names, then HubSpot's Spanish, Portuguese, French and German labels.
  const ALIASES = {
    id: ["recordid", "dealid", "opportunityid", "id", "hsobjectid", "iddelregistro", "iddoregistro", "iddefichedinformations", "datensatzid", "idderegistro"],
    name: ["dealname", "opportunityname", "name", "nombredelnegocio", "nomedonegocio", "nomdelatransaction"],
    company: ["associatedcompany", "associatedcompanyprimary", "associatedcompanyname", "associatedcompanynames", "companyname", "accountname", "account", "associatedcompanyids", "accountid"],
    pipeline: ["pipeline"],
    stage: ["dealstage", "stage", "stagename", "etapadelnegocio", "fasedonegocio", "phasedelatransaction", "dealphase", "etapadonegocio"],
    amountHome: ["amountincompanycurrency", "amountconverted", "amountinhomecurrency", "valorenladivisadelaempresa", "valornamoedadaempresa", "montantdansladevisedelentreprise", "betraginunternehmenswahrung"],
    amount: ["amount", "opportunityamount", "cantidad", "valor", "montant", "betrag"],
    currency: ["currency", "amountcurrency", "currencyisocode", "opportunitycurrency", "dealcurrencycode", "moneda", "moeda", "devise", "wahrung"],
    owner: ["dealowner", "opportunityowner", "owner", "ownername", "ownerfullname", "hubspotownerid", "ownerid", "propietariodelnegocio", "proprietariodonegocio", "proprietairedelatransaction", "furdealzustandigermitarbeiter"],
    created: ["createdate", "createddate", "fechadecreacion", "datadacriacao", "datedecreation", "erstellungsdatum", "datadecriacao"],
    closeDate: ["closedate", "fechadecierre", "datadefechamento", "datedefermeture", "abschlussdatum"],
    lastActivity: ["lastactivitydate", "lastactivity", "noteslastupdated", "ultimafechadeactividad", "datadaultimaatividade", "datedeladerniereactivite", "datumderletztenaktivitat", "ultimaactividad"],
    closed: ["closed", "isclosed", "isdealclosed", "hsisclosed", "elnegocioestacerrado", "onegocioestafechado", "latransactionestfermee", "istdealabgeschlossen"],
    won: ["won", "iswon", "isclosedwon", "hsisclosedwon", "escierreganado", "enegociofechado", "latransactionestconclue", "istabgeschlossenundgewonnen"],
    lost: ["isclosedlost", "hsisclosedlost", "escerradoperdido", "enegocioperdido", "estfermeperdu", "istabgeschlossenundverloren"],
  };
  const FIELDS = Object.keys(ALIASES);

  const NO_OWNER = new Set(["", "-", "--", "unassigned", "(unassigned)", "no owner", "(no owner)", "none", "n/a", "null", "sin propietario", "sem proprietario"]);
  const GONE_OWNER = /deactivated|removed user|\(removed\)|inactive user/i;
  const LEGAL_SUFFIX = new Set(["inc", "incorporated", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "gmbh", "srl", "sas", "sa", "bv", "plc", "pty", "ag"]);
  const TRUE = new Set(["true", "1", "yes", "y", "si", "oui", "ja", "sim", "verdadero", "vrai", "wahr", "verdadeiro"]);
  const FALSE = new Set(["false", "0", "no", "n", "non", "nein", "nao", "falso", "faux", "falsch"]);
  const WON = /(^|\s)(won|ganad[oa]|ganh[oa]|gagnee?|gewonnen)(\s|$)/;
  const LOST = /(^|\s)(lost|not won|no decision|disqualified|unqualified|abandoned|cancell?ed|dead|churned|rejected|perdid[oa]|perdue?|verloren|descartad[oa]|cancelad[oa])(\s|$)/;
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
  const MONTH_FIRST = new RegExp(`^${MONTH}\\.? (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})`, "i");
  const DAY_FIRST = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[ -]${MONTH}\\.?,?[ -](\\d{4})`, "i");

  class AuditError extends Error {
    constructor(message, extra) { super(message); Object.assign(this, extra || {}); }
  }

  /* ---------- CSV ---------- */

  function decode(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new AuditError("This is a zip or Excel file, not a CSV. HubSpot zips larger exports: unzip it first, or export as CSV.");
    // UTF-16 with no byte order mark: every other byte of plain text is zero.
    let even = 0, odd = 0;
    const head = Math.min(bytes.length, 400);
    for (let i = 0; i < head; i++) if (bytes[i] === 0) { if (i % 2) odd++; else even++; }
    if (odd > head / 5) return new TextDecoder("utf-16le").decode(bytes);
    if (even > head / 5) return new TextDecoder("utf-16be").decode(bytes);
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return new TextDecoder("windows-1252").decode(bytes); }
  }

  function sniffDelimiter(text) {
    const counts = { ",": 0, ";": 0, "\t": 0, "|": 0 };
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '"') quoted = !quoted;
      else if (!quoted && (c === "\n" || c === "\r")) break;
      else if (!quoted && c in counts) counts[c]++;
    }
    return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  }

  function parseCsv(input) {
    const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
    const delim = sniffDelimiter(text);
    const n = text.length, records = [];
    const end = (from) => { let j = from; while (j < n && text[j] !== delim && text[j] !== "\n" && text[j] !== "\r") j++; return j; };
    let record = [], i = 0;
    while (i < n) {
      let field = "";
      if (text[i] === " ") { let k = i; while (text[k] === " ") k++; if (text[k] === '"') i = k; } // a space before an opening quote
      if (text[i] === '"') {
        i++;
        for (;;) {
          const q = text.indexOf('"', i);
          if (q < 0) throw new AuditError("A quoted field is never closed, so the file cannot be read reliably.");
          field += text.slice(i, q);
          if (text[q + 1] === '"') { field += '"'; i = q + 2; } else { i = q + 1; break; }
        }
      }
      const j = end(i);
      record.push(field + text.slice(i, j));
      i = j;
      if (i >= n) break;
      if (text[i] === delim) { i++; if (i >= n) record.push(""); continue; }
      if (text[i] === "\r" && text[i + 1] === "\n") i++;
      i++;
      records.push(record);
      record = [];
    }
    if (record.length) records.push(record);
    return records;
  }

  const squash = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const words = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/&/g, " and ").replace(/\./g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  // A table: { file, header, columns: {field: index}, rows: [{line, cells}], skipped: [line] }
  function readTable(text, file, overrides) {
    const records = parseCsv(text);
    let offset = 1; // blank lines above the header still count as spreadsheet rows
    while (records.length && records[0].every((c) => c.trim() === "")) { records.shift(); offset++; }
    if (!records.length) throw new AuditError(`${file}: the file is empty.`);
    const header = records[0].map((h) => h.trim());
    const keys = header.map(squash);
    const columns = {};
    for (const field of FIELDS) {
      const hit = ALIASES[field].map((a) => keys.indexOf(a)).find((i) => i >= 0);
      if (hit !== undefined) columns[field] = hit;
    }
    for (const [field, name] of Object.entries(overrides || {})) {
      if (!FIELDS.includes(field)) throw new AuditError(`Unknown field "${field}". Fields: ${FIELDS.join(", ")}.`);
      if (name === "") { delete columns[field]; continue; }
      const at = header.findIndex((h) => h === name || squash(h) === squash(name));
      if (at < 0) throw new AuditError(`${file}: no column named "${name}".`, { header, file });
      columns[field] = at;
    }
    if (!["name", "stage", "amount", "amountHome", "closeDate", "owner"].some((f) => f in columns)) {
      throw new AuditError(`${file}: none of its columns were recognised as deal fields. Choose which column is which below.`, { header, file, unrecognised: true });
    }
    const rows = [], skipped = [], wide = [];
    for (let i = 1; i < records.length; i++) {
      const cells = records[i], line = i + offset; // the row number a spreadsheet shows, with the header as row 1
      let filled = 0;
      for (const c of cells) if (c.trim() !== "") filled++;
      if (!filled) continue;
      // Salesforce report footers and totals lines: one filled cell, or a known footer phrase in the first one.
      const first = cells.find((c) => c.trim() !== "").trim();
      const footer = header.length > 2 && (filled === 1 || /^(confidential information|copyright \(c\)|grand totals?|generated by:)/i.test(first)) && filled <= 2;
      // A totals line: the first filled cell is only the word Total, Subtotal, Sum or Count.
      const totals = /^(sub ?|grand )?totals?:?$|^(sum|count):?$/i.test(first);
      if (cells.length > header.length && cells.slice(header.length).some((c) => c.trim() !== "")) wide.push(line);
      if (footer || totals) skipped.push(line); else rows.push({ line, cells });
    }
    return { file, header, columns, rows, skipped, wide };
  }

  /* ---------- values ---------- */

  // Which way round a column writes numbers: "eu" (1.234,50), "us" (1,234.50) or "" when nothing in it settles the question.
  function amountStyle(values) {
    let eu = false, us = false;
    for (const v of values) {
      const s = String(v).replace(/[^\d.,]/g, "");
      const dot = s.lastIndexOf("."), comma = s.lastIndexOf(",");
      if (dot >= 0 && comma >= 0) { if (comma > dot) eu = true; else us = true; }
      else if (comma >= 0) { if (/,\d{1,2}$/.test(s) && s.split(",").length === 2) eu = true; else if (s.split(",").length > 2) us = true; }
      else if (dot >= 0) { if (/\.\d{1,2}$/.test(s) && s.split(".").length === 2) us = true; else if (s.split(".").length > 2) eu = true; }
    }
    return eu && !us ? "eu" : us && !eu ? "us" : "";
  }

  function parseAmount(raw, style) {
    let s = String(raw).trim();
    if (!s) return { value: null, bad: false, currency: "" };
    const code = (s.match(/^([A-Z]{3})(?![A-Za-z])|(?<![A-Za-z])([A-Z]{3})$/) || []).slice(1).find(Boolean);
    const currency = code || (s.includes("\u20ac") ? "EUR" : s.includes("\u00a3") ? "GBP" : s.includes("$") ? "USD" : "");
    s = s.replace(/^[A-Z]{3}\s*|\s*[A-Z]{3}$/g, "").replace(/[$\u20ac\u00a3\s\u00a0\u202f']/g, "");
    const negative = /^\(.*\)$/.test(s) || /^[-\u2212]/.test(s) || /[-\u2212]$/.test(s);
    s = s.replace(/^\((.*)\)$/, "$1").replace(/^[-+\u2212]/, "").replace(/[-\u2212]$/, "");
    const bad = { value: null, bad: true, currency: "" };
    if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) return bad;
    const dots = s.split(".").length - 1, commas = s.split(",").length - 1;
    let ambiguous = false;
    if (dots && commas) {
      const euro = s.lastIndexOf(",") > s.lastIndexOf(".");
      if (!(euro ? /^\d{1,3}(\.\d{3})*,\d+$/ : /^\d{1,3}(,\d{3})*\.\d+$/).test(s)) return bad;
      s = euro ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
    } else if (commas) {
      const grouped = /^\d{1,3}(,\d{3})+$/.test(s);
      if (grouped && (commas > 1 || style !== "eu")) s = s.replace(/,/g, "");
      else if (commas === 1) { ambiguous = grouped; s = s.replace(",", "."); }
      else return bad;
    } else if (dots) {
      const grouped = /^\d{1,3}(\.\d{3})+$/.test(s);
      if (grouped && (dots > 1 || style !== "us")) s = s.replace(/\./g, "");
      else if (dots > 1) return bad;
      else if (grouped) ambiguous = true; // 12.500 in a column that elsewhere uses the dot for decimals
    }
    return { value: (negative ? -1 : 1) * Number(s), bad: false, currency, ambiguous };
  }

  const dayNumber = (y, m, d) => {
    const t = Date.UTC(y, m - 1, d), back = new Date(t);
    return back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d ? t / 86400000 : null;
  };
  const isoDay = (day) => new Date(day * 86400000).toISOString().slice(0, 10);
  const SLASH = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})(?!\d)/;

  // The date as written in the file. A time of day and a time zone, if present, are ignored.
  function parseDate(raw, order) {
    const s = String(raw).trim().replace(/^[A-Za-z]+, +/, ""); // "Monday, November 30, 2026"
    if (!s) return { day: null, bad: false };
    let day = null, m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/))) day = dayNumber(+m[1], +m[2], +m[3]);
    else if ((m = s.match(SLASH))) {
      const y = m[3].length === 2 ? (+m[3] >= 70 ? 1900 : 2000) + +m[3] : +m[3];
      day = order === "dmy" ? dayNumber(y, +m[2], +m[1]) : dayNumber(y, +m[1], +m[2]);
    } else if ((m = s.match(MONTH_FIRST))) day = dayNumber(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]);
    else if ((m = s.match(DAY_FIRST))) day = dayNumber(+m[3], MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1]);
    return { day, bad: day === null };
  }

  // Dates such as 03/04/2026: decide day-first or month-first from the values themselves.
  function detectDateOrder(values) {
    let dmy = false, mdy = false, any = false;
    for (const v of values) {
      const m = String(v).trim().match(SLASH);
      if (!m) continue;
      any = true;
      if (+m[1] > 12) dmy = true;
      if (+m[2] > 12) mdy = true;
    }
    if (dmy && mdy) return { order: "mdy", guessed: true, conflict: true };
    if (dmy && !mdy) return { order: "dmy", guessed: false };
    if (mdy && !dmy) return { order: "mdy", guessed: false };
    return { order: "mdy", guessed: any };
  }

  function companyKey(name) {
    const parts = words(name).split(" ").filter(Boolean);
    while (parts.length > 1 && LEGAL_SUFFIX.has(parts[parts.length - 1])) parts.pop();
    return parts.join(" ");
  }
  const ownerState = (raw) => (NO_OWNER.has(words(raw)) || NO_OWNER.has(String(raw).trim().toLowerCase()) ? "none" : GONE_OWNER.test(raw) ? "gone" : "");

  // Nearest-rank percentile of a sorted list: the smallest value with at least p percent of the list at or below it.
  const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil((p * sorted.length) / 100 - 1e-9) - 1)];
  const sum = (rows) => Math.round(rows.reduce((n, r) => n + (r.amount || 0), 0) * 1e6) / 1e6;
  const byAmount = (a, b) => (b.amount || 0) - (a.amount || 0) || a.line - b.line;

  /* ---------- reading deals ---------- */

  // How a stage name is read when the export has no closed or won flag and you have not said otherwise.
  function stageKindByName(stage) {
    // HubSpot can write the pipeline after the stage, as in "Closed won (Sales Pipeline)".
    const whole = words(stage.replace(/['’]/g, "")), cut = words(stage.replace(/\s*\([^()]*\)\s*$/, "").replace(/['’]/g, ""));
    const bare = /^(closed?|cerrad[oa]|fechad[oa])$/.test(cut) ? whole : cut, tight = bare.replace(/ /g, ""); // "Closed (Won)" keeps its bracket
    if (LOST.test(bare) || tight.includes("closedlost")) return "closed";
    if (WON.test(bare) || tight.includes("closedwon")) return "won";
    return /^(closed?|cerrad[oa]|fechad[oa])( |$)/.test(bare) ? "closed" : "open";
  }

  function readDeals(t, settings, order, notes, quietly) {
    const col = t.columns, has = (f) => f in col;
    const get = (r, f) => (has(f) ? (r.cells[col[f]] || "").trim() : "");
    const amountField = has("amountHome") ? "amountHome" : "amount";
    const style = has(amountField) ? amountStyle(t.rows.map((r) => r.cells[col[amountField]] || "")) : "";
    const stageKind = new Map(Object.entries(settings.stages).map(([k, v]) => [squash(k), v]));
    let badDates = 0, badAmounts = 0, ambiguous = 0, example = "";
    const deals = t.rows.map((r) => {
      const stage = get(r, "stage");
      const amount = has(amountField) ? parseAmount(get(r, amountField), style) : { value: null, bad: false, currency: "" };
      if (amount.bad) badAmounts++;
      if (amount.ambiguous) { ambiguous++; example = example || get(r, amountField); }
      const d = {
        line: r.line, id: get(r, "id"), name: get(r, "name"), company: get(r, "company").split(";")[0].trim(), pipeline: get(r, "pipeline"), stage,
        owner: get(r, "owner"), amount: amount.value, amountRaw: has(amountField) ? get(r, amountField) : "",
        currency: amountField === "amountHome" ? "" : get(r, "currency").toUpperCase() || amount.currency,
        // An amount the CRM did not convert: it cannot be added to a company-currency total, and must not vanish quietly.
        unconverted: amountField === "amountHome" && !get(r, "amountHome") && parseAmount(get(r, "amount"), "").value ? `${get(r, "amount")} ${get(r, "currency")}`.trim() : "",
      };
      for (const f of ["created", "closeDate", "lastActivity"]) {
        const raw = get(r, f), p = parseDate(raw, order);
        if (p.bad) badDates++;
        d[f] = { raw, day: p.day, bad: p.bad };
      }
      // How the deal's state is decided, most explicit first: your override, the export's own flags, then the stage name.
      const forced = stageKind.get(squash(stage));
      const flag = (f) => { const v = words(get(r, f)); return TRUE.has(v) ? true : FALSE.has(v) ? false : null; };
      const won = flag("won"), lost = flag("lost"), closed = flag("closed");
      if (forced) d.kind = forced;
      else if (won === true) d.kind = "won";
      else if (lost === true || closed === true) d.kind = "closed";
      else if (closed === false || (won === false && lost === false)) d.kind = "open";
      else d.kind = stageKindByName(stage);
      return d;
    });
    if (!quietly) {
      if (badDates) notes.push(`${t.file}: ${badDates} date ${badDates === 1 ? "value" : "values"} could not be read. A check that needs one of them could not judge that deal.`);
      if (badAmounts) notes.push(`${t.file}: ${badAmounts} amount ${badAmounts === 1 ? "value" : "values"} could not be read. Those deals are listed under ${LABELS.noAmount}.`);
      if (ambiguous) notes.push(`${t.file}: ${ambiguous} ${ambiguous === 1 ? "amount" : "amounts"} such as ${example} could be thousands or a decimal. Read as a decimal (${parseAmount(example, style).value}) because other amounts in the column use that mark for decimals. Check the amount column if the total looks small.`);
      const left = deals.filter((d) => d.kind === "open" && d.unconverted);
      if (left.length) notes.push(`${plural(left.length, "open deal")} ${left.length === 1 ? "has" : "have"} an amount but a blank "${t.header[col.amountHome]}" (check the exchange rate in the CRM): ${left.slice(0, 5).map((d) => d.unconverted).join(", ")}${left.length > 5 ? " and more" : ""}. ${left.length === 1 ? "It adds" : "They add"} nothing to the total, so the total is too low.`);
      if (amountField === "amountHome") notes.push(`Money is read from "${t.header[col.amountHome]}", already in one currency.`);
    }
    return deals;
  }

  /* ---------- checks ---------- */

  const MANGLED_ID = /^\d(\.\d+)?E\+\d+$/i; // a long ID a spreadsheet rewrote as 5.01E+10: many records end up sharing it
  // Copies are exact: the same record ID twice, or the same name, company, pipeline and amount.
  // Same name and company with a different amount is left alone: it is more often a second deal than a copy.
  function findDuplicates(open) {
    const groups = [], taken = new Set();
    const collect = (keyOf, basis) => {
      const buckets = new Map();
      for (const d of open) {
        if (taken.has(d)) continue;
        const key = keyOf(d);
        if (key) (buckets.get(key) || buckets.set(key, []).get(key)).push(d);
      }
      for (const rows of buckets.values()) {
        if (rows.length < 2) continue;
        const sorted = [...rows].sort((a, b) => a.line - b.line);
        for (const c of sorted.slice(1)) taken.add(c);
        groups.push({ kept: sorted[0], copies: sorted.slice(1), basis: typeof basis === "function" ? basis(sorted[0]) : basis });
      }
    };
    collect((d) => (MANGLED_ID.test(d.id) ? "" : d.id), "Same record ID as");
    collect((d) => (words(d.name) && d.amount !== null ? `${words(d.name)}|${companyKey(d.company)}|${words(d.pipeline)}|${d.amount}|${d.currency}` : ""),
      (d) => (companyKey(d.company) ? "Same name, company and amount as" : "Same name and amount, with no company, as"));
    return groups.sort((a, b) => a.kept.line - b.kept.line);
  }

  // Calendar quarters counted from the as-of date. A fiscal year that starts in another month is not known to the file.
  function scopes(asOf) {
    const d = new Date(asOf * 86400000), y = d.getUTCFullYear(), q = Math.floor(d.getUTCMonth() / 3);
    const day = (year, month, date) => Date.UTC(year, month, date) / 86400000;
    const end = day(y, q * 3 + 3, 0), nextEnd = day(y, q * 3 + 6, 0);
    return [
      { key: "all", label: "All open deals", title: "Open pipeline in the file", test: () => true },
      { key: "quarter", label: `Due by ${isoDay(end)}`, title: `Open pipeline due by ${isoDay(end)}`, test: (c) => c !== null && c <= end },
      { key: "next", label: `Due ${isoDay(end + 1)} to ${isoDay(nextEnd)}`, title: `Open pipeline due ${isoDay(end + 1)} to ${isoDay(nextEnd)}`, test: (c) => c !== null && c > end && c <= nextEnd },
    ];
  }

  function audit(input, options) {
    const settings = { ...DEFAULTS, ...(options || {}) };
    for (const k of ["quietDays", "closeGraceDays", "minWon", "minPushDays"]) {
      if (!Number.isInteger(settings[k]) || settings[k] < 0) throw new AuditError(`${k} must be a whole number of 0 or more.`);
    }
    if (settings.minPushDays < 1) throw new AuditError("minPushDays must be 1 or more.");
    if (!Number.isInteger(settings.agePercentile) || settings.agePercentile < 50 || settings.agePercentile > 100) throw new AuditError("agePercentile must be a whole number from 50 to 100.");
    if (!["auto", "mdy", "dmy"].includes(settings.dateOrder)) throw new AuditError("dateOrder must be auto, mdy or dmy.");
    if (!["all", "quarter", "next"].includes(settings.scope)) throw new AuditError("scope must be all, quarter or next.");
    for (const v of Object.values(settings.stages)) if (!["open", "won", "closed"].includes(v)) throw new AuditError("A stage can be set to open, won or closed.");
    const today = new Date();
    settings.asOf = settings.asOf || `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const asOf = /^\d{4}-\d{2}-\d{2}$/.test(settings.asOf) ? parseDate(settings.asOf, "mdy").day : null;
    if (asOf === null) throw new AuditError("asOf must be a real date written YYYY-MM-DD.");
    if (!input || !input.current) throw new AuditError("No file to audit.");

    const notes = [];
    const t = readTable(input.current.text, input.current.name, settings.columns);
    const has = (f) => f in t.columns;
    const head = (f) => (has(f) ? t.header[t.columns[f]] : "");
    let et = null;
    if (input.earlier) {
      // The earlier export is read with the same column choices, wherever it has those columns.
      const same = Object.fromEntries(Object.entries(settings.columns).filter(([, name]) => name === "" || input.earlier.text.includes(name)));
      try { et = readTable(input.earlier.text, input.earlier.name, same); }
      catch (e) { throw new AuditError(e.unrecognised ? `${input.earlier.name}: the earlier export's columns were not recognised. It needs the same column names as ${t.file}.` : e.message); }
    }

    // One reading of day-first or month-first for both files, decided from all their dates together.
    let order = settings.dateOrder;
    if (order === "auto") {
      const values = [];
      for (const table of [t, et]) if (table) for (const f of ["created", "closeDate", "lastActivity"]) if (f in table.columns) for (const r of table.rows) values.push(r.cells[table.columns[f]] || "");
      const found = detectDateOrder(values);
      order = found.order;
      if (found.conflict) notes.push("Some dates only work day first (15/11/2026) and others only month first (11/15/2026). Read as month first, so the others could not be read. If the two exports use different formats, re-export one of them.");
      else if (found.guessed) notes.push("Dates such as 03/04/2026 could be day first or month first, and nothing in the file settles it. Read as month first; change the date format if that is wrong.");
    }

    const deals = readDeals(t, settings, order, notes, false);
    if (t.skipped.length) notes.push(`${t.file}: ${t.skipped.length === 1 ? "row" : "rows"} ${t.skipped.slice(0, 8).join(", ")}${t.skipped.length > 8 ? " and more" : ""} skipped as a report footer or totals line.`);
    for (const table of [t, et]) if (table && table.wide.length) notes.push(`${table.file}: ${table.wide.length === 1 ? "row" : "rows"} ${table.wide.slice(0, 8).join(", ")}${table.wide.length > 8 ? " and more" : ""} ${table.wide.length === 1 ? "has" : "have"} more cells than the header. A value with a comma was probably not quoted, so ${table.wide.length === 1 ? "that row" : "those rows"} may be read from the wrong columns.`);
    if (!has("stage") && !has("closed") && !has("won")) notes.push("No stage column and no closed flag: every row is treated as open.");

    const allOpen = deals.filter((d) => d.kind === "open");
    const won = deals.filter((d) => d.kind === "won");
    const hasAmount = has("amount") || has("amountHome");
    for (const d of allOpen) d.fails = [];
    const fail = (d, key, evidence) => d.fails.push({ key, ...evidence });
    const checks = {};
    const skip = (key, why) => { checks[key] = { key, checked: false, why }; };
    const ran = (key, extra) => { checks[key] = { key, checked: true, ...(extra || {}) }; };
    const cannot = { pastClose: new Set(), pushed: new Set(), quiet: new Set(), aged: new Set() }; // deals a check had no readable value to judge

    // 1. Counted twice.
    let groups = [];
    if (has("name") || has("id")) {
      groups = findDuplicates(allOpen);
      for (const g of groups) {
        g.kept.copies = g.copies.map((c) => c.line);
        const who = [g.kept.id, g.kept.amount === null ? "" : money(g.kept.amount, g.kept.currency), g.kept.owner].filter(Boolean).join(", ");
        for (const c of g.copies) fail(c, "duplicate", { column: g.basis, value: `row ${g.kept.line}${who ? ` (${who})` : ""}`, detail: "which stays in the total", keptLine: g.kept.line });
      }
      ran("duplicate", { groups: groups.length });
    } else skip("duplicate", "no deal name or record ID column");

    // 2. Close date already passed.
    if (has("closeDate")) {
      for (const d of allOpen) {
        if (d.closeDate.day === null) { cannot.pastClose.add(d); continue; }
        const days = asOf - d.closeDate.day;
        if (days > settings.closeGraceDays) fail(d, "pastClose", { column: head("closeDate"), value: d.closeDate.raw, detail: `${plural(days, "day")} before ${settings.asOf}`, days });
      }
      ran("pastClose");
    } else skip("pastClose", "no close date column");

    // 3. Close date moved later since the earlier export.
    let earlier = null;
    if (!et) skip("pushed", "needs an earlier export of the same deals");
    else {
      earlier = { file: et.file, rows: et.rows.length };
      if (!has("id") || !("id" in et.columns)) skip("pushed", "needs a record ID column in both files");
      else if (!has("closeDate") || !("closeDate" in et.columns)) skip("pushed", "needs a close date column in both files");
      else {
        const before = new Map(), seenThen = new Map(), seenNow = new Map();
        const then = readDeals(et, settings, order, notes, true);
        for (const d of then) if (d.id) seenThen.set(d.id, (seenThen.get(d.id) || 0) + 1);
        for (const d of deals) if (d.id) seenNow.set(d.id, (seenNow.get(d.id) || 0) + 1);
        const usable = (id) => id && !MANGLED_ID.test(id) && seenThen.get(id) === 1 && seenNow.get(id) === 1;
        for (const d of then) if (usable(d.id)) before.set(d.id, d);
        let matched = 0, unmatchable = 0;
        const change = { newCount: 0, newAmount: 0, upCount: 0, upAmount: 0, downCount: 0, downAmount: 0 };
        for (const d of allOpen) {
          if (d.id && seenThen.has(d.id) && !usable(d.id)) { unmatchable++; cannot.pushed.add(d); continue; }
          const was = d.id ? before.get(d.id) : null;
          if (!was) { if (d.id) { change.newCount++; change.newAmount += d.amount || 0; } continue; }
          matched++;
          const delta = (d.amount || 0) - (was.amount || 0);
          if (delta > 0) { change.upCount++; change.upAmount += delta; } else if (delta < 0) { change.downCount++; change.downAmount -= delta; }
          if (was.closeDate.day === null || d.closeDate.day === null) { cannot.pushed.add(d); continue; }
          const days = d.closeDate.day - was.closeDate.day;
          if (days >= settings.minPushDays) fail(d, "pushed", { column: head("closeDate"), value: d.closeDate.raw, detail: `was ${was.closeDate.raw} in ${et.file}: moved ${plural(days, "day")} later`, days, from: was.closeDate.raw });
        }
        if (unmatchable) notes.push(`${plural(unmatchable, "open deal")} could not be matched to ${et.file} because the record ID is repeated or was rewritten by a spreadsheet (5.01E+10).`);
        const nowIds = new Set(deals.map((d) => d.id));
        const gone = then.filter((d) => d.id && d.kind === "open" && !nowIds.has(d.id));
        Object.assign(earlier, { matched, change, gone: gone.map((d) => ({ line: d.line, id: d.id, name: d.name, amount: d.amount })) });
        if (matched === 0 && !unmatchable) skip("pushed", "no record ID in the earlier file matches an open deal in this one");
        else ran("pushed", { matched });
      }
    }

    // 4. No owner.
    if (has("owner")) {
      for (const d of allOpen) {
        const state = ownerState(d.owner);
        if (state === "none") fail(d, "noOwner", { column: head("owner"), value: d.owner || "blank", detail: "nobody is assigned" });
        else if (state === "gone") fail(d, "noOwner", { column: head("owner"), value: d.owner, detail: "the owner is a deactivated or removed user" });
      }
      ran("noOwner");
    } else skip("noOwner", "no deal owner column");

    // 5. No recent activity.
    if (has("lastActivity")) {
      for (const d of allOpen) {
        const a = d.lastActivity;
        if (a.day !== null) {
          const days = asOf - a.day;
          if (days > settings.quietDays) fail(d, "quiet", { column: head("lastActivity"), value: a.raw, detail: `${plural(days, "day")} before ${settings.asOf}`, days, kind: "quiet" });
        } else if (a.raw === "" && d.created.day !== null) {
          const days = asOf - d.created.day;
          if (days > settings.quietDays) fail(d, "quiet", { column: head("lastActivity"), value: "blank", detail: `and ${head("created")} is ${d.created.raw}, ${plural(days, "day")} before ${settings.asOf}`, days, kind: "never" });
        } else cannot.quiet.add(d);
      }
      ran("quiet");
    } else skip("quiet", "no last activity date column (HubSpot: export All properties)");

    // 6. Older than most won deals. The yardstick is this file's own won deals, nothing else.
    const benchmark = { checked: false, n: 0, won: won.length };
    if (!has("created") || !has("closeDate")) skip("aged", "needs create date and close date columns (HubSpot: export All properties)");
    else {
      const cycles = won.filter((d) => d.created.day !== null && d.closeDate.day !== null && d.closeDate.day >= d.created.day)
        .map((d) => ({ line: d.line, id: d.id, name: d.name, amount: d.amount, days: d.closeDate.day - d.created.day }))
        .sort((a, b) => a.days - b.days || a.line - b.line);
      benchmark.n = cycles.length;
      if (cycles.length < Math.max(settings.minWon, 1)) skip("aged", `needs ${Math.max(settings.minWon, 1)} won deals with a create date and a close date, found ${cycles.length}`);
      else {
        const list = cycles.map((c) => c.days);
        Object.assign(benchmark, { checked: true, rows: cycles, median: percentile(list, 50), limit: percentile(list, settings.agePercentile), longest: list[list.length - 1], percentile: settings.agePercentile });
        for (const d of allOpen) {
          if (d.created.day === null) { cannot.aged.add(d); continue; }
          const age = asOf - d.created.day;
          if (age > benchmark.limit) fail(d, "aged", { column: head("created"), value: d.created.raw, detail: `open ${plural(age, "day")}; ${settings.agePercentile}% of the ${cycles.length} won deals with both dates closed within ${benchmark.limit}`, days: age });
        }
        ran("aged");
      }
    }

    // 7. No amount: in the deal count, adding nothing to the money.
    if (hasAmount) {
      for (const d of allOpen) if (d.amount === null || d.amount === 0) fail(d, "noAmount", { column: head(has("amountHome") ? "amountHome" : "amount"), value: d.amountRaw || "blank", detail: d.unconverted ? `but Amount is ${d.unconverted}: not converted, so it adds nothing to the total` : d.amountRaw && d.amount === null ? "could not be read as a number" : "adds nothing to the total" });
      ran("noAmount");
    } else { skip("noAmount", "no amount column"); notes.push("No amount column: totals are deal counts."); }

    // The period. Checks ran on every open deal; the walk below covers the ones in the chosen period.
    const periods = scopes(asOf), period = periods.find((p) => p.key === settings.scope);
    if (settings.scope !== "all" && !has("closeDate")) throw new AuditError("Choosing a period needs a close date column.");
    const open = allOpen.filter((d) => period.test(d.closeDate.day));

    // The walk. Each open deal is subtracted once, at the first check it fails.
    const labels = { ...LABELS, quiet: `No activity in ${plural(settings.quietDays, "day")}`, aged: `Older than ${settings.agePercentile}% of won deals` };
    const order2 = CHECKS.map((k) => checks[k]);
    for (const c of order2) Object.assign(c, { label: labels[c.key], count: 0, amount: 0, stepCount: 0, stepAmount: 0, rows: [], unjudged: 0 });
    const passing = [];
    for (const d of open) {
      const failed = new Set(d.fails.map((f) => f.key));
      d.step = CHECKS.find((k) => failed.has(k)) || null;
      for (const k of failed) { checks[k].count++; checks[k].rows.push(d); }
      for (const k of Object.keys(cannot)) if (cannot[k].has(d) && checks[k].checked) checks[k].unjudged++;
      if (d.step) checks[d.step].stepCount++; else passing.push(d);
    }
    for (const c of order2) {
      c.rows.sort(byAmount);
      c.amount = sum(c.rows);
      c.stepAmount = sum(c.rows.filter((d) => d.step === c.key));
    }
    // A check that could not read a single deal in the period did not run: "0 deals" would read as a pass.
    const NONE = { pastClose: "no open deal has a readable close date", pushed: "no open deal has a readable close date in both files", quiet: "no open deal has a readable last activity or create date", aged: "no open deal has a readable create date" };
    for (const c of order2) if (c.checked && open.length && !c.count && c.unjudged === open.length) Object.assign(c, { checked: false, why: NONE[c.key] || c.why });
    const missing = order2.filter((c) => !c.checked && (c.key === "quiet" || c.key === "aged"));
    if (missing.length) notes.push(`To run ${missing.map((c) => c.label).join(" and ")}, export the deals with last activity date, create date and close date. HubSpot: Export, Customize, All properties on records. Salesforce: add Last Activity and Created Date to the report.`);
    const failing = open.filter((d) => d.step);
    const WHAT = { pastClose: "no readable close date", pushed: `no readable close date in one of the two files, or no single match in ${et ? et.file : "the earlier export"}`, quiet: "no readable last activity or create date", aged: "no readable create date" };
    for (const c of order2) if (c.unjudged) notes.push(`${c.label}: ${plural(c.unjudged, "open deal")} could not be judged (${WHAT[c.key]}). ${c.unjudged === 1 ? "It is" : "They are"} not subtracted by this check.`);
    const undated = allOpen.filter((d) => d.closeDate.day === null).length;
    if (settings.scope !== "all" && undated) notes.push(`${plural(undated, "open deal")} with no readable close date ${undated === 1 ? "is" : "are"} in neither period.`);

    const owners = new Map();
    for (const d of open) {
      const key = !has("owner") ? "" : ownerState(d.owner) === "none" ? "No owner" : d.owner;
      const o = owners.get(key) || owners.set(key, { owner: key, count: 0, rows: [], failRows: [] }).get(key);
      d.ownerLabel = key;
      o.count++; o.rows.push(d);
      if (d.step) o.failRows.push(d);
    }

    const currencies = [...new Set(allOpen.map((d) => d.currency).filter(Boolean))].sort();
    const currency = currencies.length === 1 ? currencies[0] : "";
    if (currencies.length > 1) notes.push(`Open deals are in ${currencies.join(", ")}. Totals add them without converting, so treat the money as a rough guide and the rows as the finding.`);
    if (earlier && earlier.change) {
      const c = earlier.change, g = earlier.gone, m = (n) => money(Math.round(n * 100) / 100, currency);
      const parts = [`${plural(c.newCount, "open deal")} ${c.newCount === 1 ? "is" : "are"} new${hasAmount && c.newCount ? ` (${m(c.newAmount)})` : ""}`];
      if (hasAmount) parts.push(`${plural(c.upCount, "amount")} went up${c.upCount ? ` (${m(c.upAmount)} in all)` : ""} and ${c.downCount} went down${c.downCount ? ` (${m(c.downAmount)} in all)` : ""}`);
      parts.push(`${plural(g.length, "deal")} open then ${g.length === 1 ? "is" : "are"} not in this file at all${g.length ? ` (${g.slice(0, 5).map((d) => d.id).join(", ")}${g.length > 5 ? " and more" : ""}): deleted, merged or filtered out of the export` : ""}`);
      notes.push(`Since ${earlier.file}, across all open deals: ${parts.join("; ")}.`);
    }

    const stages = new Map();
    for (const d of deals) {
      const s = stages.get(d.stage) || stages.set(d.stage, { name: d.stage, count: 0, kinds: {} }).get(d.stage);
      s.count++; s.kinds[d.kind] = (s.kinds[d.kind] || 0) + 1;
    }

    return {
      settings, notes, checks: order2, labels, benchmark, earlier,
      scope: { key: period.key, label: period.label, title: period.title, options: periods.map((p) => ({ key: p.key, label: p.label })), outside: allOpen.length - open.length },
      file: {
        name: t.file, rows: t.rows.length, skipped: t.skipped.length, header: t.header,
        columns: Object.fromEntries(FIELDS.map((f) => [f, head(f)])),
      },
      stages: [...stages.values()].map((s) => ({ name: s.name, count: s.count, kind: Object.keys(s.kinds).sort((a, b) => s.kinds[b] - s.kinds[a])[0], mixed: Object.keys(s.kinds).length > 1 })),
      totals: {
        rows: deals.length, open: open.length, allOpen: allOpen.length, won: won.length, closed: deals.length - allOpen.length - won.length,
        openAmount: sum(open), failCount: failing.length, failAmount: sum(failing), passCount: passing.length, passAmount: sum(passing),
        hasAmount, currency, currencies,
      },
      open, duplicateGroups: groups,
      owners: [...owners.values()].map((o) => ({ owner: o.owner, count: o.count, amount: sum(o.rows), failCount: o.failRows.length, failAmount: sum(o.failRows) }))
        .sort((a, b) => b.failAmount - a.failAmount || b.failCount - a.failCount || b.amount - a.amount || a.owner.localeCompare(b.owner)),
    };
  }

  /* ---------- wording and output shared by both faces ---------- */

  const number = (n) => (Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const money = (n, currency) => (n < 0 ? "-" : "") + (currency === "USD" ? "$" : currency === "EUR" ? "€" : currency === "GBP" ? "£" : currency ? `${currency} ` : "") + number(Math.abs(n));
  const plural = (n, word) => `${number(n)} ${word}${n === 1 ? "" : "s"}`;
  const evidenceText = (f) => `${f.column} ${f.value}, ${f.detail}`;

  // The rule each check applies, with the numbers this run used. Shown on the page and printed by the command line.
  function ruleText(key, r) {
    const s = r.settings, b = r.benchmark, c = r.checks.find((x) => x.key === key);
    const rule = {
      duplicate: "An open deal with the same record ID as another, or the same name, company, pipeline and amount. The first row stays in the total; the copies are subtracted. Same name with a different amount is left alone.",
      pastClose: `An open deal whose close date is ${s.closeGraceDays ? `more than ${plural(s.closeGraceDays, "day")} ` : ""}before ${s.asOf}.`,
      pushed: `An open deal whose close date is at least ${plural(s.minPushDays, "day")} later in this export than in the earlier one, matched on record ID.`,
      noOwner: "An open deal whose owner is blank, a placeholder such as Unassigned, or a deactivated user.",
      quiet: `An open deal with no activity logged in the ${s.quietDays} days before ${s.asOf}, or none at all and created more than ${s.quietDays} days before.`,
      aged: b.checked
        ? `An open deal created more than ${b.limit} days ago. ${b.n} won deals in this file have a create date and a close date; ${s.agePercentile}% of them closed in ${b.limit} days or fewer (half within ${b.median}, the slowest took ${b.longest}).`
        : `An open deal older than ${s.agePercentile}% of this file's own won deals took from created to closed.`,
      noAmount: "An open deal with a blank, zero or unreadable amount. It is in the deal count and adds nothing to the money.",
    }[key];
    const what = { pastClose: "had no readable close date", pushed: "could not be compared", quiet: "had no readable last activity or create date", aged: "had no readable create date" }[key];
    return rule + (c && c.unjudged ? ` ${plural(c.unjudged, "open deal")} ${what}, so this check could not judge ${c.unjudged === 1 ? "it" : "them"}.` : "");
  }

  const csvCell = (v) => { const s = String(v ?? ""); return typeof v !== "number" && /^[=+\-@\t\r]/.test(s) ? `"'${s.replace(/"/g, '""')}"` : /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  // The fix list: one line per open deal that fails a check, for whoever has to clean it up.
  function fixListCsv(r) {
    const lines = [["Row in export", "Record ID", "Deal name", "Company", "Owner", "Stage", "Amount", "Counted under", "Checks failed", "Evidence"]];
    for (const d of r.open.filter((x) => x.step).sort((a, b) => CHECKS.indexOf(a.step) - CHECKS.indexOf(b.step) || byAmount(a, b))) {
      lines.push([d.line, d.id, d.name, d.company, d.owner, d.stage, d.amount ?? "", r.labels[d.step], d.fails.map((f) => r.labels[f.key]).join("; "), d.fails.map(evidenceText).join("; ")]);
    }
    return lines.map((l) => l.map(csvCell).join(",")).join("\r\n") + "\r\n";
  }

  // The walk as plain text: printed by the command line and copied by the page's Copy summary button.
  function walkText(r) {
    const t = r.totals, out = [];
    const val = (amount, count) => (t.hasAmount ? money(amount, t.currency) : plural(count, "deal"));
    const width = Math.max(...r.checks.map((c) => c.label.length), r.scope.title.length) + 4;
    const fig = (s) => String(s).padStart(14);
    out.push(`${r.scope.title.padEnd(width)}${fig(val(t.openAmount, t.open))}   ${plural(t.open, "deal")}`);
    for (const c of r.checks) {
      if (!c.checked) out.push(`  ${c.label.padEnd(width - 2)}${fig("not checked")}   ${c.why}`);
      else out.push(`  ${c.label.padEnd(width - 2)}${fig(c.stepCount ? (t.hasAmount ? money(-c.stepAmount, t.currency) : `-${plural(c.stepCount, "deal")}`) : "0")}   ${plural(c.stepCount, "deal")}${c.count > c.stepCount ? ` (${c.count} fail this check; ${c.count - c.stepCount} already counted above)` : ""}`);
    }
    out.push(`${"Passes every check that ran".padEnd(width)}${fig(val(t.passAmount, t.passCount))}   ${plural(t.passCount, "deal")}`);
    out.push("");
    out.push(`${val(t.failAmount, t.failCount)} in ${plural(t.failCount, "open deal")} fails at least one check${t.hasAmount && t.openAmount > 0 ? `: ${Math.round((t.failAmount / t.openAmount) * 100)}% of the total above` : ""}. A deal that fails several is subtracted once, at the first.`);
    out.push("Failing a check means the record contradicts the number or cannot support it. It does not mean the deal is lost.");
    return out.join("\n");
  }
  function headText(r) {
    const t = r.totals, kinds = (k) => r.stages.filter((s) => s.kind === k).map((s) => s.name || "(blank)").join(", ") || "none";
    return [
      `CRM Trust Audit: ${r.file.name}, as of ${r.settings.asOf}${r.earlier ? `, compared with ${r.earlier.file}` : ""}`,
      `${plural(t.rows, "row")} read: ${t.allOpen} open, ${t.won} won, ${t.closed} closed lost.${r.file.skipped ? ` ${plural(r.file.skipped, "row")} skipped.` : ""}`,
      `Stages read as open: ${kinds("open")}. Won: ${kinds("won")}. Closed lost: ${kinds("closed")}.`,
      ...(r.scope.key === "all" ? [] : [`Period: ${r.scope.label}. ${plural(r.scope.outside, "open deal")} outside it ${r.scope.outside === 1 ? "is" : "are"} left out of the walk.`]),
    ].join("\n");
  }

  const api = { DEFAULTS, CHECKS, LABELS, FIELD_LABELS, FIELDS, ALIASES, AuditError, audit, decode, parseCsv, parseAmount, amountStyle, parseDate, detectDateOrder, percentile, stageKindByName, companyKey, isoDay, money, number, plural, evidenceText, ruleText, fixListCsv, walkText, headText };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.CrmAudit = api;
})(typeof globalThis !== "undefined" ? globalThis : this);

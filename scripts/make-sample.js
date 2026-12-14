#!/usr/bin/env node
/* Writes the invented sample data: this month's deals export, last month's export of the same deals, the list of
   planted problems, and a copy of both files for the page. Seeded, so every run writes the same bytes.
   Every company and person is made up. The planted list is written from what this script plants, never from what
   the engine finds, so the tests compare two independent accounts of the same file. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const SEED = 20261214;
const AS_OF = "2026-12-01";
const EARLIER = "2026-11-01"; // 30 days before
const GAP = 30;
const CHECKS = ["duplicate", "pastClose", "pushed", "noOwner", "quiet", "aged", "noAmount"];

function generate() {
  let state = SEED;
  const rand = () => { // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const shuffle = (list) => { for (let i = list.length - 1; i > 0; i--) { const j = int(0, i); [list[i], list[j]] = [list[j], list[i]]; } return list; };
  const date = (daysAgo) => new Date(Date.parse(AS_OF) - daysAgo * 86400000).toISOString().slice(0, 10);

  const OWNERS = ["Ada Pemberton", "Bruno Quillfeather", "Carmen Vantablue", "Dmitri Oakhollow", "Efua Marshwren"];
  const LEFT = ["Blue Teapot", "Moonpie", "Paper Lantern", "Tin Otter", "Velvet Anvil", "Cloud Turnip", "Brass Heron", "Quiet Volcano", "Marble Kite", "Pickled Comet", "Sleepy Glacier", "Copper Walrus", "Humming Anchor", "Salt Lantern"];
  const RIGHT = ["Robotics", "Logistics", "Foods", "Labs", "Textiles", "Analytics"];
  const THINGS = ["Pilot", "Expansion", "Onboarding", "Platform rollout", "Renewal", "Second site", "Data project", "Support plan", "Upgrade", "Sensors"];
  const OPEN_STAGES = ["Discovery", "Qualification", "Proposal sent", "Negotiation", "Contract sent"];

  // Every deal gets a company and a thing no other deal has, so nothing matches by accident.
  const combos = [];
  for (const l of LEFT) for (const r of RIGHT) for (const t of THINGS) combos.push([`${l} ${r}`, t]);
  shuffle(combos);
  let next = 0;
  const amount = () => int(8, 180) * 500;

  const specs = [];
  // A spec says where a deal stands today, in days relative to the as-of date. `was` holds what differed a month ago.
  const add = (o) => {
    const [company, thing] = combos[next++];
    const spec = { company, name: `${company}: ${thing}`, stage: pick(OPEN_STAGES), amount: amount(), owner: pick(OWNERS), age: int(3, 90), closeIn: int(5, 120), expect: [], ...o };
    if (spec.quietFor === undefined) spec.quietFor = Math.min(spec.age, int(0, 28));
    specs.push(spec);
    return spec;
  };

  /* ----- closed deals ----- */
  // 34 won deals here, and one more planted below (60 days). Their created-to-closed days are the yardstick for the age check:
  // 30 values from 18 to 88, then 96, 104, 121 and 140. With the extra one, the 90th percentile (nearest rank, the 32nd of 35) is 96.
  const cycles = [...Array.from({ length: 30 }, () => int(18, 88)), 96, 104, 121, 140];
  cycles.forEach((days, i) => {
    const closedAgo = i < 6 ? int(2, 25) : int(31, 200); // 6 of them closed since the earlier export
    add({ stage: "Closed won", age: closedAgo + days, closeIn: -closedAgo, quietFor: closedAgo, wonCycle: days });
  });
  for (let i = 0; i < 12; i++) { const closedAgo = i < 3 ? int(2, 25) : int(31, 160); add({ stage: "Closed lost", age: closedAgo + int(20, 130), closeIn: -closedAgo, quietFor: closedAgo }); }

  /* ----- clean open deals ----- */
  const clean = Array.from({ length: 78 }, () => add({}));

  /* ----- planted problems ----- */
  const near = [];
  const miss = (spec, why) => { near.push({ spec, why }); return spec; };

  // Counted twice: the same name, company and amount. The first row stays in the total.
  const dupes = [];
  { const a = add({ amount: 42000 }); const b = add({ name: a.name, company: a.company, amount: 42000, expect: ["duplicate"] }); dupes.push([a, b]); }
  { const a = add({ amount: 30000 }); const b = add({ name: a.name.toUpperCase().replace(":", " -"), company: `${a.company}, Inc.`, amount: 30000, expect: ["duplicate"] }); dupes.push([a, b]); }
  { const a = add({ amount: 61000 }); const b = add({ name: a.name, company: a.company, amount: 61000, expect: ["duplicate"] }); const c = add({ name: `${a.name} `, company: `${a.company} LLC`, amount: 61000, owner: "", expect: ["duplicate", "noOwner"] }); dupes.push([a, b, c]);
    miss(add({ name: a.name, company: a.company, amount: 18000 }), "same name and company, different amount"); }
  { const a = add({}); miss(add({ name: a.name.replace(a.company, "Lantern & Daughters"), company: "Lantern & Daughters" }), "same deal wording, different company"); }
  { const a = add({ name: "Copper Walrus Labs: Licence 2026", company: "Copper Walrus Labs" }); miss(add({ name: "Copper Walrus Labs: Licence 2027", company: a.company }), "same company, licence for a different year"); }
  { const a = add({}); miss(add({ name: a.name, company: a.company, stage: "Closed lost", age: 140, closeIn: -60, quietFor: 60 }), "copy of an open deal, but closed lost"); }

  // Close date already passed.
  for (const days of [1, 12, 19, 33, 47]) add({ closeIn: -days, age: int(50, 90), expect: ["pastClose"] });
  miss(add({ closeIn: 0 }), "closes on the as-of date");

  // Close date moved later since the earlier export. `was.closeIn` is relative to today's as-of date.
  for (const days of [14, 30, 30, 45, 61, 92]) { const s = add({ age: int(40, 88), closeIn: int(10, 110), expect: ["pushed"] }); s.was = { closeIn: s.closeIn - days }; s.pushedBy = days; }
  { const s = miss(add({ age: 70, closeIn: 20 }), "close date moved 15 days earlier, not later"); s.was = { closeIn: 35 }; }
  { const s = miss(add({ age: 62, closeIn: 40 }), "close date moved 13 days later, under the 14 day line"); s.was = { closeIn: 27 }; }
  { const s = miss(add({ stage: "Closed won", age: 64, closeIn: -4, quietFor: 4, wonCycle: 60 }), "close date moved later, then the deal was won"); s.was = { closeIn: -20 }; }

  // No owner.
  add({ owner: "", expect: ["noOwner"] });
  add({ owner: "", expect: ["noOwner"] });
  add({ owner: "Unassigned", expect: ["noOwner"] });
  add({ owner: "Deactivated/Removed (lena.thornapple@thistle-and-sprocket.example)", expect: ["noOwner"] });
  miss(add({ owner: "", stage: "Closed lost", age: 120, closeIn: -45, quietFor: 45 }), "no owner, but closed lost");

  // Gone quiet: last activity more than 30 days before the as-of date, or never and created more than 30 days before.
  for (const days of [31, 45, 58, 74]) add({ age: int(days, 90), quietFor: days, expect: ["quiet"] });
  for (const days of [33, 80]) add({ age: days, quietFor: null, expect: ["quiet"] });
  miss(add({ age: 66, quietFor: 30 }), "last activity exactly 30 days ago");
  miss(add({ age: 12, quietFor: null }), "no activity logged, created 12 days ago");

  // Older than 90% of won deals: created more than 96 days ago.
  for (const days of [97, 150, 211]) add({ age: days, expect: ["aged"] });
  miss(add({ age: 96 }), "open exactly 96 days");

  // No amount.
  add({ amount: "", expect: ["noAmount"] });
  add({ amount: "", expect: ["noAmount"] });
  add({ amount: 0, expect: ["noAmount"] });

  // Deals that fail several checks at once. Each is subtracted once, at the first check in the list.
  add({ age: 300, quietFor: 120, closeIn: -40, amount: 64000, expect: ["pastClose", "quiet", "aged"] });
  add({ age: 150, quietFor: null, closeIn: -12, amount: 56000, expect: ["pastClose", "quiet", "aged"] });
  add({ owner: "", closeIn: -22, age: 75, amount: 23500, expect: ["pastClose", "noOwner"] });
  { const s = add({ age: 85, quietFor: 52, closeIn: 44, amount: 37500, expect: ["pushed", "quiet"] }); s.was = { closeIn: -16 }; s.pushedBy = 60; }
  add({ owner: "", amount: "", age: 44, quietFor: 41, expect: ["noOwner", "quiet", "noAmount"] });

  // Amounts that changed since last month. Not a check, only reported.
  { const s = add({ age: 55, amount: 48000 }); s.was = { closeIn: s.closeIn, amount: 36000 }; }
  { const s = add({ age: 71, amount: 20000 }); s.was = { closeIn: s.closeIn, amount: 27500 }; }

  // In last month's export and gone from this one.
  const gone = [
    { company: "Humming Anchor Foods", name: "Humming Anchor Foods: Trial", stage: "Discovery", amount: 14000, owner: OWNERS[1], age: 95, closeIn: 15, quietFor: 50, goneNow: true, expect: [] },
    { company: "Salt Lantern Labs", name: "Salt Lantern Labs: Trial", stage: "Qualification", amount: 9500, owner: OWNERS[3], age: 61, closeIn: 30, quietFor: 40, goneNow: true, expect: [] },
  ];

  /* ----- write ----- */
  for (const s of specs) if (s.age < s.quietFor) s.age = s.quietFor;
  const dupeSet = new Set(dupes.flat());
  // Shuffle the rows, but keep each duplicate group in the order it was planted, so "ties keep the first row" is known.
  const ordered = shuffle(specs.filter((s) => !dupeSet.has(s)));
  for (const group of dupes) { let at = int(0, ordered.length - 3); for (const s of group) { at = int(at + 1, Math.min(ordered.length, at + 25)); ordered.splice(at, 0, s); } }
  ordered.forEach((s, i) => { s.id = `D-${1001 + i}`; });
  gone.forEach((s, i) => { s.id = `D-${901 + i}`; });

  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const HEADER = ["Record ID", "Deal name", "Deal stage", "Amount", "Currency", "Deal owner", "Create date", "Last activity date", "Close date", "Associated Company"];
  const line = (s, v) => [s.id, s.name, v.stage, v.amount ?? s.amount, "USD", s.owner, date(s.age), v.quietFor === null ? "" : date(v.quietFor), date(-v.closeIn), s.company].map(esc).join(",");
  const now = [HEADER.join(","), ...ordered.map((s) => line(s, s))];

  // Last month: every deal that existed then. Deals closed since were still open, activity since had not happened.
  const before = [HEADER.join(",")];
  for (const s of [...gone, ...ordered]) {
    if (s.age < GAP) continue;
    const closedSince = s.stage.startsWith("Closed") && -s.closeIn < GAP;
    const v = {
      stage: closedSince ? "Negotiation" : s.stage,
      quietFor: s.quietFor === null ? null : s.quietFor >= GAP ? s.quietFor : Math.min(s.age, GAP + int(1, 20)),
      closeIn: s.was ? s.was.closeIn : s.closeIn,
      amount: s.was && s.was.amount !== undefined ? s.was.amount : s.amount,
    };
    before.push(line(s, v));
  }

  const step = (s) => CHECKS.find((k) => s.expect.includes(k));
  const sorted = [...cycles, 60].sort((a, b) => a - b); // 60 is the near-miss deal that was pushed and then won
  const planted = {
    asOf: AS_OF,
    earlier: EARLIER,
    expect: Object.fromEntries(ordered.filter((s) => s.expect.length).map((s) => [s.id, s.expect])),
    duplicateGroups: dupes.map((g) => g.map((s) => s.id)),
    pushedBy: Object.fromEntries(ordered.filter((s) => s.pushedBy).map((s) => [s.id, s.pushedBy])),
    nearMisses: near.map((n) => ({ id: n.spec.id, why: n.why })),
    goneSinceEarlier: gone.map((s) => s.id),
    amountChanges: { upCount: 1, upAmount: 12000, downCount: 1, downAmount: 7500 },
    wonCycles: { n: sorted.length, median: sorted[Math.ceil(sorted.length / 2) - 1], p90: sorted[Math.ceil(sorted.length * 0.9) - 1], longest: sorted[sorted.length - 1] },
    totals: (() => {
      const open = ordered.filter((s) => !s.stage.startsWith("Closed"));
      const money = (list) => list.reduce((n, s) => n + (Number(s.amount) || 0), 0);
      const failing = open.filter((s) => s.expect.length);
      return {
        rows: ordered.length, open: open.length, won: ordered.filter((s) => s.stage === "Closed won").length, closedLost: ordered.filter((s) => s.stage === "Closed lost").length,
        openAmount: money(open), failCount: failing.length, failAmount: money(failing),
        steps: Object.fromEntries(CHECKS.map((k) => { const list = open.filter((s) => step(s) === k); return [k, { count: list.length, amount: money(list) }]; })),
      };
    })(),
  };
  const files = { [`deals-${AS_OF}.csv`]: now.join("\n") + "\n", [`deals-${EARLIER}.csv`]: before.join("\n") + "\n" };
  return { asOf: AS_OF, earlier: EARLIER, files, planted };
}

function pageData(made) {
  const file = (date) => ({ name: `deals-${date}.csv`, text: made.files[`deals-${date}.csv`] });
  return `/* Written by scripts/make-sample.js. Invented data. */\nwindow.CRM_SAMPLE = ${JSON.stringify({ asOf: made.asOf, current: file(made.asOf), earlier: file(made.earlier) })};\n`;
}

if (require.main === module) {
  const root = path.join(__dirname, "..");
  const made = generate();
  for (const [name, text] of Object.entries(made.files)) fs.writeFileSync(path.join(root, "sample", name), text);
  fs.writeFileSync(path.join(root, "sample", "planted.json"), JSON.stringify(made.planted, null, 2) + "\n");
  fs.writeFileSync(path.join(root, "web", "sample-data.js"), pageData(made));
  console.log(`Wrote ${Object.keys(made.files).join(", ")}, planted.json and web/sample-data.js`);
}

module.exports = { generate, pageData };

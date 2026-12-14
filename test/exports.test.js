"use strict";
// Column names and value formats as HubSpot wrote them in real exports from a developer test account
// (2026-12-14). The deals are invented; only the shape of the files is HubSpot's.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const E = require("../src/engine.js");

const load = (name) => ({ current: { name, text: E.decode(new Uint8Array(fs.readFileSync(path.join(__dirname, "fixtures", name)))) } });
const walk = (input) => {
  const r = E.audit(input, { asOf: "2026-12-14" });
  return { total: r.totals.openAmount, steps: Object.fromEntries(r.checks.map((c) => [c.key, c.checked ? c.stepAmount : null])) };
};
const EXPECTED = { total: 302000, steps: { duplicate: 12000, pastClose: 27500, pushed: null, noOwner: 29000, quiet: 27000, aged: 45000, noAmount: 0 } };

test("a HubSpot export with English headers", () => {
  assert.deepEqual(walk(load("hubspot-en.csv")), EXPECTED);
});

test("the same deals exported with Spanish headers and stage names give the same walk", () => {
  assert.deepEqual(walk(load("hubspot-es.csv")), EXPECTED);
});

test("HubSpot's property labels in Portuguese, French and German are recognised", () => {
  const labels = {
    "pt-br": { stage: "Etapa do negócio", created: "Data de criação", closed: "O negócio está fechado?", won: "É negócio fechado", lost: "É negócio perdido", currency: "Moeda" },
    fr: { amountHome: "Montant dans la devise de l'entreprise", closed: "La transaction est fermée ?", won: "La transaction est conclue ?", lost: "Est fermé perdu" },
    de: { amountHome: "Betrag in Unternehmenswährung", closed: "Ist „Deal abgeschlossen“?", won: "Ist „Abgeschlossen und gewonnen“", lost: "Ist abgeschlossen und verloren" },
  };
  const squash = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  for (const [lang, fields] of Object.entries(labels)) {
    for (const [field, label] of Object.entries(fields)) assert.ok(E.ALIASES[field].includes(squash(label)), `${lang} ${field}: ${label}`);
  }
});

test("an amount the CRM did not convert is called out, not silently counted as zero", () => {
  const text = ["Record ID,Deal Name,Deal Stage,Amount,Amount in company currency,Currency", "1,a,Proposal,1000,1000,USD", "2,b,Proposal,50000,,EUR"].join("\n");
  const r = E.audit({ current: { name: "fx.csv", text } }, { asOf: "2026-12-14" });
  assert.equal(r.totals.openAmount, 1000);
  assert.match(r.notes.join(" "), /50000 EUR.*total is too low/);
});

// Salesforce has not been tried against a real org. These are its API names and report labels.
test("Salesforce API names, including related-object columns", () => {
  const text = [
    "Id,Name,Account.Name,StageName,Amount,CloseDate,Owner.Name,CreatedDate,LastActivityDate,IsClosed,IsWon",
    "006000000000001AAA,Renewal,Acme,Proposal,1000,2026-11-01,Ada,2026-10-01T10:00:00.000+0000,2026-12-10,false,false",
    "006000000000002AAA,Expansion,Acme,Negotiation,2000,2027-01-15,Ada,2026-12-01T10:00:00.000+0000,2026-12-12,false,false",
    "006000000000003AAA,Pilot,Globex,Closed Won,500,2026-10-01,Ada,2026-09-01T10:00:00.000+0000,,true,true",
  ].join("\n");
  const r = E.audit({ current: { name: "sf.csv", text } }, { asOf: "2026-12-14" });
  assert.deepEqual([r.totals.open, r.totals.openAmount, r.totals.failAmount], [2, 3000, 1000]);
  assert.equal(r.open[0].owner, "Ada");
});

test("Salesforce report labels and the report footer", () => {
  const text = [
    '"Opportunity Name","Account Name","Stage","Amount","Close Date","Opportunity Owner","Created Date","Last Activity","Opportunity ID"',
    '"Renewal","Acme","Proposal","1000","11/1/2026","Ada","10/1/2026","12/10/2026","006000000000001"',
    '"Expansion","Acme","Negotiation","2000","1/15/2027","Ada","12/1/2026","12/12/2026","006000000000002"',
    "",
    '"Grand Totals (2 records)"',
    '"Confidential Information - Do Not Distribute"',
    '"Copyright (c) 2000-2026 salesforce.com, inc. All rights reserved."',
  ].join("\n");
  const r = E.audit({ current: { name: "report.csv", text } }, { asOf: "2026-12-14" });
  assert.deepEqual([r.totals.rows, r.totals.openAmount, r.totals.failAmount], [2, 3000, 1000]);
});

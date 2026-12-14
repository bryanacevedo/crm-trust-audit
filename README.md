# CRM Trust Audit

[![test](https://github.com/bryanacevedo/crm-trust-audit/actions/workflows/test.yml/badge.svg)](https://github.com/bryanacevedo/crm-trust-audit/actions/workflows/test.yml) [MIT](LICENSE) · **[Try it in your browser](https://bryanacevedo.github.io/crm-trust-audit/)**

The CRM says there is $5.9M of open pipeline. How much of it do the records support?

Give it a deals export from HubSpot or Salesforce. It starts from the open pipeline total in the file and subtracts, one check at a time, the deals whose own record contradicts the number or cannot support it. Every line lists the file rows behind it and the cell that caused it.

![The sample audit: the open pipeline walked down check by check, with the rows behind one line](docs/desktop.png)

## Export the right file

The checks need the last activity date, create date and close date, and a default list-view export often leaves them out.

- **HubSpot:** Deals, Export, Customize, then **All properties on records**.
- **Salesforce:** an opportunity report with Opportunity Name, Account Name, Stage, Amount, Close Date, Opportunity Owner, Created Date, Last Activity and Opportunity ID.

A check whose column is missing is shown as not checked.

## Run it

Open `index.html` in a browser. It opens on the sample audit; press **Open your deals export** for your own file. The page reads the file itself and its content security policy blocks every outgoing connection, so the file cannot leave the browser.

Or on the command line, with Node and nothing to install:

```
npm run sample
```

Your own file:

```
node bin/audit.js deals.csv
node bin/audit.js deals.csv --earlier deals-last-month.csv --closing quarter --fix-list fixes.csv
node bin/audit.js --help
```

The page and the command line both run `src/engine.js`. The page draws the engine's result and adds nothing of its own except row subtotals and the percentage.

## What it measures

The **walk** is the list from the open total down to what passes. Age is days from create date to the **as-of date** (today unless you set it); a won deal's time to close is create date to close date.

Every open deal is tested against seven checks. A deal that fails several is subtracted once, at the first one in this order, so the lines always add up to the total.

| Line | An open deal fails when |
|---|---|
| Counted twice | another open deal has the same record ID, or the same name, company, pipeline, amount and currency. The first row stays in the total. |
| Close date already passed | its close date is before the as-of date. |
| Close date moved later | its close date is at least 14 days later than in an earlier export of the same deals, matched on record ID. Needs that second file. |
| No owner | the owner is blank, a placeholder such as Unassigned, or a deactivated user. |
| No activity in 30 days | nothing is logged in the last 30 days, or nothing ever and it was created more than 30 days ago. |
| Older than 90% of won deals | it has been open longer than 90% of the won deals in the same file took to close. Needs 20 won deals. |
| No amount | the amount is blank, zero or unreadable. |

Two of these are why I built it. The age limit is not a fixed number of days: it comes from the company's own won deals, and the page draws them so you can see where the open deals sit against them. And with last month's export beside this month's, it shows which close dates were moved instead of the deal being closed, which a single export cannot show.

The same walk can be limited to deals due by the end of this calendar quarter, or due next quarter.

Failing a check means the record contradicts the number or cannot support it. It does not mean the deal is lost. What is left is called "passes every check that ran", not good pipeline.

The as-of date, the day thresholds, which column is which and which stages count as open, won or lost can be changed on the page or with flags; the age percentile and the minimum number of won deals are flags only. A check whose column is missing, or that cannot read any open deal, is shown as not checked, never as passed. A deal a check cannot judge, such as one with an unreadable date, is counted in a note under the walk.

## The sample

`scripts/make-sample.js` writes two exports for an invented company from a fixed seed, 180 deals now and 139 a month earlier, and records what it planted in `sample/planted.json`. As of 2026-12-01:

| | |
|---|---|
| Open pipeline in the file | $5,907,000 in 131 deals |
| Counted twice | $194,000 in 4 |
| Close date already passed | $292,000 in 8 |
| Close date moved later | $334,500 in 7 |
| No owner | $89,000 in 5 |
| No activity in 30 days | $332,000 in 6 |
| Older than 90% of won deals | $241,000 in 3 |
| No amount | $0 in 3 |
| Passes every check that ran | $4,424,500 in 95 |

$1,482,500 fails at least one check, 25% of the total.

`npm test` checks that the engine flags exactly the planted deals for exactly the planted checks, that 12 planted near-misses are left alone (a deal with activity exactly 30 days ago, one closing today, a close date moved 13 days, the same name with a different amount, a copy that is closed lost), that the money matches arithmetic the generator does separately, and that the command line prints the engine's figures. It does not run the page's own code.

## Tested against

HubSpot, on 2026-12-14: 45 invented deals loaded into a developer test account through its own import screen, then updated by two more imports matched on record ID (close dates, then logged notes) and exported with its own export button: with all properties in English and Spanish, and with the default view after moving two close dates. The command line flagged the planted problems, and the two-export comparison flagged the two moved dates. One deal the planted list had not marked was also past the age limit, correctly.

That run changed the code: several of HubSpot's Spanish, Portuguese, French and German labels were not recognised, and a column that was present but blank showed as "0 deals" instead of "not checked". `test/fixtures` holds a subset of HubSpot's real headers with invented values.

The most useful finding is about HubSpot, not the tool. On the first import every won deal took the import day as its close date, so the age limit came out at 198 days instead of 87 and old deals passed. If your wins were imported or migrated, check their close dates before trusting the age check.

The Salesforce opportunity field names (`StageName`, `IsWon`, `IsClosed`, `Account.Name`, `Owner.Name` and the rest) match queries the author has run against a real org. No Salesforce export file has been tried, so its report headers, date format and footer are untested.

## What it reads

One CSV of deals or opportunities, comma, semicolon or tab separated, in UTF-8, UTF-16 or Windows-1252.

- Columns: HubSpot's English labels and internal names, HubSpot's Spanish, Portuguese, French and German labels, Salesforce report labels and API names. The list is `ALIASES` in `src/engine.js`. Anything else can be matched by hand on the page or with `--column`.
- Stages: the export's own closed and won columns if present, otherwise the stage name (closed won, closed lost, disqualified and similar, in five languages). The page lists how every stage was read and lets you change it.
- Dates: `2026-12-01`, date-times, `12/1/2026`, `01.12.2026`, `Dec 1, 2026`. Not `30-Nov-26`. Day-first or month-first is decided from the values, across both files, with a note when it had to guess or when the values disagree.
- Money: `12,500.50` or `12.500,50`, decided per column, with currency signs and codes. A lone `12,500` or `12.500` is read as thousands unless the rest of the column uses that mark for decimals, and then a note says so.
- Report footers and lines that start with only Total, Subtotal or Grand total are skipped and counted. Other summary rows are not recognised and would be read as deals.
- 100,000 rows take about half a second in Node on a laptop.

## Not proven

- It has never been run on a real company's data. All deals are invented, and I planted the problems myself.
- HubSpot's Portuguese, French and German labels come from its API and were not exported. Salesforce's report labels, report footer and `Closed` and `Won` columns are from memory and secondary sources. How either CRM writes a deactivated owner is untested.
- The thresholds are judgement. 30 days, 14 days and the 90th percentile are defaults, not findings.
- With no closed or won column, a stage is classified by its name. A custom closed stage with an unusual name is read as open and inflates the total until you change it in the stage list.
- The age check compares with won deals only, and only those in the file, with no split by deal size, type or pipeline. If the export leaves out older wins, or long enterprise deals are normal for part of the team, it will flag healthy deals.
- Last activity is whatever the CRM logged. Automated emails can make a dead deal look active, and unlogged calls can make a live one look quiet.
- A moved close date can be honest. The check shows that it moved, not why.
- The amount column is read one way for the whole file. A few values written the other way can be misread, with a note. Negative amounts lower the total and are not flagged.
- A stage is also read as won or closed when its name merely contains such a word: Verbal won reads as won, and Not lost yet or Lost contact - re-engage are dropped from the open total. The stage list shows every reading.
- A deal with no amount in the company currency adds nothing, even if it has an amount in its own currency. A note says so.
- The age check trusts the close dates of won deals (see above).
- Salesforce's last activity can be a future meeting date, which counts as active.
- Owner placeholders are a short list (Unassigned, None, No owner, Sin propietario and similar). Others, such as TBD, pass.
- Two deals sharing a record ID in either export are left out of the moved-date comparison, with a note.
- Duplicates are exact matches after tidying case, punctuation and endings such as Inc. A renamed copy, or one with a different amount, is missed. Two real deals with the same name, company and amount would be flagged.
- Quarters are calendar quarters. A fiscal year that starts in another month is not handled.
- It does not check time in stage, stage against close date, next steps or forecast category, and the two-export comparison reports amount changes and new or vanished deals without judging them.
- Times of day and time zones are ignored; a date is the date as written.
- Mixed currencies are added without converting, with a warning, unless the export has a company-currency column.
- Excel files and HubSpot's zipped exports must be unzipped or saved as CSV first.
- Large files were timed in Node only. The page reads on the main thread and was tried up to the sample's size.
- The page was looked at in Chrome at desktop and phone widths. No other browser, no screen reader. The page's code has no automated test.

## Layout

```
src/engine.js           the checks, shared by the page and the command line
bin/audit.js            command line
index.html, web/        the page
scripts/make-sample.js  seeded sample data
sample/                 the two exports and the planted list
test/                   node --test, no dependencies
```

## License

MIT, except the fonts.

The fonts in `web/fonts` are under the SIL Open Font License; the licences sit beside them.

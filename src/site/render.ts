/**
 * The public page, rendered to static HTML. Pure: the Worker supplies data,
 * this returns strings. No framework, one small script for chart hover.
 */
import { type ChartPoint, renderChart } from "./chart.js";

export interface DayRow {
  date: string;
  condor: string;
  raw: number;
  status: "reconstructed" | "published";
}

export interface MonthRow {
  month: string;
  /** Month-end value: T(M), unrounded, and as published. */
  raw: number;
  condor: string;
  cpiRefMonth: string;
  cpiValue: number;
  status: "reconstructed" | "published";
}

export interface YearRow {
  year: number;
  condor: string; // January 1
  raw: number;
}

export interface Revision {
  refMonth: string;
  oldValue: number;
  newValue: number;
  detectedAt: string;
}

export interface SiteInput {
  today: string;
  generatedAt: string;
  environment: string;
  /** Daily values from 30 days before today through the last published date. */
  days: DayRow[];
  /** Every month from 1913-01 through the last published month. */
  months: MonthRow[];
  years: YearRow[];
  revisions: Revision[];
  launchDate: string | null;
  repoUrl: string;
  /** Contact form; omitted (no form shown) until a Turnstile site key is configured. */
  contact?: { turnstileSiteKey: string } | null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function longDate(d: string, weekday = false): string {
  const dt = new Date(`${d}T12:00:00Z`);
  const s = `${MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${dt.getUTCFullYear()}`;
  return weekday ? `${WEEKDAYS[dt.getUTCDay()]}, ${s}` : s;
}

function shortDate(d: string): string {
  const dt = new Date(`${d}T12:00:00Z`);
  return `${MONTHS[dt.getUTCMonth()]!.slice(0, 3)} ${dt.getUTCDate()}`;
}

const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

function pct(a: number, b: number): string {
  const p = (b / a - 1) * 100;
  const s = p.toFixed(2);
  return p > 0 ? `+${s}%` : p < 0 ? `−${s.slice(1)}%` : "0.00%";
}

const dollars = (n: number) =>
  "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export interface LatestJson {
  date: string;
  condor: string;
  status: string;
  formula_version: number;
  cpi_ref_month: string;
  cpi_value: number;
  scheduled: { date: string; condor: string; status: string }[];
  generated_at: string;
}

export function latestJson(input: SiteInput): LatestJson {
  const today = input.days.find((d) => d.date === input.today);
  if (!today) throw new Error(`No value for ${input.today}`);
  const month = input.months.find((m) => m.month === input.today.slice(0, 7))!;
  return {
    date: today.date,
    condor: today.condor,
    status: today.status,
    formula_version: 1,
    cpi_ref_month: month.cpiRefMonth,
    cpi_value: month.cpiValue,
    scheduled: input.days.filter((d) => d.date > input.today).map((d) => ({ date: d.date, condor: d.condor, status: d.status })),
    generated_at: input.generatedAt,
  };
}

export function renderPage(input: SiteInput): string {
  const today = input.days.find((d) => d.date === input.today);
  if (!today) throw new Error(`No value for ${input.today}`);
  const past = input.days.filter((d) => d.date <= input.today).slice(-30).reverse();
  const ahead = input.days.filter((d) => d.date > input.today);
  const lastScheduled = ahead.at(-1)?.date ?? input.today;
  const tomorrow = ahead[0];
  const curMonth = input.today.slice(0, 7);
  const monthIdx = input.months.findIndex((m) => m.month === curMonth);
  const recentMonths = input.months.slice(Math.max(1, monthIdx - 11), monthIdx + 1).reverse();
  const nextMonth = input.months[monthIdx + 1];
  const chartPoints: ChartPoint[] = input.months
    .slice(0, monthIdx)
    .map((m) => ({ month: m.month, value: m.raw, label: m.condor }));
  const firstYear = input.years[0]!.year;
  const purchasing = (1 / today.raw) * 100;
  const staging = input.environment !== "production";
  const RENT = 60;
  const jan1 = input.years.at(-1);
  const rentNow = dollars(RENT * today.raw);
  const rentThen = jan1 && jan1.year < Number(input.today.slice(0, 4)) + 1 && `${jan1.year}-01-01` < input.today ? dollars(RENT * jan1.raw) : null;
  const allReconstructed = input.launchDate === null || input.today < input.launchDate;

  const row = (d: DayRow, cls = "") =>
    `<tr${cls ? ` class="${cls}"` : ""}><th scope="row">${esc(shortDate(d.date))}</th><td>${d.condor}</td></tr>`;

  const yearRows = [...input.years]
    .reverse()
    .map(
      (y) =>
        `<tr><th scope="row">${y.year}</th><td>${y.condor}</td><td>${dollars(today.raw / y.raw)}</td></tr>`,
    )
    .join("");

  const monthRows = recentMonths
    .map((m) => {
      const i = input.months.indexOf(m);
      const prev = input.months[i - 1]!;
      return `<tr><th scope="row">${esc(monthName(m.month))}</th><td>${m.condor}</td><td>${pct(prev.raw, m.raw)}</td><td>${esc(monthName(m.cpiRefMonth))}</td></tr>`;
    })
    .join("");

  const revisions = input.revisions.length
    ? `<p>BLS has changed these values after Condor recorded them. As the specification requires, Condor keeps the value it first recorded.</p>
<table class="plain"><thead><tr><th scope="col">CPI month</th><th scope="col">Recorded</th><th scope="col">BLS now</th><th scope="col">Noticed</th></tr></thead><tbody>${input.revisions
        .map(
          (r) =>
            `<tr><th scope="row">${esc(monthName(r.refMonth))}</th><td>${r.oldValue}</td><td>${r.newValue}</td><td>${esc(longDate(r.detectedAt.slice(0, 10)))}</td></tr>`,
        )
        .join("")}</tbody></table>`
    : `<p>BLS has not changed any value Condor has recorded. If it ever does, the change will be listed here, and Condor will keep the value it first recorded.</p>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Condor: 1 Condor = $${today.condor} on ${esc(longDate(input.today))}</title>
<meta name="description" content="Condor is an open, daily inflation-indexed unit of account for the United States, modeled on Chile's UF. 1 Condor was $1 on January 1, 1913.">
${staging ? '<meta name="robots" content="noindex">' : ""}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Public+Sans:ital,wght@0,300..800;1,400&display=swap" rel="stylesheet">
<link rel="alternate" type="application/json" href="/data/latest.json">
<style>
:root {
  color-scheme: light;
  --paper: #fbfbf9;
  --ink: #1c2333;
  --ink-2: #5b6472;
  --rule: #dfe2e6;
  --wash: #f0f2f1;
  --green: #0a7d63;
  --green-text: #0a6e57;
  --focus: #0a7d63;
}
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --paper: #151a21;
    --ink: #e8ebee;
    --ink-2: #9aa3ad;
    --rule: #2b323c;
    --wash: #1b222b;
    --green: #2fae86;
    --green-text: #4cc29c;
    --focus: #4cc29c;
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font: 400 1.0625rem/1.55 "Public Sans", system-ui, -apple-system, "Segoe UI", sans-serif;
  font-variant-numeric: tabular-nums lining-nums;
}
a { color: var(--green-text); text-underline-offset: 0.18em; }
a:focus-visible, button:focus-visible, summary:focus-visible { outline: 3px solid var(--focus); outline-offset: 3px; border-radius: 2px; }
.wrap { max-width: 68rem; margin: 0 auto; padding: 0 1.5rem; }

.top { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; padding: 1.5rem 0 0; flex-wrap: wrap; }
.brand { font-weight: 700; font-size: 1.125rem; letter-spacing: -0.01em; color: var(--ink); text-decoration: none; }
.top nav { display: flex; flex-wrap: wrap; gap: 0 1.25rem; font-size: 0.9375rem; }
.top nav a { color: var(--ink-2); text-decoration: none; white-space: nowrap; }
.top nav a:hover { color: var(--ink); text-decoration: underline; }
.banner { margin: 1rem 0 0; padding: 0.6rem 0.9rem; background: var(--wash); border-left: 3px solid var(--green); font-size: 0.9375rem; color: var(--ink-2); }

.hero { padding: clamp(3rem, 9vw, 6.5rem) 0 clamp(2.5rem, 6vw, 4rem); }
.equation { margin: 0; font-weight: 300; font-size: clamp(2.25rem, 7.2vw, 6.25rem); line-height: 1; letter-spacing: -0.035em; display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 0.28em; }
.equation .value { font-weight: 750; letter-spacing: -0.045em; }
.equation .eq { color: var(--ink-2); }
.asof { margin: 1.25rem 0 0; font-size: 1.1875rem; color: var(--ink-2); }
.asof strong { color: var(--ink); font-weight: 600; }
.lede { margin: 2rem 0 0; max-width: 40rem; font-size: 1.1875rem; line-height: 1.6; }
.ahead { margin: 2.25rem 0 0; display: flex; flex-wrap: wrap; gap: 0.5rem 2.5rem; font-size: 0.9375rem; color: var(--ink-2); }
.ahead b { display: block; font-size: 1.375rem; font-weight: 600; color: var(--ink); letter-spacing: -0.01em; }

section { padding: 3rem 0; border-top: 1px solid var(--rule); }
h2 { margin: 0 0 0.5rem; font-size: 1.5rem; line-height: 1.25; font-weight: 650; letter-spacing: -0.015em; }
h3 { margin: 0 0 0.75rem; font-size: 1.0625rem; font-weight: 650; }
.sub { margin: 0 0 1.75rem; color: var(--ink-2); max-width: 42rem; }
p { max-width: 42rem; }

.chart { margin: 0; position: relative; }
.chart svg { display: block; width: 100%; height: auto; overflow: visible; }
.chart svg.narrow { display: none; }
@media (max-width: 40rem) { .chart svg.wide { display: none; } .chart svg.narrow { display: block; } }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.chart .grid { stroke: var(--rule); stroke-width: 1; }
.chart .axis { stroke: var(--ink-2); stroke-width: 1; opacity: 0.6; }
.chart .tick { fill: var(--ink-2); font-size: var(--tick); }
.chart .line { fill: none; stroke: var(--green); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.chart .now { fill: var(--green); stroke: var(--paper); stroke-width: 2; }
.chart .now-label { fill: var(--ink); font-size: calc(var(--tick) + 2px); font-weight: 650; }
.chart .hover { display: none; pointer-events: none; }
.chart .cross { stroke: var(--ink-2); stroke-width: 1; stroke-dasharray: 3 3; }
.chart .dot { fill: var(--green); stroke: var(--paper); stroke-width: 2; }
.chart .hit { fill: transparent; cursor: crosshair; }
.chart .tip { position: absolute; transform: translate(-50%, calc(-100% - 14px)); background: var(--ink); color: var(--paper); font-size: 0.875rem; padding: 0.35rem 0.6rem; border-radius: 4px; white-space: nowrap; pointer-events: none; }
.chart figcaption { margin-top: 0.75rem; font-size: 0.875rem; color: var(--ink-2); }

.cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr)); gap: 2.5rem 4rem; align-items: start; }
table { border-collapse: collapse; width: 100%; font-size: 0.9375rem; }
th, td { padding: 0.4rem 0; text-align: right; border-bottom: 1px solid var(--rule); }
th:first-child { text-align: left; font-weight: 400; }
thead th { font-weight: 600; color: var(--ink-2); font-size: 0.8125rem; border-bottom-color: var(--ink-2); vertical-align: bottom; }
td + td, th + th { padding-left: 1rem; }
tr.today th, tr.today td { font-weight: 700; color: var(--ink); }
tr.today th::after { content: " today"; font-weight: 400; color: var(--green-text); }
.table-ahead td { color: var(--ink-2); }
details { margin-top: 0.5rem; }
summary { cursor: pointer; color: var(--green-text); font-weight: 600; padding: 0.5rem 0; }
.years { max-width: 36rem; }
.faq { max-width: 44rem; margin: 0; }
.faq dt { font-weight: 600; margin-top: 1.25rem; }
.faq dd { margin: 0.25rem 0 0; }

.downloads { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: 1.25rem 3rem; }
.downloads a { font-weight: 600; }
.downloads span { display: block; color: var(--ink-2); font-size: 0.9375rem; }

.uses-intro p { font-size: 1.0625rem; }
.how { margin: 2rem 0; padding: 1.25rem 1.5rem; background: var(--wash); border-radius: 6px; max-width: 42rem; }
.how h3 { margin-bottom: 0.4rem; }
.how p { margin: 0.4rem 0; }
.how .example strong { font-weight: 700; }
.uses { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 19rem), 1fr)); gap: 0.5rem 3.5rem; margin: 2.5rem 0 1rem; }
.uses > div { padding: 1.1rem 0 0.4rem; border-top: 1px solid var(--rule); }
.uses h3 { margin-bottom: 0.35rem; }
.uses p { margin: 0; color: var(--ink); }
.clause { margin: 2.5rem 0 0; max-width: 42rem; }
.clause blockquote { margin: 0; padding: 0.25rem 0 0.25rem 1.25rem; border-left: 3px solid var(--green); font-size: 1.0625rem; }
.clause .note { margin: 0.6rem 0 0; font-size: 0.875rem; color: var(--ink-2); }
.caution { margin: 2.5rem 0 0; max-width: 42rem; }
.caution ul { margin: 0; padding-left: 1.2rem; }
.caution li { margin: 0.5rem 0; }
.caution li strong { font-weight: 650; }
/* Justified body text, with hyphenation to avoid gaps. Phones stay ragged-right,
   where a narrow column would leave wide spaces between words. */
@media (min-width: 40rem) {
  .lede, .sub, section p:not(.uses p), .caution li, .clause blockquote {
    text-align: justify; hyphens: auto; -webkit-hyphens: auto; text-wrap: pretty;
  }
}
.formula { margin: 1.5rem 0; padding: 1.25rem 1.5rem; background: var(--wash); border-radius: 6px; max-width: 42rem; font-size: 1.0625rem; }
.formula p { margin: 0.35rem 0; }
.contact { display: grid; gap: 1rem; max-width: 36rem; }
.contact label { display: grid; gap: 0.3rem; font-weight: 600; font-size: 0.9375rem; }
.contact label small { font-size: inherit; font-weight: 400; color: var(--ink-2); }
.contact input, .contact textarea { font: inherit; font-size: 1rem; color: var(--ink); background: var(--paper); border: 1px solid var(--ink-2); border-radius: 4px; padding: 0.55rem 0.7rem; width: 100%; }
.contact textarea { resize: vertical; min-height: 8rem; }
.contact input:focus-visible, .contact textarea:focus-visible { outline: 3px solid var(--focus); outline-offset: 1px; }
.contact button { justify-self: start; font: inherit; font-weight: 600; color: #fff; background: var(--green); border: 0; border-radius: 4px; padding: 0.6rem 1.25rem; cursor: pointer; }
.contact button:disabled { opacity: 0.6; cursor: wait; }
.contact .form-status { margin: 0; min-height: 1.55em; color: var(--ink-2); }
.contact .hp { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
footer { padding: 2.5rem 0 4rem; border-top: 1px solid var(--rule); color: var(--ink-2); font-size: 0.875rem; }
footer p { margin: 0.35rem 0; }
@media (max-width: 40rem) {
  body { font-size: 1rem; }
  .ahead { gap: 1rem 1.75rem; }
  /* Phones: the nav wraps onto two or three rows of whole links; padding makes each a 44px tap target. */
  .top { padding-top: 1rem; }
  .top nav a { padding: 0.65rem 0; }
  /* Four-column tables (monthly values, BLS revisions) are wider than a 320px phone at full size. */
  table { font-size: 0.875rem; }
  td + td, th + th { padding-left: 0.6rem; }
}
@media (prefers-reduced-motion: reduce) { * { scroll-behavior: auto !important; } }
</style>
</head>
<body>
<div class="wrap">
<header class="top">
  <a class="brand" href="/">Condor</a>
  <nav aria-label="Sections">
    <a href="#uses">Ways to use</a>
    <a href="#history">History</a>
    <a href="#data">Data</a>
    <a href="#method">How it works</a>
    <a href="#faq">Questions</a>
    ${input.contact ? '<a href="#contact">Contact</a>' : ""}
    <a href="${esc(input.repoUrl)}">Source code</a>
  </nav>
</header>
${staging ? `<p class="banner">This is the ${esc(input.environment)} site, used for testing. Values here are not official.</p>` : ""}
<main>
<div class="hero">
  <h1 class="equation"><span>1 Condor</span><span class="eq">=</span><span class="value">$${today.condor}</span></h1>
  <p class="asof"><strong>${esc(longDate(input.today, true))}</strong>, New York time</p>
  <p class="lede">Condor is a unit of account that keeps its purchasing power. It was worth $1.00 on January 1, 1913, and it grows with the Consumer Price Index, so a price set in Condor today buys the same in ten years. A dollar today buys what ${purchasing.toFixed(1)} cents bought in ${firstYear}.</p>
  <div class="ahead" aria-label="Values set in advance">
    ${tomorrow ? `<div>Tomorrow<b>$${tomorrow.condor}</b></div>` : ""}
    <div>Set in advance through<b>${esc(longDate(lastScheduled))}</b></div>
    ${nextMonth && ahead.some((d) => d.date.startsWith(nextMonth.month)) ? `<div>End of ${esc(MONTHS[Number(nextMonth.month.slice(5, 7)) - 1]!)}<b>$${nextMonth.condor}</b></div>` : ""}
  </div>
</div>

<section id="history" aria-labelledby="h-history">
  <h2 id="h-history">From $1 to $${today.condor.slice(0, today.condor.indexOf(".") + 3)}</h2>
  <p class="sub">The dollar value of 1 Condor at the end of every month since ${firstYear}. Hover or tap for exact values.</p>
  ${renderChart(chartPoints, { month: curMonth, value: today.raw, label: today.condor })}
</section>

<section id="uses" aria-labelledby="h-uses">
  <h2 id="h-uses">Ways to use Condor</h2>
  <p class="sub">Set an amount in Condor, settle it in dollars. The amount keeps its purchasing power for as long as the agreement runs, without anyone renegotiating.</p>

  <div class="uses-intro">
    <p>Chile has done this since 1967 with the Unidad de Fomento. Nearly all Chilean mortgages are written in UF, and so are most formal leases, insurance premiums, private health plans and many school fees. Mexico, Colombia and Uruguay later created units of their own. The United States has no such unit. Its inflation-linked contracts each name a CPI series, a lag and a rounding rule, and spell out the arithmetic themselves. Condor does that work once, publishes the result every day, and sets each month's values in advance.</p>
  </div>

  <div class="how">
    <h3>How it works in practice</h3>
    <p>Write the amount in Condor. When a payment is due, multiply by that day's value and pay in dollars.</p>
    <p class="example">A lease at ${RENT} Condor a month costs <strong>${rentNow}</strong> today${rentThen ? `. On January 1, ${jan1!.year}, the same ${RENT} Condor cost ${rentThen}` : ""}. Nothing in the lease changed; the dollars kept up with prices.</p>
  </div>

  <div class="uses">
    <div>
      <h3>Rent and leases</h3>
      <p>Replaces a fixed yearly increase (such as 3%) that is too much in calm years and too little in inflationary ones. Works best for multi-year residential leases, commercial leases and ground leases.</p>
    </div>
    <div>
      <h3>Long-term contracts</h3>
      <p>Service agreements, retainers, licensing fees, royalties and maintenance contracts that run for years. Neither side has to bargain over a cost-of-living adjustment at each renewal.</p>
    </div>
    <div>
      <h3>Private loans</h3>
      <p>A loan between family members or business partners, written in Condor, is repaid in the same purchasing power it was lent in. Any interest rate on top is then a real rate.</p>
    </div>
    <div>
      <h3>Pay and raises</h3>
      <p>Express a salary in Condor to see whether a raise beat inflation, or agree pay that adjusts automatically. In Chile salaries usually stay in pesos, so weigh this carefully: see the caution about income below.</p>
    </div>
    <div>
      <h3>Savings goals and plans</h3>
      <p>A goal of 1,000 Condor (${dollars(Math.round(1000 * today.raw / 100) * 100).replace(".00", "")} today) stays meaningful in ten years; a dollar figure does not. The same works for bequests in a will, gifts promised over time, or a nonprofit's multi-year pledges.</p>
    </div>
    <div>
      <h3>Comparing prices across time</h3>
      <p>Divide any historical price by that year's Condor value to state it in constant dollars. The yearly table below has every January 1 since 1913.</p>
    </div>
  </div>

  <div class="clause">
    <h3>Example contract wording</h3>
    <blockquote>The monthly rent is ${RENT} Condor, payable in U.S. dollars. The amount due is ${RENT} multiplied by the value of 1 Condor published at uscondor.org for the payment's due date, rounded to the nearest cent. If that value is ever unavailable, the parties will use the most recent published value.</blockquote>
    <p class="note">An illustration only, not legal advice. Have a lawyer review any contract that uses Condor.</p>
  </div>

  <div class="caution">
    <h3>Things to weigh first</h3>
    <ul>
      <li><strong>Your income may not keep pace.</strong> If you earn fixed dollars and owe Condor, more of each paycheck goes to the obligation as prices rise. This is the main criticism of the UF in Chile.</li>
      <li><strong>It is a national average.</strong> Condor follows the U.S. city-average CPI. Costs where you live, or in your industry, can rise faster or slower.</li>
      <li><strong>It can go down.</strong> If prices fall, so does Condor. Agree in advance whether a floor applies.</li>
      <li><strong>It runs about two months behind.</strong> Each month follows the CPI from two months earlier, which is what lets values be set in advance.</li>
      <li><strong>Payments are always in dollars.</strong> Condor is a measuring stick, not money. It does not change what you pay with.</li>
    </ul>
  </div>
</section>

<section aria-labelledby="h-days">
  <h2 id="h-days">Daily values</h2>
  <p class="sub">Each month's values are fixed by the 25th of the month before, so you can quote a price for any date in the coming weeks today.</p>
  <div class="cols">
    <div>
      <h3>Coming up</h3>
      ${ahead.length ? `<table class="table-ahead"><thead><tr><th scope="col">Date</th><th scope="col">1 Condor</th></tr></thead><tbody>${ahead.map((d) => row(d)).join("")}</tbody></table>` : `<p>The next month's values are published after the 25th.</p>`}
    </div>
    <div>
      <h3>Last 30 days</h3>
      <table><thead><tr><th scope="col">Date</th><th scope="col">1 Condor</th></tr></thead><tbody>${past.map((d) => row(d, d.date === input.today ? "today" : "")).join("")}</tbody></table>
    </div>
  </div>
</section>

<section aria-labelledby="h-months">
  <h2 id="h-months">Last 12 months</h2>
  <p class="sub">Value on the last day of each month. Each month follows the CPI from two months earlier.</p>
  <div class="years">
  <table><thead><tr><th scope="col">Month</th><th scope="col">Month-end value</th><th scope="col">Change</th><th scope="col">CPI used</th></tr></thead><tbody>${monthRows}</tbody></table>
  </div>
</section>

<section aria-labelledby="h-years">
  <h2 id="h-years">Every year since ${firstYear}</h2>
  <p class="sub">Each row is January 1 of that year. The first column is what one Condor was worth in dollars then. The last is what it now takes to buy what $1 bought then.</p>
  <div class="years">
  <table><thead><tr><th scope="col">Year</th><th scope="col">Dollars per Condor</th><th scope="col">What $1 then costs today</th></tr></thead><tbody>${yearRows.split("</tr>").slice(0, 10).join("</tr>")}</tr></tbody></table>
  <details><summary>Show all ${input.years.length} years</summary>
  <table><thead><tr><th scope="col">Year</th><th scope="col">Dollars per Condor</th><th scope="col">What $1 then costs today</th></tr></thead><tbody>${yearRows}</tbody></table>
  </details>
  </div>
</section>

<section id="data" aria-labelledby="h-data">
  <h2 id="h-data">Download the data</h2>
  <p class="sub">Free to use for any purpose, no attribution required (CC0). Updated every day.</p>
  <ul class="downloads">
    <li><a href="/data/daily.csv">daily.csv</a><span>Every day since January 1, 1913, including values set in advance</span></li>
    <li><a href="/data/monthly.csv">monthly.csv</a><span>First and last value of each month, with the CPI month used</span></li>
    <li><a href="/data/yearly.csv">yearly.csv</a><span>January 1 of each year</span></li>
    <li><a href="/data/latest.json">latest.json</a><span>Today's value and the scheduled values, for apps</span></li>
    <li><a href="/data/checksums.txt">checksums.txt</a><span>SHA-256 of each file, to check your download</span></li>
  </ul>
</section>

<section id="method" aria-labelledby="h-method">
  <h2 id="h-method">How it works</h2>
  <p>Condor follows the Consumer Price Index for All Urban Consumers (CPI-U), not seasonally adjusted, published monthly by the U.S. Bureau of Labor Statistics. It works like Chile's Unidad de Fomento: the value changes a little every day, so there are no jumps when new inflation data comes out.</p>
  <div class="formula">
    <p>At the end of each month, 1 Condor = CPI from two months earlier ÷ CPI for January 1913.</p>
    <p>Within the month, the value grows by the same percentage every day to reach that target.</p>
  </div>
  <p>A month uses the latest CPI that BLS published by the 25th of the month before. If none was published in time, as in late 2025 when a government shutdown cancelled the October CPI, the value holds steady for that month and catches up the next. Once a value is published here it never changes.</p>
  ${allReconstructed ? `<p>Values before Condor's public launch are reconstructed: calculated with the same formula from BLS history.</p>` : `<p>Values before ${esc(longDate(input.launchDate!))} are reconstructed: calculated with the same formula from BLS history. From that date on, every value was published here in advance.</p>`}
  <p>The full rules are in the <a href="${esc(input.repoUrl)}/blob/main/SPEC.md">specification</a>.</p>
  <h3 id="name">Why "Condor"</h3>
  <p>Condor stands for CONstant DOllar Reference. In the open-source tradition of recursive names like GNU (GNU's Not Unix), it also stands for CONDOR's Our New Dollar Of Reference. And the Andean condor is on Chile's coat of arms, a nod to the Unidad de Fomento that inspired the project.</p>
  <h3 id="revisions">Changes by BLS</h3>
  ${revisions}
</section>
<section id="faq" aria-labelledby="h-faq">
  <h2 id="h-faq">Common questions</h2>
  <dl class="faq">
    <dt>Is Condor a currency or a cryptocurrency?</dt>
    <dd>Neither. Condor is a unit of account: a published number you can write into an agreement. Nothing is issued, bought or held, and every payment is made in dollars.</dd>
    <dt>Why not just use TIPS or I bonds?</dt>
    <dd>Those are investments you buy from the Treasury. Condor is a way to state an amount in a lease, a loan or a contract between any two parties, so it protects whatever they agree on, not only money lent to the government.</dd>
    <dt>Why CPI-U, not seasonally adjusted?</dt>
    <dd>CPI-U is the inflation measure most contracts already use, and it goes back to 1913. The seasonally adjusted figures are revised every year, while the unadjusted ones are essentially final when first published. A unit of account cannot depend on numbers that change later.</dd>
    <dt>Isn't the official CPI understated?</dt>
    <dd>Some critics say it is, pointing to changes since the 1980s in how BLS handles substitution between products, quality improvements and housing costs. Others, including BLS economists, dispute those claims, and independent price measures have tended to track the CPI closely. No index measures everyone's cost of living perfectly. Condor uses the CPI because it is official, consistent back to 1913 and already written into most U.S. contracts, so anyone can check every value. If you think it runs low, an agreement can add a margin on top, such as Condor plus 1% a year. Even an imperfect index keeps a long agreement far closer to real costs than a fixed dollar amount or a fixed yearly increase.</dd>
    <dt>Why does it run two months behind?</dt>
    <dd>BLS publishes each month's CPI about two weeks after the month ends. Using the CPI from two months earlier means every value for the coming month can be fixed and published before it starts, so you always know what a payment will cost.</dd>
    <dt>What if BLS revises a number?</dt>
    <dd>Condor records each CPI value once and never recalculates a published value. If BLS later reports a different figure, the change is logged and shown on this page, but not applied.</dd>
    <dt>What happens if the CPI is late or missing?</dt>
    <dd>If BLS has not published by the 25th of the month before, Condor holds steady for that month and catches up the next. That happened in late 2025, when a government shutdown cancelled the October CPI.</dd>
    <dt>What if this project disappears?</dt>
    <dd>The formula is public, the data is free to copy (CC0), and the code is open source. Anyone can recompute every value from BLS data, and every published file is archived with its checksum in the project's public history on GitHub.</dd>
  </dl>
</section>
${input.contact ? contactSection(input.contact.turnstileSiteKey, input.repoUrl) : ""}
</main>
<footer>
  <p>Condor is an independent open-source project. It is not affiliated with the U.S. government or the Bureau of Labor Statistics, and it is not financial advice.</p>
  <p>Code under the Apache 2.0 license, data under CC0. <a href="${esc(input.repoUrl)}">${esc(input.repoUrl.replace("https://", ""))}</a></p>
  <p>Page built ${esc(input.generatedAt.replace("T", " ").slice(0, 16))} UTC.</p>
</footer>
</div>
</body>
</html>
`;
}

/**
 * The contact form. Posts to the Worker at /api/contact (see src/worker/contact.ts).
 * The Turnstile script loads only when the form nears the screen, so most
 * visitors never download it. "website" is a honeypot that people never see.
 */
function contactSection(siteKey: string, repoUrl: string): string {
  return `<section id="contact" aria-labelledby="h-contact">
  <h2 id="h-contact">Contact</h2>
  <p class="sub">Questions, corrections or ideas about Condor? Send a message and a person will read it and reply by email. Bugs in the code can also go to <a href="${esc(repoUrl)}/issues">GitHub issues</a>.</p>
  <form id="contact-form" class="contact" action="/api/contact" method="post">
    <label><span>Name <small>(optional)</small></span><input name="name" maxlength="100" autocomplete="name"></label>
    <label>Email<input type="email" name="email" required maxlength="254" autocomplete="email"></label>
    <label>Message<textarea name="message" required minlength="10" maxlength="5000" rows="6"></textarea></label>
    <div class="hp" aria-hidden="true"><label>Leave this field empty<input name="website" tabindex="-1" autocomplete="off"></label></div>
    <input type="hidden" name="elapsed" value="0">
    <div id="contact-turnstile" data-sitekey="${esc(siteKey)}"></div>
    <button type="submit">Send message</button>
    <p class="form-status" role="status" aria-live="polite"></p>
  </form>
  <noscript><p>The contact form needs JavaScript.</p></noscript>
</section>
<script>
(() => {
  const f = document.getElementById("contact-form");
  if (!f) return;
  const t0 = Date.now(), box = document.getElementById("contact-turnstile"), status = f.querySelector(".form-status"), btn = f.querySelector("button");
  let loaded = false, wid;
  function load() {
    if (loaded) return;
    loaded = true;
    window.onCondorTurnstile = () => { wid = turnstile.render(box, { sitekey: box.dataset.sitekey, action: "contact", theme: "auto", size: "flexible" }); };
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onCondorTurnstile";
    s.async = true;
    document.head.appendChild(s);
  }
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: "600px" });
    io.observe(f);
  } else load();
  f.addEventListener("focusin", load);
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!f.reportValidity()) return;
    f.elements.elapsed.value = String(Date.now() - t0);
    btn.disabled = true;
    status.textContent = "Sending...";
    try {
      const r = await fetch(f.action, { method: "POST", body: new FormData(f) });
      const j = await r.json();
      if (j.ok) { f.reset(); status.textContent = "Thank you. Your message was sent, and you will get a reply by email."; }
      else status.textContent = j.error || "Something went wrong. Please try again.";
    } catch {
      status.textContent = "Your message could not be sent. Please check your connection and try again.";
    }
    btn.disabled = false;
    if (window.turnstile && wid !== undefined) turnstile.reset(wid);
  });
})();
</script>`;
}

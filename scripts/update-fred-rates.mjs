// Fetch the latest Freddie Mac PMMS weekly averages and write them into
// project/app/app.jsx so the calculator defaults stay current.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(root, "..", "project", "app", "app.jsx");
const UA = "BlyMortgageCalculator/1.0 (+https://github.com/kevinjones-lang/bly-mortgage-calculator)";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatAsOf(isoDate) {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day || month < 1 || month > 12) {
    throw new Error("Invalid observation date: " + isoDate);
  }
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

function parseFredCsv(text, seriesId) {
  const lines = text.trim().split(/\r?\n/).filter(Boolean);
  for (let i = lines.length - 1; i >= 1; i--) {
    const [date, raw] = lines[i].split(",");
    const value = Number(raw);
    if (date && Number.isFinite(value) && raw !== "." && raw !== "") {
      return { date, value, seriesId };
    }
  }
  throw new Error("No observations in FRED CSV for " + seriesId);
}

async function fetchText(url) {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/csv,text/html,*/*" },
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

async function fromFred() {
  const [thirtyCsv, fifteenCsv] = await Promise.all([
    fetchText("https://fred.stlouisfed.org/graph/fredgraph.csv?id=MORTGAGE30US"),
    fetchText("https://fred.stlouisfed.org/graph/fredgraph.csv?id=MORTGAGE15US"),
  ]);
  const thirty = parseFredCsv(thirtyCsv, "MORTGAGE30US");
  const fifteen = parseFredCsv(fifteenCsv, "MORTGAGE15US");
  if (thirty.date !== fifteen.date) {
    throw new Error(`FRED dates differ: ${thirty.date} vs ${fifteen.date}`);
  }
  return {
    thirty: thirty.value,
    fifteen: fifteen.value,
    asOf: formatAsOf(thirty.date),
    source: "FRED MORTGAGE30US / MORTGAGE15US",
  };
}

function parsePmmsDate(text) {
  const iso = text.match(/averages as of\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  if (iso) {
    const month = String(iso[1]).padStart(2, "0");
    const day = String(iso[2]).padStart(2, "0");
    return `${iso[3]}-${month}-${day}`;
  }
  throw new Error("Could not find PMMS as-of date");
}

async function fromFreddieMac() {
  const html = await fetchText("https://www.freddiemac.com/pmms");
  const date = parsePmmsDate(html);
  const rates = [...html.matchAll(/"interestRate":\s*"([0-9.]+)"/g)].map((m) => Number(m[1]));
  if (rates.length < 2 || !rates.every(Number.isFinite)) {
    throw new Error("Could not parse Freddie Mac PMMS rates");
  }
  return {
    thirty: rates[0],
    fifteen: rates[1],
    asOf: formatAsOf(date),
    source: "Freddie Mac PMMS",
  };
}

async function latestRates() {
  try {
    return await fromFred();
  } catch (fredErr) {
    console.warn("FRED fetch failed, falling back to Freddie Mac PMMS:", fredErr.message);
    return fromFreddieMac();
  }
}

function applyRates(source, rates) {
  const next = `const FRED_RATES = { thirty: ${rates.thirty}, fifteen: ${rates.fifteen}, asOf: "${rates.asOf}" };`;
  if (!/const FRED_RATES = \{ thirty: [0-9.]+, fifteen: [0-9.]+, asOf: "[^"]+" \};/.test(source)) {
    throw new Error("Could not find FRED_RATES in project/app/app.jsx");
  }
  return source.replace(
    /const FRED_RATES = \{ thirty: [0-9.]+, fifteen: [0-9.]+, asOf: "[^"]+" \};/,
    next
  );
}

const rates = await latestRates();
const before = await readFile(APP, "utf8");
const after = applyRates(before, rates);
if (after === before) {
  console.log(`Rates already current: ${rates.thirty}% / ${rates.fifteen}% as of ${rates.asOf} (${rates.source})`);
} else {
  await writeFile(APP, after);
  console.log(`Updated FRED_RATES to ${rates.thirty}% / ${rates.fifteen}% as of ${rates.asOf} (${rates.source})`);
}

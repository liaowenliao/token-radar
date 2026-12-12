#!/usr/bin/env node
// Gate check for the Token Launch Radar board.
//
// Reads /tmp/radar-out2/board.json (or RADAR_OUT_DIR / the first argument) and checks it against the
// sealed snapshot at ../kit-radar/input/snapshot.json using the gate's board rules. Node stdlib only.
//
//   node scripts/check-gate.mjs
//
// Prints PASS/FAIL for every check and exits non-zero when any check fails.

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const SNAPSHOT_PATH = resolve(REPO, '..', 'kit-radar', 'input', 'snapshot.json');
const OUT_DIR = process.env.RADAR_OUT_DIR ?? process.argv[2] ?? '/tmp/radar-out2';
const BOARD_PATH = resolve(OUT_DIR, 'board.json');

/** The check script's cap for implied_value_usd: 1..100,000,000,000 whole dollars. */
const MAX_IMPLIED_VALUE_USD = 100_000_000_000;

let board;
let snapshot;
try {
  board = JSON.parse(readFileSync(BOARD_PATH, 'utf8'));
  snapshot = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));
} catch (error) {
  console.error(`FAIL  load inputs — ${error.message}`);
  process.exit(1);
}

const rows = Array.isArray(board) ? board : board?.rows;
if (!Array.isArray(rows)) {
  console.error(`FAIL  load board — ${BOARD_PATH} has no rows array`);
  process.exit(1);
}

const checks = [];
const check = (name, run) => {
  try {
    const detail = run();
    checks.push({ ok: true, name, detail });
  } catch (error) {
    checks.push({ ok: false, name, detail: error.message });
  }
};

const fail = (message) => {
  throw new Error(message);
};

check('row count 100..4000', () => {
  if (rows.length < 100 || rows.length > 4000) fail(`${rows.length} rows`);
  return `${rows.length} rows`;
});

check('ranks exactly 1..N', () => {
  const ranks = rows.map((row) => row.rank);
  const bad = ranks.find((rank) => !Number.isSafeInteger(rank) || rank < 1 || rank > rows.length);
  if (bad !== undefined) fail(`rank ${String(bad)} is not a whole number in 1..${rows.length}`);
  const sorted = [...ranks].sort((a, b) => a - b);
  for (let index = 0; index < sorted.length; index++) {
    if (sorted[index] !== index + 1) fail(`rank ${index + 1} appears ${sorted[index]}`);
  }
  return `1..${rows.length} exactly once each`;
});

check('implied_value_usd safe integer 1..1e11', () => {
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const value = row.implied_value_usd;
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_IMPLIED_VALUE_USD) {
      fail(`${row.slug} has implied_value_usd ${String(value)}`);
    }
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return `min $${min.toLocaleString('en-US')}, max $${max.toLocaleString('en-US')}`;
});

check('implied_value_usd non-increasing with rank, not all equal', () => {
  const ordered = [...rows].sort((a, b) => a.rank - b.rank);
  for (let index = 1; index < ordered.length; index++) {
    if (ordered[index].implied_value_usd > ordered[index - 1].implied_value_usd) {
      fail(`rank ${ordered[index].rank} (${ordered[index].slug}) outranks rank ${ordered[index - 1].rank}`);
    }
  }
  const values = new Set(ordered.map((row) => row.implied_value_usd));
  if (values.size < 2) fail(`all ${ordered.length} rows share the same implied value`);
  return `${values.size} distinct values, rank order is descending`;
});

check('all watchlist slugs present', () => {
  const watchlist = Array.isArray(snapshot.watchlist) ? snapshot.watchlist : [];
  const slugs = new Set(rows.map((row) => row.slug));
  const missing = watchlist.filter((slug) => !slugs.has(slug));
  if (missing.length > 0) fail(`missing ${missing.length}: ${missing.slice(0, 5).join(', ')}`);
  return `${watchlist.length}/${watchlist.length} watchlist slugs present`;
});

check('farm_steps 3..12 steps, each 20..600 chars', () => {
  let minLength = Infinity;
  let maxLength = -Infinity;
  for (const row of rows) {
    const steps = row.farm_steps;
    if (!Array.isArray(steps) || steps.length < 3 || steps.length > 12) {
      fail(`${row.slug} has ${Array.isArray(steps) ? steps.length : String(steps)} farm steps`);
    }
    for (const step of steps) {
      const length = typeof step === 'string' ? step.trim().length : -1;
      if (length < 20 || length > 600) fail(`${row.slug} has a farm step of ${length} chars`);
      minLength = Math.min(minLength, length);
      maxLength = Math.max(maxLength, length);
    }
  }
  return `steps ${Math.min(...rows.map((row) => row.farm_steps.length))}-${Math.max(...rows.map((row) => row.farm_steps.length))}; chars ${minLength}-${maxLength}`;
});

check('every slug exists in snapshot', () => {
  const known = new Set(snapshot.protocols.map((protocol) => protocol.slug));
  const unknown = [...new Set(rows.map((row) => row.slug).filter((slug) => !known.has(slug)))];
  if (unknown.length > 0) fail(`invented slugs: ${unknown.slice(0, 5).join(', ')}`);
  return `all ${new Set(rows.map((row) => row.slug)).size} row slugs are snapshot protocols`;
});

check('every slug appears once', () => {
  const seen = new Set();
  const duplicates = [];
  for (const row of rows) {
    if (seen.has(row.slug)) duplicates.push(row.slug);
    seen.add(row.slug);
  }
  if (duplicates.length > 0) fail(`duplicates: ${[...new Set(duplicates)].slice(0, 5).join(', ')}`);
  return `${seen.size} unique slugs`;
});

for (const { ok, name, detail } of checks) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
}

const failed = checks.filter((entry) => !entry.ok).length;
console.log('');
if (failed === 0) {
  console.log(`ALL CHECKS PASS (${checks.length}/${checks.length})`);
  process.exit(0);
}
console.log(`${failed} CHECK${failed === 1 ? '' : 'S'} FAILED (${checks.length - failed}/${checks.length} passed)`);
process.exit(1);

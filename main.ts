// main.ts — the Token Launch Radar entrypoint.
//
// Reads a frozen DeFiLlama snapshot, scores every pre-token protocol with the peer-ratio model in
// lib/model.ts, and writes a ranked board, a static dashboard plus its local data, and the judge-facing
// dossier. Node standard library only; no npm installs and no network.
//
//   MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit-radar/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBoard, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The dossier caps the build spec fixes: the text cap shapes the bytes, the rest only refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASHBOARD_CAPS = { max_files: 400, max_bytes: 4_194_304 };

/** A valid 1x1 transparent PNG, written only when screenshots/ has no rendered capture yet. */
const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

/** --name <value> or --name=<value> out of the arguments, else the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((value) => value.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

/** Copy a directory tree, skipping dot files and dot directories when asked. */
function copyTree(from: string, to: string, skipDot: boolean): void {
  if (!existsSync(from)) return;
  const stat = statSync(from);
  if (stat.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      if (skipDot && entry.name.startsWith('.')) continue;
      const source = join(from, entry.name);
      const target = join(to, entry.name);
      if (entry.isDirectory()) copyTree(source, target, skipDot);
      else if (entry.isFile()) {
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(source, target);
      }
    }
    return;
  }
  if (stat.isFile()) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
  }
}

/** The file names buildDossier would see as screenshots (dot files skipped). */
function imageNames(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name);
}

// ---------------------------------------------------------------- arguments and input

const inputArg = arg('input', '/input');
const inputPath = resolve(inputArg);
const snapshotFile = existsSync(inputPath) && statSync(inputPath).isFile() ? inputPath : join(inputPath, 'snapshot.json');
if (!existsSync(snapshotFile)) {
  process.stderr.write(
    `token radar: no snapshot at ${snapshotFile}. Pass --input <snapshot.json|directory> or mount the sealed /input.\n`,
  );
  process.exit(2);
}

const out = resolve(arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output'));
if (out === resolve(HERE)) {
  process.stderr.write(`token radar: refusing to use the repository root itself as the output directory (${out}).\n`);
  process.exit(2);
}

let snapshot;
try {
  snapshot = parseSnapshot(readFileSync(snapshotFile, 'utf8'));
} catch (error) {
  process.stderr.write(`token radar: cannot read the snapshot at ${snapshotFile}: ${(error as Error).message}\n`);
  process.exit(1);
}

let board;
try {
  board = buildBoard(snapshot);
} catch (error) {
  process.stderr.write(`token radar: the model could not build a valid board: ${(error as Error).message}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------- output tree

mkdirSync(out, { recursive: true });

// The board and the data file the dashboard reads from output root.
writeFileSync(join(out, 'board.json'), `${JSON.stringify(board, null, 2)}\n`);
const data = dataScript(board);
writeFileSync(join(out, 'data.js'), data);

// A fresh copy of the page and its screenshots, so stale files from an earlier run cannot leak in.
const dashboardTo = join(out, 'dashboard');
const screenshotsTo = join(out, 'screenshots');
rmSync(dashboardTo, { recursive: true, force: true });
rmSync(screenshotsTo, { recursive: true, force: true });
copyTree(join(HERE, 'dashboard'), dashboardTo, true);
mkdirSync(screenshotsTo, { recursive: true });
copyTree(join(HERE, 'screenshots'), screenshotsTo, true);

// A self-contained dashboard folder: the same board next to the page for the ./data.js fallback.
writeFileSync(join(dashboardTo, 'data.js'), data);

// The repository ships screenshots/.gitkeep only: captures are rendered later from scripts/SHOOT.md.
// buildDossier refuses an empty screenshots/, so put one clearly-named transparent placeholder in the
// output until those captures exist. A run after rendering copies the real captures and skips this.
const shots = imageNames(screenshotsTo);
let placeholder = false;
if (shots.length === 0) {
  writeFileSync(join(screenshotsTo, 'placeholder.png'), PLACEHOLDER_PNG);
  placeholder = true;
}

try {
  writeFileSync(
    join(out, 'dossier.json'),
    buildDossier(out, {
      text_max_bytes: 65_536,
      screenshots: { max: 4, max_bytes: 524_288 },
      dashboard: { max_files: 400, max_bytes: 4_194_304 },
    }),
  );
} catch (error) {
  process.stderr.write(`token radar: could not write dossier.json: ${(error as Error).message}\n`);
  process.exit(1);
}

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols scanned, ${board.meta.pre_token_found} pre-token, ${board.meta.watchlist_size} on the watchlist\n` +
    `token radar: ${board.rows.length} ranked rows; implied airdrop pool $${board.meta.total_implied_airdrop_pool_usd.toLocaleString('en-US')}\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${dashboardTo}/, ${screenshotsTo}/ (${placeholder ? '1 placeholder' : `${shots.length} images`}) and ${join(out, 'dossier.json')}\n`,
);
if (placeholder) {
  process.stderr.write(
    'token radar: screenshots/ held no captures; wrote a transparent placeholder so dossier.json could be built. Render scripts/SHOOT.md before final scoring.\n',
  );
}

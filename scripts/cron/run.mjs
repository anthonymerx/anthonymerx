// The daily job that keeps the profile alive, run by Railway rather than by
// GitHub Actions.
//
// WHY THIS EXISTS. Until 2026-08-13 three scheduled workflows did this work:
// sententia.yml rotated the quote card, tabula.yml refreshed the ledger, and
// snake.yml redrew the contribution snake. The work has since moved to one
// small container that does exactly what the runners used to do, on a clock
// this repository owns.
//
//   node scripts/cron/run.mjs           # the real thing
//   DRY_RUN=1 node scripts/cron/run.mjs # everything except the pushes
//   PROFILE_TASK=banner node scripts/cron/run.mjs  # only hang this hour's banner
//
// Environment: GH_TOKEN (required), PROFILE_USER, PROFILE_REPO, and
// PROFILE_REMOTE, which overrides the clone URL. Point that at a local bare
// clone to rehearse the whole thing, pushes included, without touching GitHub.
//
// It clones rather than working in place, so it always runs the generators as
// they are committed, and so a half-finished run leaves nothing behind. The
// rotation itself is free: gen-sententia already seeds assets/sententia.svg
// with today's card from the day of the year, the same formula sententia.yml
// used, so `npm run verify` both rotates the card and proves every other asset
// still matches its generator. That check used to be verify.yml's job and is
// now the only automated guard the generators have.
//
// THE BANNER. main holds five banner designs (assets/banner/<id>.svg, listed in
// scripts/banners.json) and the README shows output/banner.svg, as it shows the
// snake. Every run copies the design for the current UTC hour there; the daemon
// also runs that step alone every hour. Hourly commits go to output, not main,
// so main's history stays readable.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { designForHour } from './rotation.mjs';

const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const USER = process.env.PROFILE_USER || 'anthonymerx';
const REPO = process.env.PROFILE_REPO || 'anthonymerx/anthonymerx';
const DRY_RUN = !!process.env.DRY_RUN;
const TASK = process.env.PROFILE_TASK || 'daily';
const AUTHOR_NAME = process.env.PROFILE_AUTHOR_NAME || 'praviel-scriptorium';
const AUTHOR_EMAIL = process.env.PROFILE_AUTHOR_EMAIL || 'anthony@praviel.com';

// Nothing here may hang. The daemon awaits this whole script before scheduling
// the next day, so a stalled clone or a socket that never closes would cost
// every future run, not just this one. Every subprocess and every request
// below carries a deadline. maxBuffer is raised well past anything npm or git
// actually prints, because overflowing it fails the run with an opaque ENOBUFS.
const EXEC = { encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 * 1024 * 1024 };
const GIT_TIMEOUT_MS = 5 * 60_000;
const NPM_TIMEOUT_MS = 8 * 60_000;
const SNAKE_TIMEOUT_MS = 5 * 60_000;
const API_TIMEOUT_MS = 30_000;

if (!TOKEN) {
  console.error('GH_TOKEN is not set. Nothing can be fetched or pushed without it.');
  process.exit(1);
}
if (TASK !== 'daily' && TASK !== 'banner') {
  console.error(`PROFILE_TASK must be daily or banner, got ${JSON.stringify(TASK)}`);
  process.exit(1);
}

const remote = process.env.PROFILE_REMOTE || `https://x-access-token:${TOKEN}@github.com/${REPO}.git`;
/** Never let the token reach a log line, however the failure arrives. */
const redact = (s) => String(s).split(TOKEN).join('***');

const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

/** Describe why a subprocess died, distinguishing a timeout from a bad exit. */
function why(err, timeoutMs) {
  if (err.signal === 'SIGTERM' && err.killed) return ` (timed out after ${timeoutMs / 60_000} min)`;
  return '';
}

function git(cwd, args, opts = {}) {
  try {
    return execFileSync('git', ['-c', `user.name=${AUTHOR_NAME}`, '-c', `user.email=${AUTHOR_EMAIL}`, ...args], {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      ...EXEC,
      ...opts,
    });
  } catch (err) {
    throw new Error(
      redact(`git ${args[0]} failed${why(err, GIT_TIMEOUT_MS)}\n${err.stdout ?? ''}${err.stderr ?? ''}`),
    );
  }
}

function npm(cwd, args, timeout = NPM_TIMEOUT_MS) {
  try {
    return execFileSync('npm', args, { cwd, timeout, ...EXEC });
  } catch (err) {
    throw new Error(
      redact(`npm ${args.join(' ')} failed${why(err, timeout)}\n${err.stdout ?? ''}${err.stderr ?? ''}`),
    );
  }
}

async function request(path, accept) {
  // Node's fetch has no default timeout; without this a hung socket waits forever.
  const res = await fetch(`https://api.github.com/${path}`, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: accept,
      'User-Agent': `${USER}-profile-cron`,
    },
  });
  if (!res.ok) throw new Error(`GET ${path} -> ${res.status} ${res.statusText}`);
  return res;
}

const api = async (path) => (await request(path, 'application/vnd.github+json')).json();
/** A file on main, as committed. */
const fileOnMain = async (path) =>
  (await request(`repos/${REPO}/contents/${path}?ref=main`, 'application/vnd.github.raw')).text();

/** Follower count, join year and public non-fork repo count, as tabula.yml counted them. */
async function ledger() {
  const me = await api(`users/${USER}`);
  let repos = 0;
  // Capped rather than open-ended: a paginator that never terminates would hang
  // the run, and 20 pages is 2000 repositories.
  let page = 1;
  for (; page <= 20; page++) {
    const batch = await api(`users/${USER}/repos?per_page=100&type=owner&page=${page}`);
    repos += batch.filter((r) => !r.private && !r.fork).length;
    if (batch.length < 100) break;
  }
  if (page > 20) throw new Error('repo pagination did not terminate within 20 pages');
  return { followers: me.followers, createdYear: Number(me.created_at.slice(0, 4)), publicRepos: repos };
}

/** Commit the named paths if any of them moved. Returns true if it pushed. */
function commitAndPush(dir, paths, message, branch) {
  const dirty = git(dir, ['status', '--porcelain', '--', ...paths]).trim();
  if (!dirty) {
    log(`  nothing changed on ${branch}`);
    return false;
  }
  log(`  changed:\n${dirty.split('\n').map((l) => `    ${l}`).join('\n')}`);
  git(dir, ['add', '--', ...paths]);
  git(dir, ['commit', '-m', message]);
  if (DRY_RUN) {
    log(`  DRY_RUN: not pushing to ${branch}`);
    return false;
  }
  git(dir, ['push', 'origin', `HEAD:${branch}`]);
  log(`  pushed to ${branch}`);
  return true;
}

// ---------------------------------------------------------------- main branch

async function rotateAndRefresh(work) {
  const dir = join(work, 'main');
  log('cloning main');
  git(work, ['clone', '--depth', '1', '--branch', 'main', remote, dir]);

  // --include=dev is load-bearing. opentype.js, harfbuzzjs and
  // generate-snake-animation are devDependencies, so a plain `npm ci` under
  // NODE_ENV=production installs none of them and gen:all dies on the first
  // import. Stated here as well as in the Dockerfile so the job does not depend
  // on whatever NODE_ENV the host happens to set.
  log('installing dependencies');
  npm(dir, ['ci', '--include=dev', '--no-audit', '--no-fund']);

  log('refreshing the ledger from the GitHub API');
  const counts = await ledger();
  log(`  followers=${counts.followers} repos=${counts.publicRepos} since=${counts.createdYear}`);
  const statsPath = join(dir, 'scripts', 'stats-data.json');
  const stats = JSON.parse(readFileSync(statsPath, 'utf8'));
  writeFileSync(statsPath, JSON.stringify({ ...stats, ...counts }, null, 2) + '\n');

  // Rotates today's card AND proves nothing else drifted. Fails loudly if a
  // generator regressed, in which case nothing is committed.
  log('regenerating and verifying');
  console.log(npm(dir, ['run', '--silent', 'verify']).trimEnd());

  const paths = ['assets/sententia.svg', 'assets/stats.svg', 'scripts/stats-data.json'];
  const moved = git(dir, ['status', '--porcelain', '--', ...paths]);
  const card = moved.includes('sententia');
  const ledgerMoved = moved.includes('stats');
  const message =
    card && ledgerMoved
      ? 'chore(profile): rotate daily card and refresh the ledger'
      : card
        ? 'chore(sententia): rotate daily card'
        : 'chore(tabula): refresh public ledger';
  commitAndPush(dir, paths, message, 'main');
  return dir;
}

// -------------------------------------------------------------- output branch

function redrawSnake(work, mainDir) {
  const dir = join(work, 'output');
  log('cloning output');
  git(work, ['clone', '--depth', '1', '--branch', 'output', remote, dir]);

  // Same two option strings snake.yml passed to Platane/snk, %23 encoding and
  // all: a raw # would be read as a URL fragment and the colour would be lost.
  const cli = join(mainDir, 'node_modules', 'generate-snake-animation', 'cli.js');
  log('drawing the snake');
  try {
    execFileSync(
      process.execPath,
      [
        cli,
      `--github_user=${USER}`,
        '--output=snake.svg?color_snake=%238B1E1E&color_dots=%23EDE4D3,%23E6CF94,%23C5A059,%23A24E30,%238B1E1E',
        '--output=snake-dark.svg?palette=github-dark&color_snake=%23E6CF94&color_dots=%23262220,%234A3A22,%237A5C2E,%23A8853F,%23C5A059',
      ],
      {
        cwd: dir,
        timeout: SNAKE_TIMEOUT_MS,
        ...EXEC,
        env: { ...process.env, GITHUB_TOKEN: TOKEN },
      },
    );
  } catch (err) {
    throw new Error(
      redact(`snake generator failed${why(err, SNAKE_TIMEOUT_MS)}\n${err.stdout ?? ''}${err.stderr ?? ''}`),
    );
  }

  commitAndPush(dir, ['snake.svg', 'snake-dark.svg'], 'chore(snake): redraw the contribution snake', 'output');
}

// -------------------------------------------------------------------- banner

/**
 * Copy this hour's design to output/banner.svg. The daily run reads the designs
 * from its own clone of main; the hourly run fetches the two files it needs
 * rather than cloning main 24 times a day.
 */
async function hangBanner(work, mainDir) {
  const read = mainDir
    ? async (path) => readFileSync(join(mainDir, path), 'utf8')
    : fileOnMain;
  const ids = JSON.parse(await read('scripts/banners.json')).map((d) => d.id);
  const id = designForHour(ids);
  const svg = await read(`assets/banner/${id}.svg`);
  if (!svg.startsWith('<svg')) throw new Error(`assets/banner/${id}.svg is not an SVG`);

  const dir = join(work, 'banner');
  log(`hanging ${id}`);
  git(work, ['clone', '--depth', '1', '--branch', 'output', remote, dir]);
  writeFileSync(join(dir, 'banner.svg'), svg, 'utf8');
  commitAndPush(dir, ['banner.svg'], `chore(banner): hang ${id} for the hour`, 'output');
}

// ----------------------------------------------------------------------- main

const work = mkdtempSync(join(tmpdir(), 'profile-cron-'));
const failures = [];

try {
  let mainDir = null;
  if (TASK === 'daily') {
    try {
      mainDir = await rotateAndRefresh(work);
      // Deliberately after the push above: a GitHub API hiccup while drawing the
      // snake must not cost the day its quote card.
      try {
        redrawSnake(work, mainDir);
      } catch (err) {
        failures.push(`snake: ${redact(err.message)}`);
      }
    } catch (err) {
      failures.push(`main: ${redact(err.message)}`);
    }
  }
  // Last, and on its own: nothing above may cost the hour its banner, and a
  // banner failure must not cost the day its card.
  try {
    await hangBanner(work, mainDir);
  } catch (err) {
    failures.push(`banner: ${redact(err.message)}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`\n${failures.length} step(s) failed:\n${failures.join('\n\n')}`);
  process.exit(1);
}
log('done');

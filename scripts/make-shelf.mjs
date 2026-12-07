// Rewrites the README's two shelf tables from officina's index. On demand
// only: it needs the network, so it is not part of gen:all or the daily job
// (the same rule as make-opera-minora.mjs).
//
//   node scripts/make-shelf.mjs
//
// Reads https://anthonymerx.github.io/officina/projects.json, keeps the tools
// officina marks published whose repository answers, and whose Pages demo
// answers when it has one (a library with no demo, such as mergeglass, still
// counts), then checks scripts/shelf.json against that set. A published tool
// with no row fails the run: write its one-line description in shelf.json, in
// the page's register, and run again. Rows for tools that are gone are
// dropped. Finally the tables between the shelf markers in README.md are
// rewritten from shelf.json.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { planShelf, rewriteReadme } from './shelf.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = 'https://anthonymerx.github.io/officina/projects.json';
const SHELF = join(ROOT, 'scripts', 'shelf.json');
const README = join(ROOT, 'README.md');

async function answers(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    return res.ok;
  } catch {
    return false;
  }
}

const res = await fetch(INDEX, { signal: AbortSignal.timeout(30_000) });
if (!res.ok) throw new Error(`${INDEX}: HTTP ${res.status}`);
const projects = await res.json();
const ok = new Map();
await Promise.all(projects.map(async (p) => {
  const repo = await answers(p.repoUrl);
  const demo = p.demoUrl ? await answers(p.demoUrl) : true;
  ok.set(p.name, repo && demo);
  if (!repo || !demo) console.warn(`not live: ${p.name} (repository ${repo ? 'ok' : 'down'}, demo ${demo ? 'ok' : 'down'})`);
}));

const shelf = JSON.parse(readFileSync(SHELF, 'utf8'));
const plan = planShelf(shelf, projects, (p) => ok.get(p.name));
if (plan.problems.length) {
  console.error(`shelf.json needs a hand:\n  ${plan.problems.join('\n  ')}`);
  process.exit(1);
}
for (const repo of plan.removed) console.log(`dropped: ${repo} (no longer published and live)`);
writeFileSync(SHELF, `${JSON.stringify(plan.shelf, null, 2)}\n`, 'utf8');
writeFileSync(README, rewriteReadme(readFileSync(README, 'utf8'), plan.shelf), 'utf8');
const n = plan.shelf.gallery.length + plan.shelf.tables.rest.length + plan.shelf.tables.ancient.length;
console.log(`shelf: ${n} tools (${plan.shelf.gallery.length} in the gallery, ${plan.shelf.tables.rest.length} + ${plan.shelf.tables.ancient.length} in the tables)`);

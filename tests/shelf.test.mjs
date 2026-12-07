import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planShelf, renderTable, rewriteReadme, readmeMatches, tableFor } from '../scripts/shelf.mjs';
import { shelfInSync } from '../scripts/verify.mjs';

const p = (name, group, status = 'published') => ({ name, group, status, repoUrl: `https://github.com/anthonymerx/${name}` });
const shelf = {
  gallery: ['g1'],
  tables: {
    rest: [{ repo: 'ai1', group: 'AI engineering', line: 'One.' }],
    ancient: [{ repo: 'old1', group: 'Ancient world', line: 'Two.' }],
  },
};
const readme = 'intro\n<!-- shelf:rest -->\nstale\n<!-- /shelf:rest -->\nmid\n<!-- shelf:ancient -->\n<!-- /shelf:ancient -->\nend\n';

test('groups follow officina: the ancient world in its own table, everything else in the rest', () => {
  assert.equal(tableFor('Ancient world'), 'ancient');
  for (const g of ['AI engineering', 'Developer tools', 'Games']) assert.equal(tableFor(g), 'rest');
});

test('the tables are rewritten between their markers and nowhere else', () => {
  const out = rewriteReadme(readme, shelf);
  assert.ok(out.startsWith('intro\n<!-- shelf:rest -->\n| Repository | What it is |'));
  assert.ok(out.includes('| [old1](https://github.com/anthonymerx/old1) | Two. |\n<!-- /shelf:ancient -->\nend\n'));
  assert.ok(!out.includes('stale'));
  assert.ok(readmeMatches(out, shelf));
  assert.equal(rewriteReadme(out, shelf), out);
  assert.throws(() => rewriteReadme('no markers', shelf), /shelf:rest/);
  assert.throws(() => renderTable([{ repo: 'x', line: 'a | b' }]), /pipe/);
});

test('a hand edit to the README or to shelf.json fails verify', () => {
  const root = mkdtempSync(join(tmpdir(), 'shelf-'));
  try {
    mkdirSync(join(root, 'scripts'));
    writeFileSync(join(root, 'scripts', 'shelf.json'), JSON.stringify(shelf));
    writeFileSync(join(root, 'README.md'), rewriteReadme(readme, shelf));
    assert.equal(shelfInSync(root), true);
    const edited = readFileSync(join(root, 'README.md'), 'utf8').replace('Two.', 'Two, reworded.');
    writeFileSync(join(root, 'README.md'), edited);
    assert.equal(shelfInSync(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the plan keeps published tools, drops the rest, and names what needs a line', () => {
  const projects = [p('g1', 'Games'), p('ai1', 'AI engineering'), p('old1', 'Ancient world', 'draft'), p('new1', 'Ancient world')];
  const plan = planShelf(shelf, projects);
  assert.deepEqual(plan.removed, ['old1']);
  assert.deepEqual(plan.shelf.tables.ancient, []);
  assert.equal(plan.problems.length, 1);
  assert.match(plan.problems[0], /new1 \(Ancient world\) is published but has no row/);
});

test('a dead demo, a wrong table, a duplicate and a missing gallery tool are all caught', () => {
  const projects = [p('g1', 'Games'), p('ai1', 'Ancient world'), p('old1', 'Ancient world')];
  const twice = { ...shelf, tables: { ...shelf.tables, ancient: [...shelf.tables.ancient, { repo: 'old1', group: 'Ancient world', line: 'Again.' }] } };
  const plan = planShelf(twice, projects, (x) => x.name !== 'g1');
  assert.ok(plan.problems.some((m) => /gallery tool g1/.test(m)));
  assert.ok(plan.problems.some((m) => /ai1 is in "rest" but officina groups it as Ancient world/.test(m)));
  assert.ok(plan.problems.some((m) => /old1 is listed twice/.test(m)));
});

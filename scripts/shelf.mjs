// The README's two collapsed shelf tables ("The rest of the shelf" and "The
// ancient workshop"), rendered from scripts/shelf.json. Pure functions only:
// make-shelf.mjs reconciles shelf.json with officina's index over the network,
// and verify.mjs checks offline that the README still matches shelf.json, so a
// hand edit to one cannot drift from the other.

export const TABLES = ['rest', 'ancient'];

/** Which table a tool belongs in, by its officina group. */
export function tableFor(group) {
  return group === 'Ancient world' ? 'ancient' : 'rest';
}

export function renderTable(rows) {
  const lines = ['| Repository | What it is |', '| :-- | :-- |'];
  for (const { repo, line } of rows) {
    if (/[|\n]/.test(line)) throw new Error(`shelf line for ${repo} contains a pipe or a newline`);
    lines.push(`| [${repo}](https://github.com/anthonymerx/${repo}) | ${line} |`);
  }
  return lines.join('\n');
}

const block = (name) => new RegExp(`(<!-- shelf:${name} -->)[\\s\\S]*?(<!-- /shelf:${name} -->)`);

/** README with both tables rewritten between their markers. */
export function rewriteReadme(readme, shelf) {
  let out = readme;
  for (const name of TABLES) {
    const re = block(name);
    if (!re.test(out)) throw new Error(`README.md has no <!-- shelf:${name} --> ... <!-- /shelf:${name} --> markers`);
    out = out.replace(re, (_, open, close) => `${open}\n${renderTable(shelf.tables[name])}\n${close}`);
  }
  return out;
}

export function readmeMatches(readme, shelf) {
  return rewriteReadme(readme, shelf) === readme;
}

/**
 * Reconcile shelf.json with officina's index. `live(project)` says whether the
 * tool can be shown (its repository answers, and its Pages demo answers when
 * it declares one). Rows for tools no longer published or live are dropped.
 * Returns the next shelf and what changed; `problems` lists what a person has
 * to fix in shelf.json (a published tool with no line, a tool in the wrong
 * table, a tool listed twice, a gallery tool that is gone).
 */
export function planShelf(shelf, projects, live = () => true) {
  const repoOf = (p) => p.repoUrl.replace(/\/+$/, '').split('/').pop();
  const shown = new Map(projects.filter((p) => p.status === 'published' && live(p)).map((p) => [repoOf(p), p]));
  const problems = [];
  const removed = [];
  const seen = new Set();
  for (const repo of shelf.gallery) {
    if (!shown.has(repo)) problems.push(`gallery tool ${repo} is not published and live in officina`);
    seen.add(repo);
  }
  const tables = {};
  for (const name of TABLES) {
    tables[name] = [];
    for (const row of shelf.tables[name]) {
      const p = shown.get(row.repo);
      if (!p) { removed.push(row.repo); continue; }
      if (seen.has(row.repo)) { problems.push(`${row.repo} is listed twice`); continue; }
      seen.add(row.repo);
      if (tableFor(p.group) !== name) problems.push(`${row.repo} is in "${name}" but officina groups it as ${p.group}`);
      tables[name].push({ ...row, group: p.group });
    }
  }
  const unlisted = [...shown.keys()].filter((repo) => !seen.has(repo));
  for (const repo of unlisted) {
    problems.push(`${repo} (${shown.get(repo).group}) is published but has no row: write its line in scripts/shelf.json`);
  }
  return { shelf: { ...shelf, tables }, removed, problems };
}

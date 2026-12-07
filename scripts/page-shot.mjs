// Whole-page pictures of the README as GitHub renders it, for review: the
// page at 846px (the desktop column) and 390px (a phone), on GitHub's light
// and dark grounds.
//
//   node scripts/page-shot.mjs [README.md] [--out=.preview/page]
//
// The Markdown goes through GitHub's own renderer (gh api markdown, README
// mode) and is styled with GitHub's markdown stylesheet (fetched once from the
// github-markdown-css package and cached in .preview/). Local assets are shot
// as their final frame: headless Chrome does not advance SMIL inside <img>, so
// each card is staticized first, as scripts/shot.mjs does. Needs gh, the
// network, Chrome (tools.mjs) and puppeteer (tools.mjs).

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { requireChrome, requirePuppeteer } from './tools.mjs';
import { staticize } from './svglib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const readme = resolve(args.find((a) => !a.startsWith('--')) || join(ROOT, 'README.md'));
const out = resolve((args.find((a) => a.startsWith('--out=')) || '--out=.preview/page').slice(6));
const cacheDir = join(ROOT, '.preview', 'css');
mkdirSync(cacheDir, { recursive: true });
mkdirSync(dirname(out), { recursive: true });

async function css(theme) {
  const path = join(cacheDir, `github-markdown-${theme}.css`);
  if (!existsSync(path)) {
    const res = await fetch(`https://cdn.jsdelivr.net/npm/github-markdown-css/github-markdown-${theme}.css`);
    if (!res.ok) throw new Error(`github-markdown-css ${theme}: HTTP ${res.status}`);
    writeFileSync(path, await res.text());
  }
  return readFileSync(path, 'utf8');
}

const staticDir = `${out}-static`;
mkdirSync(staticDir, { recursive: true });
for (const f of readdirSync(join(ROOT, 'assets')).filter((n) => n.endsWith('.svg'))) {
  writeFileSync(join(staticDir, f), staticize(readFileSync(join(ROOT, 'assets', f), 'utf8')));
}
const rendered = execFileSync('gh', ['api', 'markdown', '--input', '-'], {
  input: JSON.stringify({ text: readFileSync(readme, 'utf8'), mode: 'markdown', context: 'anthonymerx/anthonymerx' }),
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
}).replace(/src="assets\/([a-z0-9-]+\.svg)"/g, (_, f) => `src="${pathToFileURL(join(staticDir, f)).href}"`);

const puppeteer = requirePuppeteer();
const browser = await puppeteer.launch({
  executablePath: requireChrome({ shell: true }), headless: 'shell', args: ['--allow-file-access-from-files'],
});
try {
  for (const theme of ['light', 'dark']) {
    const bg = theme === 'light' ? '#ffffff' : '#0d1117';
    const style = await css(theme);
    for (const width of [846, 390]) {
      const html = `<!doctype html><html><head><meta charset="utf-8"><base href="${pathToFileURL(`${ROOT}/`).href}">` +
        `<style>${style} body{margin:0;background:${bg}} .markdown-body{box-sizing:border-box;max-width:${width}px;margin:0 auto;padding:16px;background:${bg}}</style>` +
        `</head><body><article class="markdown-body">${rendered}</article></body></html>`;
      const file = `${out}-${theme}-${width}`;
      writeFileSync(`${file}.html`, html);
      const page = await browser.newPage();
      await page.setViewport({ width: width + 32, height: 900 });
      await page.goto(pathToFileURL(`${file}.html`).href, { waitUntil: 'networkidle0', timeout: 120_000 });
      await page.screenshot({ path: `${file}.png`, fullPage: true });
      await page.close();
      console.log(`${file}.png`);
    }
  }
} finally {
  await browser.close();
}

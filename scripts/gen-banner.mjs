// Renders the banner designs, assets/banner/<id>.svg, one per entry in
// scripts/banners.json: a painting (scripts/banner-art/<id>.jpg, committed;
// make-banner-art.mjs bakes it from a local master) under the real lettering,
// baked to vector paths like every other card. One design hangs at a time:
// the scheduled job copies the current hour's to banner.svg on the output
// branch (scripts/cron/run.mjs), and the README shows that file.
//
// The words, in order: the name in Cinzel, a short rule, "Founder & CEO,
// PRAVIEL", "AI/ML and software engineer". Each design names its face for the
// two small lines: EB Garamond, or Jost, a geometric sans in the Futura line
// the 1960s printed their future in. No entrance animation: the painting is
// the picture, and a fade over it reads as a slideshow.
//
// Earlier banners, all retired: a fresco panel, then family arms beside the
// name; then a dark ground with a sea chart and a coordinate eyebrow. Git
// history has them.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { layoutLine, round, font, fontTitle, loadFont, fontFile, escapeXml } from './svglib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'assets', 'banner');

const W = 1000;
const H = 340;
const NAME = 'ANTHONY MERCER';
const ROLE1 = 'Founder & CEO, PRAVIEL';
const ROLE2 = 'AI/ML and software engineer';

const TITLE = fontTitle();
const FACES = {
  serif: { face: font(), r1: 28, r2: 23, ls: 0.2 },
  sans: { face: loadFont(fontFile('Jost.ttf')), r1: 23, r2: 20, ls: 0.9 },
};

const missing = [];
function line(text, cx, y, size, ls, fill, fnt) {
  const l = layoutLine(text, size, { letterSpacing: ls, font: fnt });
  missing.push(...l.missing.map((m) => `${text}: ${m}`));
  return { width: l.width, svg: `<path fill="${fill}" transform="translate(${round(cx - l.width / 2)} ${round(y)})" d="${l.d}"/>` };
}

function render(d) {
  const f = FACES[d.face];
  if (!f) throw new Error(`${d.id}: unknown face ${JSON.stringify(d.face)}`);
  const jpeg = readFileSync(join(ROOT, 'scripts', 'banner-art', `${d.id}.jpg`)).toString('base64');

  // The name is fit to the design's quiet band; the two small lines must fit it as set.
  let size = 66;
  while (size > 30 && layoutLine(NAME, size, { letterSpacing: 3, font: TITLE }).width > d.maxW) size -= 1;
  const nameH = size * 0.7;
  const gap = 16;
  const block = nameH + gap + 2 + gap + f.r1 * 0.72 + 12 + f.r2 * 0.72;
  const nameY = d.cy - block / 2 + nameH;
  const ruleY = nameY + gap;
  const r1Y = ruleY + gap + f.r1 * 0.72;
  const r2Y = r1Y + 12 + f.r2 * 0.72;
  const name = line(NAME, d.cx, nameY, size, 3, d.colors.name, TITLE);
  const r1 = line(ROLE1, d.cx, r1Y, f.r1, f.ls, d.colors.role1, f.face);
  const r2 = line(ROLE2, d.cx, r2Y, f.r2, f.ls, d.colors.role2, f.face);
  for (const [label, l] of [['name', name], ['role1', r1], ['role2', r2]]) {
    if (l.width > d.maxW + 1) throw new Error(`${d.id}: ${label} is ${round(l.width)}px, over ${d.maxW}`);
  }
  const ruleW = round(name.width * 0.32);
  const aria = escapeXml(`Anthony Mercer, Founder and CEO of PRAVIEL, AI/ML and software engineer, over ${d.alt}.`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}">
  <defs><clipPath id="frame"><rect width="${W}" height="${H}" rx="18"/></clipPath></defs>
  <image clip-path="url(#frame)" width="${W}" height="${H}" preserveAspectRatio="none" href="data:image/jpeg;base64,${jpeg}"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="17.5" fill="none" stroke="${d.colors.frame}" stroke-width="1"/>
  ${name.svg}
  <line x1="${round(d.cx - ruleW / 2)}" y1="${round(ruleY)}" x2="${round(d.cx + ruleW / 2)}" y2="${round(ruleY)}" stroke="${d.colors.rule}" stroke-width="1.6" stroke-linecap="round"/>
  ${r1.svg}
  ${r2.svg}
</svg>
`;
}

const designs = JSON.parse(readFileSync(join(ROOT, 'scripts', 'banners.json'), 'utf8'));
mkdirSync(OUT, { recursive: true });
for (const d of designs) {
  const svg = render(d);
  writeFileSync(join(OUT, `${d.id}.svg`), svg, 'utf8');
  console.log(`banner/${d.id}.svg written (${svg.length} bytes)`);
}
if (missing.length) {
  console.warn('MISSING GLYPHS:', JSON.stringify(missing));
  process.exitCode = 1;
} else console.log('All glyphs resolved (no .notdef).');

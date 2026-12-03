// Composite banner candidates: a raster picture under the real lettering.
//
//   node scripts/banner-candidates.mjs SPEC.json OUTDIR
//
// SPEC is a JSON array of candidates: { id, src, cropX (0..1, where the
// 2.94:1 window sits across the source), cx, cy, maxW, colors: { name,
// role1, role2, rule, frame } }. Each candidate is written twice, once with
// the body serif under the name and once with the geometric sans, as
// OUTDIR/<id>-serif.svg and OUTDIR/<id>-sans.svg. The picture is cropped to
// 2000 x 680 and embedded as JPEG; every word is baked to vector paths, as in
// gen-banner.mjs. Candidates only: nothing here touches assets/.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { layoutLine, round, font, fontTitle, loadFont, fontFile } from './svglib.mjs';
import { requireSharp } from './tools.mjs';

const [specPath, outDir] = process.argv.slice(2);
if (!specPath || !outDir) {
  console.error('usage: node scripts/banner-candidates.mjs SPEC.json OUTDIR');
  process.exit(1);
}
const spec = JSON.parse(readFileSync(specPath, 'utf8'));
mkdirSync(outDir, { recursive: true });
const sharp = requireSharp();

const W = 1000;
const H = 340;
const PX_W = 2000;
const PX_H = 680;
const MAX_BYTES = 350 * 1024;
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

async function picture(src, cropX) {
  const meta = await sharp(src).metadata();
  const cropW = Math.min(meta.width, Math.round((meta.height * W) / H));
  const left = Math.round((meta.width - cropW) * cropX);
  let quality = 82;
  for (;;) {
    const buf = await sharp(src)
      .extract({ left, top: 0, width: cropW, height: meta.height })
      .resize(PX_W, PX_H)
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (buf.length <= MAX_BYTES || quality <= 50) return { buf, quality };
    quality -= 4;
  }
}

for (const c of spec) {
  const { buf, quality } = await picture(resolve(c.src), c.cropX ?? 0.5);
  const b64 = buf.toString('base64');
  for (const [variant, f] of Object.entries(FACES)) {
    let size = c.nameMax ?? 66;
    while (size > 30 && layoutLine(NAME, size, { letterSpacing: 3, font: TITLE }).width > c.maxW) size -= 1;
    const nameH = size * 0.7;
    const gap = 16;
    const block = nameH + gap + 2 + gap + f.r1 * 0.72 + 12 + f.r2 * 0.72;
    const top = c.cy - block / 2;
    const nameY = top + nameH;
    const ruleY = nameY + gap;
    const r1Y = ruleY + gap + f.r1 * 0.72;
    const r2Y = r1Y + 12 + f.r2 * 0.72;
    const name = line(NAME, c.cx, nameY, size, 3, c.colors.name, TITLE);
    const r1 = line(ROLE1, c.cx, r1Y, f.r1, f.ls, c.colors.role1, f.face);
    const r2 = line(ROLE2, c.cx, r2Y, f.r2, f.ls, c.colors.role2, f.face);
    for (const [label, l] of [['name', name], ['role1', r1], ['role2', r2]]) {
      if (l.width > c.maxW + 1) throw new Error(`${c.id} ${variant}: ${label} is ${round(l.width)}px, over ${c.maxW}`);
    }
    const ruleW = round(name.width * 0.32);
    const aria = 'Anthony Mercer, Founder and CEO of PRAVIEL, AI/ML and software engineer.';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${aria}">
  <defs><clipPath id="frame"><rect width="${W}" height="${H}" rx="18"/></clipPath></defs>
  <image clip-path="url(#frame)" width="${W}" height="${H}" preserveAspectRatio="none" href="data:image/jpeg;base64,${b64}"/>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="17.5" fill="none" stroke="${c.colors.frame}" stroke-width="1"/>
  ${name.svg}
  <line x1="${round(c.cx - ruleW / 2)}" y1="${round(ruleY)}" x2="${round(c.cx + ruleW / 2)}" y2="${round(ruleY)}" stroke="${c.colors.rule}" stroke-width="1.6" stroke-linecap="round"/>
  ${r1.svg}
  ${r2.svg}
</svg>`;
    const out = join(outDir, `${c.id}-${variant}.svg`);
    writeFileSync(out, svg, 'utf8');
    console.log(`${out}: name ${size}px, jpeg ${Math.round(buf.length / 1024)} KB at q${quality}`);
  }
}
if (missing.length) {
  console.warn('MISSING GLYPHS:', JSON.stringify(missing));
  process.exitCode = 1;
} else console.log('All glyphs resolved (no .notdef).');

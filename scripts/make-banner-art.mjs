// Bakes each banner design's painting, scripts/banner-art/<id>.jpg, from its
// local master (assets/more_images/banner/, gitignored like the other masters).
// On demand only, NOT in gen:all: it needs sharp, and gen-banner reads the
// committed JPEGs, so the daily job never does.
//
//   node scripts/make-banner-art.mjs [id ...]
//
// Each master is cropped to the banner's 2.94:1 (its cropX, 0..1, says where
// the window sits across the source), scaled to 2000 x 680 and encoded as
// JPEG, stepping the quality down from 82 until it is at most 350 KB.

import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { requireSharp } from './tools.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PX_W = 2000;
const PX_H = 680;
const MAX_BYTES = 350 * 1024;

const only = process.argv.slice(2);
const designs = JSON.parse(readFileSync(join(ROOT, 'scripts', 'banners.json'), 'utf8'))
  .filter((d) => !only.length || only.includes(d.id));
const sharp = requireSharp();

for (const d of designs) {
  const src = join(ROOT, 'assets', 'more_images', 'banner', d.master);
  const meta = await sharp(src).metadata();
  const cropW = Math.min(meta.width, Math.round((meta.height * PX_W) / PX_H));
  const left = Math.round((meta.width - cropW) * (d.cropX ?? 0.5));
  let quality = 82;
  let buf;
  for (;;) {
    buf = await sharp(src)
      .extract({ left, top: 0, width: cropW, height: meta.height })
      .resize(PX_W, PX_H)
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (buf.length <= MAX_BYTES || quality <= 50) break;
    quality -= 4;
  }
  writeFileSync(join(ROOT, 'scripts', 'banner-art', `${d.id}.jpg`), buf);
  console.log(`banner-art/${d.id}.jpg: ${Math.round(buf.length / 1024)} KB at q${quality}`);
}

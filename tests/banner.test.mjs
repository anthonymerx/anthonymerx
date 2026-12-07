import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { designForHour, HOUR_MS } from '../scripts/cron/rotation.mjs';

const designs = JSON.parse(readFileSync(new URL('../scripts/banners.json', import.meta.url), 'utf8'));
const ids = designs.map((d) => d.id);

test('each design hangs for one whole UTC hour, then the next in order', () => {
  const start = Date.UTC(2026, 11, 7, 5, 0, 0);
  const first = designForHour(ids, new Date(start));
  assert.equal(designForHour(ids, new Date(start + HOUR_MS - 1)), first);
  const seen = [];
  for (let h = 0; h < ids.length; h++) seen.push(designForHour(ids, new Date(start + h * HOUR_MS)));
  assert.deepEqual([...seen].sort(), [...ids].sort());
  const at = ids.indexOf(first);
  assert.equal(seen[1], ids[(at + 1) % ids.length]);
});

test('rotation refuses an empty list rather than hanging nothing', () => {
  assert.throws(() => designForHour([], new Date()), /no banner designs/);
});

test('every design names its face, its art and its words', () => {
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length > 0);
  for (const d of designs) {
    assert.match(d.id, /^[A-Z]-[a-z-]+$/, d.id);
    assert.ok(['serif', 'sans'].includes(d.face), d.id);
    const art = new URL(`../scripts/banner-art/${d.id}.jpg`, import.meta.url);
    assert.ok(existsSync(new URL(`../assets/banner/${d.id}.svg`, import.meta.url)), `${d.id}: no banner`);
    assert.ok(existsSync(art), `${d.id}: no art`);
    assert.ok(statSync(art).size <= 350 * 1024, `${d.id}: art over 350 KB`);
    assert.ok(d.alt && !/[\u2013\u2014]/u.test(d.alt), `${d.id}: alt missing or dashed`);
  }
});

// Which banner design hangs in a given hour. Pure, so the daemon, the job and
// the tests agree on it. The designs and their order are scripts/banners.json's,
// which the job reads from main at run time, so adding a design needs no
// redeploy. The count is whole UTC hours since the epoch: five designs and a
// 24-hour day share no factor, so each one visits every hour of the day in turn.

export const HOUR_MS = 3_600_000;

export function designForHour(ids, date = new Date()) {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('no banner designs to rotate');
  const hour = Math.floor(date.getTime() / HOUR_MS);
  return ids[((hour % ids.length) + ids.length) % ids.length];
}

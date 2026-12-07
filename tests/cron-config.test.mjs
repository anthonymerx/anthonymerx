import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { readSchedule, nextTick, ABANDON_GRACE_MS } from '../scripts/cron/config.mjs';

test('defaults preserve the daily schedule and retry policy', () => {
  assert.deepEqual(readSchedule({}), {
    at: '06:17', hour: 6, minute: 17, jobTimeoutMs: 900_000, retryMs: 600_000,
    bannerHourly: true, bannerTimeoutMs: 300_000,
  });
});

test('the banner ticks every hour at the daily minute; the daily hour runs the full job', () => {
  const schedule = readSchedule({});
  const at = (h, m, s = 0) => new Date(Date.UTC(2026, 11, 7, h, m, s));
  assert.deepEqual(nextTick(schedule, at(4, 16)), { at: at(4, 17), task: 'banner' });
  assert.deepEqual(nextTick(schedule, at(4, 17)), { at: at(5, 17), task: 'banner' });
  assert.deepEqual(nextTick(schedule, at(5, 30)), { at: at(6, 17), task: 'daily' });
  assert.deepEqual(nextTick(schedule, at(23, 40)), { at: new Date(Date.UTC(2026, 11, 8, 0, 17)), task: 'banner' });
});

test('PROFILE_BANNER_HOURLY=0 restores the once-a-day schedule', () => {
  const schedule = readSchedule({ PROFILE_BANNER_HOURLY: '0' });
  assert.equal(schedule.bannerHourly, false);
  const at = (d, h, m) => new Date(Date.UTC(2026, 11, d, h, m));
  assert.deepEqual(nextTick(schedule, at(7, 4, 16)), { at: at(7, 6, 17), task: 'daily' });
  assert.deepEqual(nextTick(schedule, at(7, 6, 17)), { at: at(8, 6, 17), task: 'daily' });
});

test('rejects a banner switch that is neither 0 nor 1, and a bad banner timeout', () => {
  for (const value of ['yes', 'true', '2', ' ']) {
    assert.throws(() => readSchedule({ PROFILE_BANNER_HOURLY: value }), /PROFILE_BANNER_HOURLY/, value);
  }
  assert.throws(() => readSchedule({ PROFILE_BANNER_TIMEOUT_MS: '0' }), /PROFILE_BANNER_TIMEOUT_MS/);
});

test('accepts both ends of the UTC day', () => {
  for (const at of ['00:00', '23:59']) {
    const schedule = readSchedule({ PROFILE_RUN_AT: at });
    assert.equal(schedule.at, at);
    assert.deepEqual([schedule.hour, schedule.minute], at.split(':').map(Number));
  }
});

test('rejects negative, incomplete, extra-field and noncanonical times', () => {
  for (const at of ['-1:30', '06:-1', '24:00', '12:60', '6:17', '06:', ':17',
    '06:17:42', '06:17 ', ' 06:17', 'NaN:17', '06:1.5']) {
    assert.throws(() => readSchedule({ PROFILE_RUN_AT: at }), /PROFILE_RUN_AT/, at);
  }
});

test('rejects timer values that Node would coerce or overflow', () => {
  for (const name of ['PROFILE_JOB_TIMEOUT_MS', 'PROFILE_RETRY_MS']) {
    for (const value of ['-1', 'NaN', 'Infinity', '1.5', '1e3', ' ', '2147483648']) {
      assert.throws(() => readSchedule({ [name]: value }), new RegExp(name), `${name}=${value}`);
    }
  }
  assert.throws(() => readSchedule({ PROFILE_JOB_TIMEOUT_MS: '0' }), /PROFILE_JOB_TIMEOUT_MS/);
  assert.throws(() => readSchedule({ PROFILE_JOB_TIMEOUT_MS: '2147483647' }), /PROFILE_JOB_TIMEOUT_MS/);
});

test('accounts for watchdog grace and permits an immediate local retry', () => {
  const max = 2 ** 31 - 1 - ABANDON_GRACE_MS;
  const schedule = readSchedule({ PROFILE_JOB_TIMEOUT_MS: String(max), PROFILE_RETRY_MS: '0' });
  assert.equal(schedule.jobTimeoutMs, max);
  assert.equal(schedule.retryMs, 0);
  assert.equal(readSchedule({ PROFILE_RETRY_MS: '2147483647' }).retryMs, 2147483647);
});

test('daemon rejects invalid configuration before starting any job', () => {
  const daemon = fileURLToPath(new URL('../scripts/cron/daemon.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [daemon], {
    encoding: 'utf8', timeout: 5000,
    env: { ...process.env, PROFILE_RUN_AT: '-1:30', RUN_ON_BOOT: '1', GH_TOKEN: '', GITHUB_TOKEN: '' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /PROFILE_RUN_AT/);
  assert.doesNotMatch(result.stdout, /starting the daily job/);
});

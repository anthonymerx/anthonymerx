// Long-running wrapper that schedules scripts/cron/run.mjs itself.
//
// WHY NOT RAILWAY'S CRON. The service was configured as a Railway cron job
// first, and its scheduler proved unreliable here on 2026-08-21: with a */5
// schedule and a next-run time that visibly advanced, three consecutive ticks
// produced no container, no log line and no error. Only `railway service
// restart` ever executed it. Setting cronSchedule through the API (railway.json
// alone does not reach the service instance) and re-arming it after the deploy
// both failed to bring the ticks back.
//
// So this process owns the clock instead. It sleeps until the next PROFILE_RUN_AT
// (UTC), spawns the job as a child so a crash cannot take the scheduler down
// with it, and repeats. The trade is an always-on container instead of a
// per-tick one: an idle node process, tens of megabytes, well under a dollar a
// month of Railway credit, in exchange for a schedule that is auditable in the
// logs and does not depend on a black box.
//
//   PROFILE_RUN_AT   "HH:MM" UTC, default 06:17 (the slot sententia.yml used)
//   RUN_ON_BOOT      "0" to skip the run at startup; on by default, and safe,
//                    because the job commits nothing when nothing changed
//   PROFILE_JOB_TIMEOUT_MS  watchdog per attempt, default 15 minutes
//   PROFILE_RETRY_MS        wait before the single retry, default 10 minutes
//   PROFILE_BANNER_HOURLY   "0" to hang the banner only with the daily job;
//                           by default it changes every hour, at the daily
//                           job's minute (run.mjs with PROFILE_TASK=banner)
//   PROFILE_BANNER_TIMEOUT_MS  watchdog for that hourly run, default 5 minutes
//
// The hourly run writes one file to the output branch and is tried once: a
// missed hour leaves the previous design up, and the next hour fixes it.
// Times must use two-digit HH:MM. Durations must be whole milliseconds within
// Node's timer range (including watchdog grace); invalid values fail on boot.

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readSchedule, nextTick, KILL_GRACE_MS, ABANDON_GRACE_MS } from './config.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const JOB = join(HERE, 'run.mjs');
let schedule;
try {
  schedule = readSchedule();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const {
  at: AT, minute: MM, jobTimeoutMs: JOB_TIMEOUT_MS, retryMs: RETRY_MS,
  bannerHourly: BANNER_HOURLY, bannerTimeoutMs: BANNER_TIMEOUT_MS,
} = schedule;

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (...a) => console.log(`[${stamp()}]`, ...a);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Run the job once. ALWAYS settles, which is the whole point of the watchdog:
 * this promise is awaited before the next run is scheduled, so anything that
 * can hang it stops the daily job forever, with no crash for Railway to
 * restart and nothing in the logs to notice. run.mjs shells out to git and npm
 * and talks to the GitHub API, so a stalled clone or a hung socket is a real
 * possibility however many timeouts those calls carry.
 */
function runJob(task = 'daily', timeoutMs = JOB_TIMEOUT_MS) {
  return new Promise((resolve) => {
    log(`starting the ${task} job`);
    const child = spawn(process.execPath, [JOB], { stdio: 'inherit', env: { ...process.env, PROFILE_TASK: task } });
    const timers = [];
    let settled = false;

    const finish = (code, note) => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      log(note);
      resolve(code);
    };

    timers.push(
      setTimeout(() => {
        log(`job still running after ${(timeoutMs / 60_000).toFixed(0)} minutes, terminating it`);
        child.kill('SIGTERM');
      }, timeoutMs),
      setTimeout(() => child.kill('SIGKILL'), timeoutMs + KILL_GRACE_MS),
      // Last resort. If even SIGKILL leaves us without an exit event, give up
      // on the child rather than on every future run.
      setTimeout(() => finish(1, 'job abandoned: it did not exit after SIGKILL'), timeoutMs + ABANDON_GRACE_MS),
    );

    child.on('exit', (code, signal) =>
      finish(signal ? 1 : (code ?? 1), signal ? `job killed by ${signal}` : `job exited ${code}`),
    );
    child.on('error', (err) => finish(1, `job could not start: ${err.message}`));
  });
}

/**
 * One retry, because a network blip at 06:17 should not cost the day its quote
 * card. Two failures in a row is a real problem and waits for tomorrow: a
 * tighter loop would just hammer GitHub.
 */
async function runWithRetry() {
  if ((await runJob()) === 0) return 0;
  log(`retrying once in ${(RETRY_MS / 60_000).toFixed(0)} minutes`);
  await sleep(RETRY_MS);
  const code = await runJob();
  if (code !== 0) log('JOB FAILED TWICE. The profile is stale until the next scheduled run.');
  return code;
}

log(`scheduler up, daily at ${AT} UTC${BANNER_HOURLY ? `, banner every hour at :${String(MM).padStart(2, '0')}` : ''}`);
if (process.env.RUN_ON_BOOT !== '0') await runWithRetry();

for (;;) {
  const { at, task } = nextTick(schedule);
  const ms = Math.max(0, at - new Date());
  log(`next run ${at.toISOString()}, ${task} (in ${(ms / 3600000).toFixed(2)}h)`);
  await sleep(ms);
  if (task === 'daily') await runWithRetry();
  else if ((await runJob('banner', BANNER_TIMEOUT_MS)) !== 0) log('banner job failed; the next hour tries again');
  // Guard against a run that finishes inside the same minute it started, which
  // would otherwise recompute to a delay of ~0 and fire again immediately.
  await sleep(61_000);
}

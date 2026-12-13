// Bounded smoke runs: agents log in, then exit within SMOKE_MAX_SECONDS so verification stays cheap.
export const SMOKE_MAX_SECONDS = 60;
export const SMOKE_DEFAULT_SECONDS = 30;
const FAILSAFE_GRACE_SECONDS = 15;
const FORCE_EXIT_SECONDS = 15;

/** Seconds a smoke run keeps agents alive after login: 0 (off) or 1..SMOKE_MAX_SECONDS. */
export function clampSmokeSeconds(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(Math.ceil(n), SMOKE_MAX_SECONDS);
}

/** Agent side: exit the process `seconds` after login (once, even if login fires again). */
export function startSmokeTimer(seconds, { exit = (code) => process.exit(code), log = console.log, schedule = setTimeout } = {}) {
    const limit = clampSmokeSeconds(seconds);
    if (!limit) return null;
    log(`[smoke] exiting ${limit}s after login`);
    const timer = schedule(() => { log('[smoke] time is up, exiting'); exit(0); }, limit * 1000);
    timer.unref?.();
    return timer;
}

/** Main-process side: exit when every agent has stopped, or at a hard deadline if one never logs in. */
export function armSmokeWatchdog(settings, { allStopped, onDeadline, exit = (code) => process.exit(code), schedule = setTimeout, repeat = setInterval } = {}) {
    const limit = clampSmokeSeconds(settings.smoke_test_seconds);
    if (!limit) return null;
    const deadline = schedule(() => {
        console.error('[smoke] deadline passed, exiting');
        // A graceful handler (life mode: write the summary) goes first; exit is forced after a grace period.
        if (onDeadline) { try { void Promise.resolve(onDeadline()).catch(() => {}); } catch { /* forced exit below */ } schedule(() => exit(2), FORCE_EXIT_SECONDS * 1000); }
        else exit(2);
    },
        ((Number(settings.spawn_timeout) || 30) + limit + FAILSAFE_GRACE_SECONDS) * 1000);
    const poll = repeat(() => { if (allStopped?.()) { console.log('[smoke] all agents stopped, exiting'); exit(0); } }, 1000);
    deadline.unref?.();
    poll.unref?.();
    return { deadline, poll };
}

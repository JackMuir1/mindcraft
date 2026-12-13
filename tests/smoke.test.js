import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { clampSmokeSeconds, startSmokeTimer, armSmokeWatchdog, SMOKE_MAX_SECONDS } from '../src/utils/smoke.js';
import { checkCommand } from '../.claude/hooks/guard_main_run.mjs';

test('clampSmokeSeconds caps at 60 and treats junk as off', () => {
    assert.equal(clampSmokeSeconds(30), 30);
    assert.equal(clampSmokeSeconds(600), SMOKE_MAX_SECONDS);
    assert.equal(clampSmokeSeconds(0.2), 1);
    for (const bad of [0, -5, NaN, undefined, null, 'abc']) assert.equal(clampSmokeSeconds(bad), 0);
});

test('startSmokeTimer schedules a single exit within the cap', () => {
    const calls = [];
    const schedule = (fn, ms) => { calls.push({ fn, ms }); return {}; };
    let code = null;
    assert.equal(startSmokeTimer(0, { schedule, log() {} }), null);
    startSmokeTimer(9999, { schedule, log() {}, exit: c => { code = c; } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].ms, 60000);
    calls[0].fn();
    assert.equal(code, 0);
});

test('armSmokeWatchdog sets a deadline and exits once all agents stopped', () => {
    const timers = [];
    const schedule = (fn, ms) => { timers.push({ fn, ms }); return {}; };
    const repeat = (fn) => { timers.push({ fn, poll: true }); return {}; };
    const codes = [];
    let stopped = false;
    assert.equal(armSmokeWatchdog({ smoke_test_seconds: 0 }, { schedule, repeat }), null);
    armSmokeWatchdog({ smoke_test_seconds: 30, spawn_timeout: 30 }, { schedule, repeat, allStopped: () => stopped, exit: c => codes.push(c) });
    assert.equal(timers[0].ms, 75000);
    timers[1].fn();
    assert.deepEqual(codes, []);
    stopped = true;
    timers[1].fn();
    assert.deepEqual(codes, [0]);
    timers[0].fn();
    assert.deepEqual(codes, [0, 2]);
});

test('hook blocks unbounded launches and allows bounded or unrelated commands', () => {
    for (const cmd of ['node main.js', 'node ./main.js --profiles ./a.json', 'node main.js --life', 'npm start', 'npm run start',
        'cd x && node main.js', String.raw`node .\main.js`, 'node main.js --no-smoke', 'node main.js --smoke=false',
        'echo "run `node main.js --life` now"', 'echo $(node main.js)', 'bash -c "node main.js"']) {
        assert.ok(checkCommand(cmd), `should block: ${cmd}`);
    }
    for (const cmd of ['node main.js --smoke', 'node main.js --life --smoke --smoke_seconds 20', 'npm start -- --smoke',
        'npm test', 'node --test tests/smoke.test.js', 'git status', 'node scripts/main.jsx', 'npx eslint main.js']) {
        assert.equal(checkCommand(cmd), null, `should allow: ${cmd}`);
    }
});

test('hook script exits 2 for a blocked command and 0 otherwise', () => {
    const run = (command) => spawnSync(process.execPath, ['.claude/hooks/guard_main_run.mjs'],
        { input: JSON.stringify({ tool_input: { command } }), encoding: 'utf8' });
    assert.equal(run('node main.js').status, 2);
    assert.equal(run('node main.js --smoke').status, 0);
});

test('armSmokeWatchdog runs a graceful deadline handler first, then forces exit', () => {
    const timers = [];
    const schedule = (fn, ms) => { timers.push({ fn, ms }); return {}; };
    const codes = [];
    let graceful = 0;
    armSmokeWatchdog({ smoke_test_seconds: 30, spawn_timeout: 30 }, { schedule, repeat: () => ({}), onDeadline: () => { graceful++; }, exit: c => codes.push(c) });
    timers[0].fn();
    assert.equal(graceful, 1);
    assert.deepEqual(codes, []);
    assert.equal(timers[1].ms, 15000);
    timers[1].fn();
    assert.deepEqual(codes, [2]);
});

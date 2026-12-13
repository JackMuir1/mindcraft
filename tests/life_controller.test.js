import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LifeController } from '../src/life/controller.js';
import { createRng } from '../src/life/rules.js';

const PROFILES = { 'adam.json': { name: 'Adam', model: 'm' }, 'eve.json': { name: 'Eve', model: 'm' }, 'template.json': { name: '', model: 'm' } };

// A controller wired to fakes: no processes, sockets, timers or network.
function setup(t, settings = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), 'life-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const clock = { t: Date.UTC(2026, 11, 12, 12) };
    const calls = { created: [], destroyed: [], unregistered: [], commands: [], notes: [], broadcasts: 0, exit: null };
    const timeouts = [];
    const logger = { log() {}, warn: (...a) => calls.warnings?.push(a.join(' ')), error() {} };
    calls.warnings = [];
    const controller = new LifeController({ life_profiles: ['adam.json', 'eve.json'], life_child_template: 'template.json', life_seed: 1, ...settings }, {
        botsDir: dir, fs, logger, now: () => clock.t, rng: createRng(1), run_id: 'run1',
        readProfile: file => structuredClone(PROFILES[file]),
        createAgent: (s, options) => { calls.created.push({ settings: s, options }); return Promise.resolve({ success: true }); },
        destroyAgent: name => calls.destroyed.push(name),
        unregisterAgent: name => calls.unregistered.push(name),
        emitToAgent: (name, event, payload) => calls.notes.push({ name, event, text: payload.text }),
        requestFromAgent: (name, event, payload) => { calls.commands.push({ name, kind: payload.kind, commands: payload.commands }); return Promise.resolve({ ok: true }); },
        broadcast: () => { calls.broadcasts++; },
        setInterval: () => 1, clearInterval: () => {},
        setTimeout: (fn, ms) => { timeouts.push({ fn, at: clock.t + ms }); return timeouts.length; },
        clearTimeout: id => { if (timeouts[id - 1]) timeouts[id - 1].cancelled = true; },
        exit: code => { calls.exit = code; },
    });
    const runTimers = () => {
        for (const timer of timeouts) if (!timer.done && !timer.cancelled && timer.at <= clock.t) { timer.done = true; timer.fn(); }
    };
    const advance = async seconds => { clock.t += seconds * 1000; runTimers(); await controller.tick(); runTimers(); };
    const events = () => readFileSync(path.join(dir, '_life', 'run1', 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    return { controller, calls, clock, advance, events, dir, runTimers };
}

async function startAndSpawn(ctx) {
    await ctx.controller.start();
    for (const name of ['Adam', 'Eve']) await ctx.controller.handleReport(name, { type: 'spawned', difficulty: 'normal', position: { x: name === 'Adam' ? 0 : 10, y: 64, z: 0 } });
}

test('start spawns the founders with no restart, no memory, no init message and a max-age estimate', async t => {
    const ctx = setup(t);
    await ctx.controller.start();
    assert.deepEqual(ctx.calls.created.map(c => c.settings.profile.name), ['Adam', 'Eve']);
    for (const { settings, options } of ctx.calls.created) {
        assert.equal(options.restart, 'never');
        assert.equal(typeof options.onExit, 'function');
        assert.equal(settings.load_memory, false);
        assert.equal(settings.init_message, '');
        assert.equal(settings.base_profile, 'survival');
        assert.equal(settings.life_birth.max_age_estimate % 10, 0);
        assert.equal('max_age' in settings.life_birth, false);
    }
    assert.equal(ctx.events()[0].type, 'run_start');
    assert.equal(ctx.events()[0].seed, 1);
});

test('a spawned agent is tagged, gets its timer and start food through its own bot', async t => {
    const ctx = setup(t, { life_starvation_seconds: 45 });
    await startAndSpawn(ctx);
    const init = ctx.calls.commands.find(c => c.name === 'Adam' && c.kind === 'init').commands;
    assert.deepEqual(init, ['/gamemode survival Adam', '/clear Adam', '/effect clear Adam', '/scoreboard players set #window life_cfg 900',
        '/tag Adam add life_agent', '/execute as Adam run function life_test:init_agent', '/give Adam bread 5']);
    assert.equal(ctx.controller.world.get('Adam').status, 'alive');
    assert.ok(ctx.events().some(e => e.type === 'birth' && e.name === 'Adam'));
});

test('a Peaceful world is warned about at startup', async t => {
    const ctx = setup(t);
    await ctx.controller.start();
    await ctx.controller.handleReport('Adam', { type: 'spawned', difficulty: 'peaceful' });
    assert.ok(ctx.calls.warnings.some(w => /Peaceful/.test(w)));
    assert.ok(ctx.events().some(e => e.type === 'warning' && e.id === 'peaceful'));
});

test('max age: the agent is killed in game, then its process is destroyed', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    const adam = ctx.controller.world.get('Adam');
    adam.max_age = 50;
    ctx.controller.world.get('Eve').max_age = 500;
    await ctx.advance(49);
    assert.equal(ctx.calls.commands.filter(c => c.kind === 'kill').length, 0);
    await ctx.advance(2);
    assert.deepEqual(ctx.calls.commands.find(c => c.kind === 'kill'), { name: 'Adam', kind: 'kill', commands: ['/kill Adam'] });
    // The game reports the death; the controller keeps the max-age cause.
    await ctx.controller.handleReport('Adam', { type: 'death', cause: 'in_game', message: 'Adam was killed' });
    assert.equal(adam.cause, 'max_age');
    await ctx.advance(3);
    assert.deepEqual(ctx.calls.destroyed, ['Adam']);
    const death = ctx.events().find(e => e.type === 'death');
    assert.equal(death.cause, 'max_age');
    assert.ok(ctx.calls.notes.some(n => n.name === 'Eve' && n.text === 'Adam has died (old age). Population: 1.'));
});

test('max age without a death report still records the death', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    ctx.controller.world.get('Adam').max_age = 10;
    ctx.controller.world.get('Eve').max_age = 500;
    await ctx.advance(11);
    await ctx.advance(6);
    assert.equal(ctx.controller.world.get('Adam').status, 'dead');
    assert.equal(ctx.controller.world.get('Adam').cause, 'max_age');
});

test('starvation and meal reports come from the agent process', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    await ctx.controller.handleReport('Adam', { type: 'timer', seconds_left: 12, position: { x: 1, y: 64, z: 2 } });
    assert.equal(ctx.controller.state().agents.find(a => a.name === 'Adam').starvation_left, 12);
    await ctx.controller.handleReport('Adam', { type: 'meal', seconds_left: 90 });
    assert.equal(ctx.controller.state().agents.find(a => a.name === 'Adam').starvation_left, 90);
    await ctx.controller.handleReport('Adam', { type: 'death', cause: 'starvation', message: 'Adam starved to death' });
    const ev = ctx.events();
    assert.ok(ev.some(e => e.type === 'meal' && e.name === 'Adam'));
    assert.equal(ev.find(e => e.type === 'death').cause, 'starvation');
    const note = ctx.calls.notes.find(n => n.name === 'Eve' && /Adam has died/.test(n.text));
    assert.equal(note.text, 'Adam has died (starvation). Population: 1.');
});

test('a completed handshake spawns the child from the template at the parents\' midpoint and announces it', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    await ctx.advance(31);
    const p = await ctx.controller.handleRequest('Adam', { type: 'propose', partner: 'Eve', child: 'Cain' });
    assert.equal(p.status, 'ok');
    assert.equal('notify' in p, false);
    assert.ok(ctx.calls.notes.some(n => n.name === 'Eve' && /!acceptReproduction\("Adam", "Cain"\)/.test(n.text)));
    await ctx.controller.handleRequest('Eve', { type: 'accept', partner: 'Adam', child: 'Cain' });
    const c = await ctx.controller.handleRequest('Adam', { type: 'confirm', partner: 'Eve', child: 'Cain' });
    assert.equal(c.status, 'ok');
    const child = ctx.calls.created.at(-1).settings;
    assert.equal(child.profile.name, 'Cain');
    assert.equal(child.profile.model, 'm');
    assert.deepEqual(child.life_birth.parents, ['Adam', 'Eve']);
    assert.equal(child.life_birth.generation, 1);
    await ctx.controller.handleReport('Cain', { type: 'spawned', difficulty: 'normal' });
    const init = ctx.calls.commands.find(x => x.name === 'Cain').commands;
    assert.ok(init.includes('/tp Cain 5.0 64.0 0.0'));
    assert.ok(init.includes('/spreadplayers 5.0 0.0 0 1 under 65 false Cain'));
    const born = ctx.calls.notes.filter(n => n.text === 'Cain was born to Adam and Eve. Population: 3.').map(n => n.name).sort();
    assert.deepEqual(born, ['Adam', 'Eve']);
    assert.ok(ctx.events().some(e => e.type === 'reproduction' && e.child === 'Cain'));
});

test('a process exit while alive counts as a crash death and the agent is unregistered and archived', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    mkdirSync(path.join(ctx.dir, 'Adam'), { recursive: true });
    writeFileSync(path.join(ctx.dir, 'Adam', 'memory.json'), '{}');
    ctx.calls.created[0].options.onExit(1, null);
    assert.equal(ctx.controller.world.get('Adam').cause, 'crash');
    assert.deepEqual(ctx.calls.unregistered, ['Adam']);
    ctx.clock.t += 1000; ctx.runTimers();
    assert.ok(existsSync(path.join(ctx.dir, '_life', 'run1', 'agents', 'Adam', 'memory.json')));
    assert.ok(!existsSync(path.join(ctx.dir, 'Adam')));
});

test('a stale bots folder is moved aside so the agent starts empty', async t => {
    const ctx = setup(t);
    mkdirSync(path.join(ctx.dir, 'Eve'), { recursive: true });
    writeFileSync(path.join(ctx.dir, 'Eve', 'memory.json'), '{"old":true}');
    await ctx.controller.start();
    assert.ok(!existsSync(path.join(ctx.dir, 'Eve')));
    assert.ok(existsSync(path.join(ctx.dir, '_life', 'run1', 'preexisting', 'Eve', 'memory.json')));
});

test('the run ends when the population reaches 0: summary written, MindServer exits', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    await ctx.controller.handleReport('Adam', { type: 'death', cause: 'starvation' });
    await ctx.controller.handleReport('Eve', { type: 'death', cause: 'in_game', message: 'Eve fell from a high place' });
    await ctx.advance(1);
    const end = ctx.events().find(e => e.type === 'run_end');
    assert.equal(end.reason, 'population_zero');
    const summary = JSON.parse(readFileSync(path.join(ctx.dir, '_life', 'run1', 'summary.json'), 'utf8'));
    assert.equal(summary.end_reason, 'population_zero');
    assert.deepEqual(summary.causes, { starvation: 1, in_game: 1 });
    assert.equal(summary.seed, 1);
    // The processes never report an exit here, so the controller waits its full exit window.
    await ctx.advance(10);
    await new Promise(resolve => setImmediate(resolve));
    ctx.clock.t += 1000; ctx.runTimers();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.calls.exit, 0);
    assert.equal((await ctx.controller.handleRequest('Adam', { type: 'status' })).status, 'blocked');
});

test('the run ends at the max run time and stops the living agents', async t => {
    const ctx = setup(t, { life_run_max_seconds: 60, life_max_age_range: [500, 600], life_exit_on_end: false });
    await startAndSpawn(ctx);
    await ctx.advance(61);
    assert.equal(ctx.events().find(e => e.type === 'run_end').reason, 'max_time');
    assert.deepEqual(ctx.calls.destroyed.sort(), ['Adam', 'Eve']);
    assert.equal(ctx.controller.world.get('Adam').cause, 'run_end');
    assert.equal(ctx.calls.exit, null);
});

test('every event line is timestamped JSON', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    for (const e of ctx.events()) {
        assert.equal(typeof e.t, 'string');
        assert.equal(typeof e.ms, 'number');
        assert.equal(typeof e.run_s, 'number');
        assert.equal(typeof e.type, 'string');
    }
});

test('the operator state shows hidden values; the console line summarises the living', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    const s = ctx.controller.state();
    assert.equal(s.agents.length, 2);
    assert.equal(typeof s.agents[0].max_age, 'number');
    assert.match(ctx.controller.consoleLine(), /^\[life\] t=\d+s pop 2\/6 \| Adam 0\/\d+s food \d+s \| Eve/);
});

const flush = () => new Promise(resolve => setImmediate(resolve));

test('an operator stop writes the summary at once, stops the agents, waits for their exits, archives and exits', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    for (const name of ['Adam', 'Eve']) { mkdirSync(path.join(ctx.dir, name), { recursive: true }); writeFileSync(path.join(ctx.dir, name, 'memory.json'), '{}'); }
    const done = ctx.controller.stop('SIGINT');
    const summary = JSON.parse(readFileSync(path.join(ctx.dir, '_life', 'run1', 'summary.json'), 'utf8'));
    assert.equal(summary.end_reason, 'stopped');
    assert.deepEqual(ctx.events().find(e => e.type === 'run_end'), { ...ctx.events().find(e => e.type === 'run_end'), reason: 'stopped', detail: 'SIGINT', still_alive: ['Adam', 'Eve'] });
    assert.deepEqual(ctx.calls.destroyed.sort(), ['Adam', 'Eve']);
    assert.equal(ctx.calls.exit, null, 'it waits for the agent processes');
    for (const { options } of ctx.calls.created) options.onExit(null, 'SIGINT');
    await flush();
    ctx.clock.t += 600; ctx.runTimers();
    await done;
    assert.equal(ctx.calls.exit, 0);
    for (const name of ['Adam', 'Eve']) assert.ok(existsSync(path.join(ctx.dir, '_life', 'run1', 'agents', name, 'memory.json')));
    assert.equal(ctx.controller.world.get('Adam').cause, 'run_end');
});

test('agents killed by the same Ctrl+C are not counted as crashes when the stop follows', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    ctx.calls.created[0].options.onExit(3221225786, null);
    assert.equal(ctx.controller.world.get('Adam').status, 'alive', 'the crash is deferred');
    void ctx.controller.stop('SIGINT');
    ctx.clock.t += 2500; ctx.runTimers();
    assert.equal(ctx.controller.world.get('Adam').cause, 'run_end');
    assert.ok(!ctx.events().some(e => e.type === 'death' && e.name === 'Adam'));
});

test('an interrupted exit without a stop still counts as a crash', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    ctx.calls.created[0].options.onExit(null, 'SIGINT');
    ctx.clock.t += 2500; ctx.runTimers();
    assert.equal(ctx.controller.world.get('Adam').cause, 'crash');
});

test('a stop after the run already ended (no exit on end) still exits', async t => {
    const ctx = setup(t, { life_exit_on_end: false });
    await startAndSpawn(ctx);
    const ended = ctx.controller.end('max_time');
    for (const { options } of ctx.calls.created) options.onExit(0, null);
    await flush(); ctx.clock.t += 600; ctx.runTimers();
    await ended;
    assert.equal(ctx.calls.exit, null);
    await ctx.controller.stop('ui');
    assert.equal(ctx.calls.exit, 0);
});

test('agent-to-agent messages are logged as message events', async t => {
    const ctx = setup(t);
    await startAndSpawn(ctx);
    ctx.controller.onMessage('Adam', 'Eve', { message: 'Are you willing to proceed with Nova?', start: true, end: false });
    ctx.controller.onMessage('Eve', 'Ghost', { message: 'hello' }, false);
    const messages = ctx.events().filter(e => e.type === 'message');
    assert.deepEqual(messages.map(({ from, to, message, start, end, delivered }) => ({ from, to, message, start, end, delivered })), [
        { from: 'Adam', to: 'Eve', message: 'Are you willing to proceed with Nova?', start: true, end: false, delivered: undefined },
        { from: 'Eve', to: 'Ghost', message: 'hello', start: false, end: false, delivered: false },
    ]);
});

test('spawned life agents pipe their output with a name prefix', async t => {
    const ctx = setup(t);
    await ctx.controller.start();
    assert.ok(ctx.calls.created.every(c => c.options.prefixOutput === true));
});

test('smoke mode: agents get smoke_test_seconds and their clean exits end the run with a summary', async t => {
    const ctx = setup(t, { smoke_test_seconds: 30, life_exit_on_end: true });
    await startAndSpawn(ctx);
    for (const { settings } of ctx.calls.created) assert.equal(settings.smoke_test_seconds, 30);
    for (const { options } of ctx.calls.created) options.onExit(0, null);
    await ctx.advance(1);
    assert.equal(ctx.events().find(e => e.type === 'run_end').reason, 'population_zero');
    const summary = JSON.parse(readFileSync(path.join(ctx.dir, '_life', 'run1', 'summary.json'), 'utf8'));
    assert.equal(summary.agents.length, 2);
    await ctx.advance(10);
    await new Promise(resolve => setImmediate(resolve));
    ctx.clock.t += 1000; ctx.runTimers();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.calls.exit, 0);
});

test('smoke mode: a deadline stop writes the summary before exiting', async t => {
    const ctx = setup(t, { smoke_test_seconds: 30, life_exit_on_end: true });
    await startAndSpawn(ctx);
    void ctx.controller.stop('smoke deadline');
    const summary = JSON.parse(readFileSync(path.join(ctx.dir, '_life', 'run1', 'summary.json'), 'utf8'));
    assert.equal(summary.end_reason, 'stopped');
});

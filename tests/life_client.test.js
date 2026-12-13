import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import settings, { setSettings } from '../src/agent/settings.js';
import { LifeClient, deathCause, reviveOnJoin } from '../src/life/client.js';
import { createRequire } from 'node:module';
import { lifeIntro, renderLifePrompt } from '../src/life/prompt.js';
import { lifeConfig } from '../src/life/rules.js';
import { getCommands, isCommandHidden, blacklistCommands, executeCommand } from '../src/agent/commands/index.js';
import { getToolDefinitions, executeTool } from '../src/agent/commands/tool_registry.js';
import { TaskAgent } from '../src/agent/agents/task.js';
import { MessageQueue } from '../src/agent/message_queue.js';

const LIFE_TOOLS = ['lifeStatus', 'lifeRules', 'proposeReproduction', 'acceptReproduction', 'confirmReproduction', 'declineReproduction'];

// A socket double: records reports and answers requests with `answer`.
function fakeSocket(answer = req => ({ status: 'ok', text: `answer ${req.type}` })) {
    const socket = new EventEmitter();
    socket.reports = [];
    socket.requests = [];
    const baseEmit = socket.emit.bind(socket);
    socket.emit = (event, ...args) => {
        if (event === 'life-report') { socket.reports.push(args[1]); return true; }
        return baseEmit(event, ...args);
    };
    socket.timeout = () => ({ emit: (event, name, req, cb) => { socket.requests.push({ event, name, req }); const res = answer(req); cb(res ? null : new Error('timeout'), res); } });
    return socket;
}

// A fake agent with a bot, self-prompter and native agent system.
function fakeAgent({ running = false, native = true, idle = true } = {}) {
    const bot = Object.assign(new EventEmitter(), { username: 'Adam', chats: [], players: { Adam: {}, Eve: {}, Jack: {} },
        entity: { position: { x: 1, y: 64, z: 2 } }, game: { difficulty: 'normal', dimension: 'overworld' } });
    bot.chat = text => bot.chats.push(text);
    bot._client = new EventEmitter();
    const agent = { name: 'Adam', bot, handled: [], history: { notes: [], add: (role, text) => { agent.history.notes.push(text); return Promise.resolve(); } },
        isIdle: () => idle, prompter: { use_brain: false, profile: {} },
        handleMessage: (source, message) => { agent.handled.push(message); return Promise.resolve(true); },
        self_prompter: { state: 'stopped', started: [], isStopped() { return this.state === 'stopped'; },
            start(prompt) { this.state = 'active'; this.started.push(prompt); }, stop() { this.state = 'stopped'; return Promise.resolve(); } } };
    if (native) agent.agentSystem = { inbox: new MessageQueue(), task: { is_running: running }, cancelled: 0, cancelTask() { this.cancelled++; } };
    return agent;
}

const timers = () => {
    const t = { timeouts: [], intervals: [] };
    t.setTimeout = fn => { t.timeouts.push(fn); return t.timeouts.length; };
    t.setInterval = fn => { t.intervals.push(fn); return t.intervals.length; };
    t.clearInterval = () => {};
    return t;
};

function setup(t, opts = {}) {
    const saved = { ...settings };
    setSettings({ ...saved, life_enabled: true, life_time_scale: 1, life_birth: { parents: [], generation: 0, max_age_estimate: 180 }, ...opts.settings });
    t.after(() => setSettings(saved));
    const agent = fakeAgent(opts);
    const socket = fakeSocket(opts.answer);
    const tm = timers();
    let now = 0;
    const client = new LifeClient(agent, { socket, agentNames: () => ['Adam', 'Eve'], timers: tm, now: () => now, gapMs: 0 });
    client.attach();
    agent.life = client;
    return { agent, socket, client, tm, tick: ms => { now += ms; } };
}

const score = (bot, value) => bot._client.emit('scoreboard_score', { itemName: bot.username, scoreName: 'life_secs', value });

test('score packets turn into timer readings, and a rise in the timer is reported as a meal', async t => {
    const { agent, socket, client } = setup(t);
    client.onSpawn();
    assert.equal(socket.reports[0].type, 'spawned');
    assert.equal(socket.reports[0].difficulty, 'normal');
    score(agent.bot, 50);
    assert.equal(client.secondsLeft(), null, 'readings before the init commands are ignored');
    await client.runCommands({ commands: ['/tag Adam add life_agent'], kind: 'init' });
    score(agent.bot, 90); score(agent.bot, 89); score(agent.bot, 60);
    assert.equal(client.secondsLeft(), 60);
    assert.equal(socket.reports.filter(r => r.type === 'meal').length, 0);
    score(agent.bot, 90);
    assert.deepEqual(socket.reports.filter(r => r.type === 'meal'), [{ type: 'meal', seconds_left: 90 }]);
    agent.bot._client.emit('scoreboard_score', { itemName: 'Eve', scoreName: 'life_secs', value: 5 });
    assert.equal(client.secondsLeft(), 90);
    client.periodic();
    assert.deepEqual(socket.reports.at(-1), { type: 'timer', seconds_left: 90, position: { x: 1, y: 64, z: 2 } });
});

test('the timer is converted to life-seconds with the time scale', async t => {
    const { agent, client } = setup(t, { settings: { life_time_scale: 2 } });
    client.onSpawn();
    await client.runCommands({ commands: [], kind: 'init' });
    score(agent.bot, 100);
    assert.equal(client.secondsLeft(), 50);
});

test('without score packets the client reads the score through the command and warns once', async t => {
    const { agent, socket, client, tick } = setup(t);
    client.onSpawn();
    await client.runCommands({ commands: [], kind: 'init' });
    tick(9000);
    client.periodic(); client.periodic();
    assert.equal(agent.bot.chats.filter(c => c === '/scoreboard players get Adam life_starve').length, 2);
    assert.equal(socket.reports.filter(r => r.type === 'warning').length, 1);
    agent.bot.emit('messagestr', 'Adam has 1203 [Life: starvation ticks left]', 'system', { translate: 'commands.scoreboard.players.get.success' });
    assert.equal(client.secondsLeft(), 61);
});

test('a starvation death message is reported with its cause and stops the agent\'s model work', async t => {
    const { agent, socket, client } = setup(t);
    client.onSpawn();
    agent.self_prompter.state = 'active';
    agent.bot.emit('messagestr', 'Adam starved to death', 'system', { translate: 'death.attack.starve' });
    assert.deepEqual(socket.reports.at(-1), { type: 'death', cause: 'starvation', message: 'Adam starved to death' });
    assert.equal(client.dead, true);
    assert.equal(agent.agentSystem.cancelled, 1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(agent.self_prompter.state, 'stopped');
    agent.bot.emit('messagestr', 'Adam was killed', 'system', { translate: 'death.attack.genericKill' });
    assert.equal(socket.reports.filter(r => r.type === 'death').length, 1);
    assert.equal(client.deliver('Eve was born'), 'dropped');
});

test('another player\'s death message is not ours; a bare death event reports in_game', t => {
    const { agent, socket, client, tm } = setup(t);
    client.onSpawn();
    agent.bot.emit('messagestr', 'Eve starved to death', 'system', { translate: 'death.attack.starve' });
    assert.equal(socket.reports.filter(r => r.type === 'death').length, 0);
    agent.bot.emit('death');
    tm.timeouts.at(-1)();
    assert.deepEqual(socket.reports.at(-1), { type: 'death', cause: 'in_game', message: null });
    assert.equal(deathCause('death.attack.starve'), 'starvation');
    assert.equal(deathCause('death.fell.accident.generic'), 'in_game');
});

test('notices reach a running native loop through its inbox without cancelling it', t => {
    const { agent, socket } = setup(t, { running: true });
    socket.emit('life-notify', { text: 'Eve proposed a child named "Cain".' });
    const queued = agent.agentSystem.inbox.drain().map(({ timestamp, ...item }) => item);
    assert.deepEqual(queued, [{ source: 'system', message: '[Life] Eve proposed a child named "Cain".', type: 'note' }]);
    assert.equal(agent.handled.length, 0);
    assert.equal(agent.agentSystem.cancelled, 0);
});

test('a notice to a running loop is queued as a note; an idle agent gets a new turn; a busy text-mode agent gets a history note', t => {
    const running = setup(t, { running: true });
    assert.equal(running.client.deliver('hello'), 'queued');
    const [item] = running.agent.agentSystem.inbox.drain();
    assert.equal(item.type, 'note');
    assert.equal(item.message, '[Life] hello');

    const idle = setup(t, { running: false });
    assert.equal(idle.client.deliver('hello'), 'prompted');
    assert.deepEqual(idle.agent.handled, ['[Life] hello']);

    const legacy = setup(t, { native: false, idle: false });
    assert.equal(legacy.client.deliver('hello'), 'history');
    assert.deepEqual(legacy.agent.history.notes, ['[Life] hello']);
});

test('a running loop reads queued notes at its next step and records them in history', async t => {
    const saved = { ...settings };
    setSettings({ ...saved, agent_max_steps: 3, agent_max_tool_calls: 10, max_tool_calls_per_response: 5 });
    t.after(() => setSettings(saved));
    const seen = [], notes = [];
    const inbox = new MessageQueue();
    inbox.enqueue({ source: 'system', message: '[Life] Eve accepted.', type: 'note' });
    const agent = { name: 'Adam', prompter: { profile: {}, promptTools: async history => { seen.push(history.map(m => m.content)); await Promise.resolve(); return ['ok', []]; } },
        history: { add: (role, text) => { notes.push([role, text]); return Promise.resolve(); }, save: () => Promise.resolve() }, routeResponse: () => Promise.resolve() };
    await new TaskAgent(agent, inbox).runLoop([{ role: 'user', content: 'go' }], null, true, () => false, 3);
    assert.ok(seen[0].includes('[Update from system]: [Life] Eve accepted.'));
    assert.deepEqual(notes[0], ['system', '[Life] Eve accepted.']);
});

test('op commands from the controller run through the bot and the init starts the life goal', async t => {
    const { agent, socket } = setup(t);
    const answer = await new Promise(resolve => socket.emit('life-command', { commands: ['/tag Adam add life_agent', 'say not a command', '/give Adam bread 5'], kind: 'init' }, resolve));
    assert.deepEqual(answer, { ok: true });
    assert.deepEqual(agent.bot.chats, ['/tag Adam add life_agent', '/give Adam bread 5']);
    assert.equal(agent.self_prompter.started.length, 1);
    assert.match(agent.self_prompter.started[0], /This goal stays above all others/);
});

test('the life goal comes back when self-prompting stops and the agent is idle', async t => {
    const { agent, client } = setup(t);
    await client.runCommands({ commands: [], kind: 'init' });
    agent.self_prompter.state = 'stopped';
    client.checkGoal();
    assert.equal(agent.self_prompter.started.length, 2);
    agent.self_prompter.state = 'paused';
    client.checkGoal();
    assert.equal(agent.self_prompter.started.length, 2);
});

test('lifeStatus asks the controller and lists humans, who are not life agents', async t => {
    const { client, socket } = setup(t, { answer: req => ({ status: 'ok', text: `LIFE STATUS ${req.type}` }) });
    const res = await client.tool('status');
    assert.equal(res.status, 'ok');
    assert.match(res.text, /LIFE STATUS status/);
    assert.match(res.text, /Humans present \(not life agents, not affected by life rules\): Jack/);
    const step = await client.tool('propose', { partner: 'Eve', child: 'Cain' });
    assert.equal(step.text, 'LIFE STATUS propose');
    assert.deepEqual(socket.requests.at(-1).req, { type: 'propose', partner: 'Eve', child: 'Cain' });
});

test('a controller that does not answer gives a retry instruction', async t => {
    const { client } = setup(t, { answer: () => null });
    const res = await client.tool('accept', { partner: 'Eve', child: 'Cain' });
    assert.equal(res.status, 'failed');
    assert.match(res.text, /did not answer in time\. Make the same call again/);
});

test('life tools are hidden when life mode is off and are tools when it is on', t => {
    const saved = { ...settings };
    t.after(() => setSettings(saved));
    setSettings({ ...saved, life_enabled: false });
    let names = getToolDefinitions({}).map(d => d.function.name);
    for (const tool of LIFE_TOOLS) {
        assert.ok(!names.includes(tool), `${tool} hidden`);
        assert.equal(isCommandHidden({}, tool), true);
    }
    setSettings({ ...saved, life_enabled: true });
    names = getToolDefinitions({}).map(d => d.function.name);
    for (const tool of LIFE_TOOLS) assert.ok(names.includes(tool), `${tool} offered`);
    const propose = getToolDefinitions({}).find(d => d.function.name === 'proposeReproduction');
    assert.deepEqual(propose.function.parameters.required, ['partner', 'childName']);
});

test('profiles cannot blacklist the life tools while life mode is on', t => {
    const saved = { ...settings };
    t.after(() => setSettings(saved));
    setSettings({ ...saved, life_enabled: true });
    blacklistCommands(['!lifeStatus', '!proposeReproduction']);
    const names = getCommands().map(c => c.name);
    assert.ok(names.includes('!lifeStatus'));
    assert.ok(names.includes('!proposeReproduction'));
});

test('life tools work in native mode and in text mode', async t => {
    const saved = { ...settings };
    t.after(() => setSettings(saved));
    setSettings({ ...saved, life_enabled: true });
    const calls = [];
    const agent = { blocked_actions: [], life: { tool: async (type, args) => { calls.push([type, args]); await Promise.resolve(); return { status: 'ok', text: `did ${type}` }; } } };
    const native = await executeTool(agent, 'acceptReproduction', { partner: 'Eve', childName: 'Cain' });
    assert.deepEqual(native, { status: 'ok', text: 'did accept' });
    const text = await executeCommand(agent, '!proposeReproduction("Eve", "Cain")');
    assert.equal(text, 'did propose');
    const status = await executeCommand(agent, '!lifeStatus');
    assert.equal(status, 'did status');
    assert.deepEqual(calls, [['accept', { partner: 'Eve', child: 'Cain' }], ['propose', { partner: 'Eve', child: 'Cain' }], ['status', undefined]]);
    const off = await executeTool({ blocked_actions: [] }, 'lifeRules', {});
    assert.equal(off.status, 'blocked');
});

test('the life prompt says age 0 and gives the estimate, never the exact deadline', async t => {
    const saved = { ...settings };
    t.after(() => setSettings(saved));
    setSettings({ ...saved, life_enabled: true, life_birth: { parents: ['Adam', 'Eve'], generation: 1, max_age_estimate: 170 } });
    const intro = lifeIntro('Cain', settings.life_birth, lifeConfig(settings));
    assert.match(intro, /You were just born: your age is 0 s\. Your parents are Adam and Eve \(generation 1\)\. Your maximum age is about 170 s/);
    assert.match(intro, /1 life-second = 1 real second/);
    const agent = { name: 'Cain', life: { statusText: async () => { await Promise.resolve(); return 'LIFE STATUS for Cain'; } } };
    const out = await renderLifePrompt('$LIFE_INTRO|$LIFE_RULES|$LIFE_STATE', agent);
    assert.match(out, /^You are Cain\./);
    assert.match(out, /LIFE RULES/);
    assert.match(out, /\|LIFE STATUS for Cain$/);
});

// A bot running mineflayer's own health plugin over a fake connection.
function healthBot() {
    const bot = new EventEmitter();
    bot.username = 'Adam';
    bot._client = new EventEmitter();
    bot._client.writes = [];
    bot._client.write = (name, data) => bot._client.writes.push({ name, data });
    bot.supportFeature = () => true;
    createRequire(import.meta.url)('mineflayer/lib/plugins/health.js')(bot, { respawn: false });
    bot.spawns = 0;
    bot.on('spawn', () => bot.spawns++);
    return bot;
}
const health = (bot, value) => bot._client.emit('update_health', { health: value, food: 20, foodSaturation: 5 });
const respawns = bot => bot._client.writes.filter(w => w.name === 'client_command').length;

test('reviveOnJoin respawns a bot that joins dead, then spawns it', () => {
    const bot = healthBot();
    reviveOnJoin(bot);
    health(bot, 0);
    assert.equal(respawns(bot), 1);
    assert.equal(bot.spawns, 0);
    bot._client.emit('respawn', {});
    health(bot, 20);
    assert.equal(bot.spawns, 1);
});

test('reviveOnJoin leaves a later death final', () => {
    const bot = healthBot();
    reviveOnJoin(bot);
    health(bot, 20);
    assert.equal(bot.spawns, 1);
    health(bot, 0);
    assert.equal(respawns(bot), 0);
});

test('without reviveOnJoin a bot that joins dead never spawns', () => {
    const bot = healthBot();
    health(bot, 0);
    assert.equal(respawns(bot), 0);
    assert.equal(bot.spawns, 0);
});

// Live Life Test scenarios, scripted (no LLM): a starvation death from the data pack timer, a meal resetting the
// timer, and a birth through the reproduction handshake, on a throwaway 1.21.6 server with datapacks/life_test.
//   MC_TEST_SERVER_JAR=<1.21.6 server.jar> MC_TEST_VERSION=1.21.6 MC_TEST_JAVA=<java 21> node tests/live/life_test.js
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { createBot } from 'mineflayer';
import { openStage, delay, waitFor, GAME_VERSION } from './stage.js';
import settings, { setSettings } from '../../src/agent/settings.js';
import { LifeClient } from '../../src/life/client.js';
import { LifeController } from '../../src/life/controller.js';

const here = path.dirname(fileURLToPath(import.meta.url));
if (GAME_VERSION !== '1.21.6') console.warn(`life_test.js targets 1.21.6; MC_TEST_VERSION is ${GAME_VERSION}.`);
setSettings({ ...settings, life_enabled: true, life_time_scale: 1, life_birth: { parents: [], generation: 0, max_age_estimate: 600 } });

const stage = await openStage({ port: 55961 });
const bots = [];
const results = [];
const check = async (name, fn) => {
    try { await fn(); results.push(`PASS ${name}`); }
    catch (error) { results.push(`FAIL ${name}: ${error.message}`); }
};

// One bot in the world, op'd so it can run the controller's commands.
async function joinBot(name) {
    const bot = createBot({ ...stage.settings, username: name, version: GAME_VERSION });
    bots.push(bot);
    await stage.join(bot);
    await stage.cmd(`op ${name}`);
    await delay(500);
    return bot;
}

// The agent side of a life agent around a bare bot: notes are recorded instead of prompting a model.
function lifeAgent(name, bot, socket, agentNames) {
    const agent = { name, bot, notes: [], isIdle: () => true, prompter: { profile: {} }, history: { add: async () => {} },
        handleMessage: async (_source, message) => { agent.notes.push(message); await Promise.resolve(); return true; },
        self_prompter: { isStopped: () => false, start() {}, stop: async () => {} } };
    const client = new LifeClient(agent, { socket, agentNames });
    client.attach();
    agent.life = client;
    return client;
}

// A socket that only records reports (no controller).
function recordingSocket() {
    const socket = new EventEmitter();
    socket.reports = [];
    socket.emit = (event, _name, payload) => { if (event === 'life-report') socket.reports.push(payload); return true; };
    socket.timeout = () => ({ emit: (_event, _name, _req, cb) => cb(null, { status: 'ok', text: '' }) });
    return socket;
}

try {
    // World setup: Normal difficulty (hunger drains), no mobs, the data pack loaded.
    const packs = path.join(stage.dir, 'world', 'datapacks');
    mkdirSync(packs, { recursive: true });
    cpSync(path.join(here, '..', '..', 'datapacks', 'life_test'), path.join(packs, 'life_test'), { recursive: true });
    await stage.cmd('reload');
    await delay(3000);
    await stage.cmd('datapack enable "file/life_test"');
    await stage.cmd('difficulty normal');
    await stage.cmd('gamerule doMobSpawning false');
    await stage.cmd('time set noon');
    await stage.cmd('datapack list enabled');
    await delay(1000);
    assert.match(stage.log, /file\/life_test/, 'the life_test data pack is enabled');

    await check('starvation death from the data pack timer', async () => {
        const bot = await joinBot('LifeStarve');
        const socket = recordingSocket();
        const client = lifeAgent('LifeStarve', bot, socket, () => ['LifeStarve']);
        client.onSpawn();
        await client.runCommands({ kind: 'init', gap_ms: 200, commands: ['/gamemode survival LifeStarve', '/scoreboard players set #window life_cfg 100',
            '/tag LifeStarve add life_agent', '/execute as LifeStarve run function life_test:init_agent'] });
        await waitFor(() => client.secondsLeft() != null, 8000, () => 'no starvation score reached the client');
        console.log(`timer read via ${client.scoreSource} (${client.secondsLeft()} s left)`);
        await waitFor(() => socket.reports.some(r => r.type === 'death'), 15000, () => JSON.stringify(socket.reports.slice(-3)));
        const death = socket.reports.find(r => r.type === 'death');
        assert.equal(death.cause, 'starvation');
        assert.match(stage.log, /LifeStarve starved to death/);
        bot.quit();
    });

    await check('a meal resets the timer', async () => {
        const bot = await joinBot('LifeMeal');
        const socket = recordingSocket();
        const client = lifeAgent('LifeMeal', bot, socket, () => ['LifeMeal']);
        client.onSpawn();
        await client.runCommands({ kind: 'init', gap_ms: 200, commands: ['/gamemode survival LifeMeal', '/scoreboard players set #window life_cfg 400',
            '/tag LifeMeal add life_agent', '/execute as LifeMeal run function life_test:init_agent', '/give LifeMeal bread 3'] });
        await waitFor(() => client.secondsLeft() != null && bot.food < 20, 10000, () => `timer ${client.secondsLeft()}, food ${bot.food}`);
        await delay(4000);
        const before = client.secondsLeft();
        assert.ok(before <= 17, `timer counts down (${before} s)`);
        await bot.equip(bot.inventory.items().find(i => i.name === 'bread'), 'hand');
        await bot.consume();
        await waitFor(() => socket.reports.some(r => r.type === 'meal'), 5000, () => 'no meal report');
        assert.ok(client.secondsLeft() >= 19, `timer reset (${client.secondsLeft()} s)`);
        bot.quit();
    });

    await check('a birth through the handshake', async () => {
        const clients = {};
        const sockets = {};
        let controller;
        const socketFor = name => {
            const socket = new EventEmitter();
            socket.emit = (event, agentName, payload) => {
                if (event === 'life-report') void controller.handleReport(agentName, payload).catch(error => console.error(error));
                return true;
            };
            socket.timeout = () => ({ emit: (_event, agentName, req, cb) => { controller.handleRequest(agentName, req).then(res => cb(null, res), error => cb(error)); } });
            sockets[name] = socket;
            return socket;
        };
        const template = path.join(stage.dir, 'life_template.json');
        writeFileSync(template, JSON.stringify({ name: '' }));
        controller = new LifeController({ life_min_reproduce_age: 1, life_starvation_seconds: 120, life_max_age_range: [600, 600],
            life_exit_on_end: false, life_start_food: { bread: 1 }, life_child_template: template, life_seed: 3 }, {
            botsDir: path.join(stage.dir, 'bots'),
            readProfile: file => file === template ? { name: '' } : { name: file },
            createAgent: async s => {
                const name = s.profile.name;
                const bot = await joinBot(name);
                clients[name] = lifeAgent(name, bot, socketFor(name), () => Object.keys(clients));
                clients[name].onSpawn();
                return { success: true };
            },
            destroyAgent: name => clients[name]?.agent.bot.quit(),
            emitToAgent: (name, _event, payload) => clients[name]?.deliver(payload.text),
            requestFromAgent: async (name, _event, payload) => ({ ok: await clients[name].runCommands(payload) }),
            exit: () => {},
        });
        await controller.start(['LifeMom', 'LifeDad']);
        await waitFor(() => ['LifeMom', 'LifeDad'].every(n => controller.world.get(n)?.status === 'alive'), 20000, () => 'parents not alive');
        await delay(3000);
        await stage.cmd('tp LifeMom 4 -60 0');
        await stage.cmd('tp LifeDad -4 -60 6');
        await delay(4500);
        const propose = await clients.LifeMom.tool('propose', { partner: 'LifeDad', child: 'LifeKid' });
        assert.equal(propose.status, 'ok', propose.text);
        assert.ok(clients.LifeDad.agent.notes.some(n => n.includes('!acceptReproduction("LifeMom", "LifeKid")')), 'the partner is told the next call');
        const accept = await clients.LifeDad.tool('accept', { partner: 'LifeMom', child: 'LifeKid' });
        assert.equal(accept.status, 'ok', accept.text);
        const confirm = await clients.LifeMom.tool('confirm', { partner: 'LifeDad', child: 'LifeKid' });
        assert.equal(confirm.status, 'ok', confirm.text);
        await waitFor(() => controller.world.get('LifeKid')?.status === 'alive', 20000, () => 'child not born');
        await delay(3000);
        const kid = clients.LifeKid.agent.bot.entity.position;
        assert.ok(Math.abs(kid.x - 0) <= 1.6 && Math.abs(kid.z - 3) <= 1.6, `the child is at the midpoint (${kid})`);
        assert.ok(clients.LifeMom.agent.notes.some(n => n.includes('LifeKid was born to LifeMom and LifeDad')), 'the birth is announced');
        controller.end('test_done');
    });
} finally {
    for (const bot of bots) { try { bot.quit(); } catch { /* gone */ } }
    await stage.stop();
    console.log(results.join('\n'));
    process.exitCode = results.every(r => r.startsWith('PASS')) && results.length === 3 ? 0 : 1;
}
